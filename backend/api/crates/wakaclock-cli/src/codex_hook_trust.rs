//! Read-only check of whether Codex will actually run the AtoAxis hooks.
//!
//! Codex stores a trust hash per hook. After the plugin changes, the stored hash no
//! longer matches and Codex refuses to start the hook ("PreToolUse Failed") until the
//! user reviews it; a hook that was never reviewed is skipped silently. Only Codex
//! knows how its hash is computed, so this asks Codex (`app-server`, `hooks/list`)
//! instead of guessing, and reports `unknown` when it cannot ask.
//!
//! Asking makes Codex write its own logs and start a marketplace sync, and the status
//! bar refreshes every few minutes. The answer is therefore reused until something it
//! depends on changes: the Codex config, the installed plugin or Codex itself.
//!
//! Trust is the user's security decision: nothing here writes Codex configuration.

use crate::ai_setup::write_text_atomically;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PLUGIN_PREFIX: &str = "atoaxis-heartbeat@";
/// Marks the hook blocks setup writes for Codex builds without plugin support.
const MANAGED_BLOCK: &str = "# AtoAxis managed AI";
const MANAGED_SCRIPTS: [&str; 4] = [
    "heartbeat-hook.sh",
    "git-sweep-before.sh",
    "git-sweep-after.sh",
    "tool-abort.sh",
];
/// Codex answers in about 0.2 s; the status bar must not wait on one that hangs.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const EXIT_GRACE: Duration = Duration::from_millis(500);
/// Bounds for a change the fingerprint cannot see, and for a failed attempt.
const ANSWER_LIFETIME: Duration = Duration::from_secs(6 * 60 * 60);
const FAILURE_LIFETIME: Duration = Duration::from_secs(10 * 60);
const REVIEW_ACTION: &str = "Open Codex, run /hooks, then review and trust the AtoAxis hooks.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum HookTrustState {
    Trusted,
    ReviewRequired,
    /// The user turned the hooks off in Codex; nothing needs reviewing.
    Disabled,
    NotInstalled,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CodexHookTrust {
    pub state: HookTrustState,
    /// Codex event names of the hooks waiting for review.
    pub hooks: Vec<String>,
    /// Why the state is unknown.
    pub reason: Option<String>,
    pub suggested_action: Option<String>,
}

/// The last answer, kept in `~/.wakaclock`. Holds no Codex configuration.
#[derive(Serialize, Deserialize)]
struct SavedAnswer {
    fingerprint: String,
    checked_at: u64,
    trust: CodexHookTrust,
}

impl CodexHookTrust {
    fn new(state: HookTrustState) -> Self {
        Self {
            state,
            hooks: Vec::new(),
            reason: None,
            suggested_action: None,
        }
    }

    fn unknown(reason: &'static str) -> Self {
        Self {
            reason: Some(reason.into()),
            ..Self::new(HookTrustState::Unknown)
        }
    }

    pub(crate) fn summary(&self) -> String {
        match self.state {
            HookTrustState::Trusted => "trusted".into(),
            HookTrustState::Disabled => "turned off in Codex".into(),
            HookTrustState::NotInstalled => "not installed".into(),
            HookTrustState::Unknown => {
                format!(
                    "could not be checked ({})",
                    self.reason.as_deref().unwrap_or("error")
                )
            }
            HookTrustState::ReviewRequired => format!(
                "REVIEW REQUIRED, Codex is not running: {}. {REVIEW_ACTION}",
                self.hooks.join(", ")
            ),
        }
    }
}

pub(crate) fn check() -> CodexHookTrust {
    if crate::on_demand::editor_only() || crate::on_demand::editor_invocation() {
        return CodexHookTrust::new(HookTrustState::Disabled);
    }
    let Some(home) = dirs::home_dir() else {
        return CodexHookTrust::unknown("home_unavailable");
    };
    let codex_home = env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map_or_else(|| home.join(".codex"), PathBuf::from);
    let saved = home.join(".wakaclock/codex-hook-trust.json");
    check_with(&codex_home, &home, &saved, find_codex, PROBE_TIMEOUT)
}

fn check_with(
    codex_home: &Path,
    cwd: &Path,
    saved: &Path,
    find_codex: impl FnOnce() -> Option<PathBuf>,
    timeout: Duration,
) -> CodexHookTrust {
    let config = match fs::read_to_string(codex_home.join("config.toml")) {
        Ok(config) => config,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return CodexHookTrust::new(HookTrustState::NotInstalled)
        }
        Err(_) => return CodexHookTrust::unknown("codex_config_unreadable"),
    };
    match hooks_configured(&config) {
        Some(true) => {}
        Some(false) => return CodexHookTrust::new(HookTrustState::NotInstalled),
        None => return CodexHookTrust::unknown("codex_config_invalid"),
    }
    let Some(codex) = find_codex() else {
        return CodexHookTrust::unknown("codex_not_found");
    };

    let fingerprint = fingerprint(codex_home, &config, &codex);
    let now = seconds_since_epoch(SystemTime::now());
    if let Some(trust) = saved_answer(saved, &fingerprint, now) {
        return trust;
    }
    let trust = match list_hooks(&codex, cwd, timeout) {
        Ok(result) => classify(&result),
        Err(reason) => CodexHookTrust::unknown(reason),
    };
    let answer = SavedAnswer {
        fingerprint,
        checked_at: now,
        trust: trust.clone(),
    };
    // Without a saved answer the next check simply asks again.
    if let Ok(text) = serde_json::to_string(&answer) {
        let _ = write_text_atomically(saved, &text);
    }
    trust
}

fn saved_answer(path: &Path, fingerprint: &str, now: u64) -> Option<CodexHookTrust> {
    let saved: SavedAnswer = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
    let lifetime = if saved.trust.state == HookTrustState::Unknown {
        FAILURE_LIFETIME
    } else {
        ANSWER_LIFETIME
    };
    let age = now.checked_sub(saved.checked_at)?;
    (saved.fingerprint == fingerprint && age < lifetime.as_secs()).then_some(saved.trust)
}

/// Changes whenever Codex could answer differently.
fn fingerprint(codex_home: &Path, config: &str, codex: &Path) -> String {
    let mut files = vec![codex.to_path_buf()];
    let marketplaces = fs::read_dir(codex_home.join("plugins/cache"));
    for marketplace in marketplaces.into_iter().flatten().flatten() {
        add_files(&marketplace.path().join("atoaxis-heartbeat"), &mut files);
    }
    files.sort();
    let mut hash = Sha256::new();
    hash.update(codex_home.to_string_lossy().as_bytes());
    hash.update(config.as_bytes());
    for file in files {
        let (size, modified) = fs::metadata(&file).map_or((0, 0), |meta| {
            let modified = meta.modified().map_or(0, |time| {
                time.duration_since(UNIX_EPOCH)
                    .map_or(0, |age| age.as_nanos())
            });
            (meta.len(), modified)
        });
        hash.update(format!("\n{}:{size}:{modified}", file.display()));
    }
    format!("{:x}", hash.finalize())
}

fn add_files(directory: &Path, files: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
        // `file_type` does not follow links, so a link cannot make this loop.
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            add_files(&entry.path(), files);
        } else {
            files.push(entry.path());
        }
    }
}

fn seconds_since_epoch(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |age| age.as_secs())
}

/// Whether setup registered our hooks; `None` when the config is not valid TOML.
/// Leftover trust entries do not count.
fn hooks_configured(config: &str) -> Option<bool> {
    if config.contains(MANAGED_BLOCK) {
        return Some(true);
    }
    let config: toml::Value = toml::from_str(config).ok()?;
    Some(
        config
            .get("plugins")
            .and_then(toml::Value::as_table)
            .is_some_and(|plugins| plugins.keys().any(|id| id.starts_with(PLUGIN_PREFIX))),
    )
}

/// `codex` on PATH, else the one inside the desktop app (which is not on PATH).
fn find_codex() -> Option<PathBuf> {
    let name = if cfg!(windows) { "codex.exe" } else { "codex" };
    let on_path = env::var_os("PATH").and_then(|path| {
        env::split_paths(&path)
            .map(|directory| directory.join(name))
            .find(|candidate| candidate.is_file())
    });
    on_path.or_else(|| {
        let bundled =
            PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex");
        (cfg!(target_os = "macos") && bundled.is_file()).then_some(bundled)
    })
}

/// Stops the probe on every return path, so none outlives the check.
struct Probe(Child);

impl Probe {
    /// Codex exits by itself once stdin is closed; killing it is only the fallback,
    /// because it has its own databases open.
    fn finish(&mut self) {
        let deadline = Instant::now() + EXIT_GRACE;
        while matches!(self.0.try_wait(), Ok(None)) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn list_hooks(codex: &Path, cwd: &Path, timeout: Duration) -> Result<Value, &'static str> {
    let deadline = Instant::now() + timeout;
    let mut probe = Command::new(codex)
        .arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map(Probe)
        .map_err(|_| "codex_not_started")?;
    let stdout = probe.0.stdout.take().ok_or("codex_not_started")?;
    let (sender, replies) = mpsc::channel();
    // Detached: it ends with the pipe, and joining could wait on a stray grandchild.
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["id"] == 2 && message.get("method").is_none() {
                let _ = sender.send(message);
                break;
            }
        }
    });

    // Codex exits when stdin closes, so it stays open until the reply arrives.
    let mut stdin = probe.0.stdin.take().ok_or("codex_not_started")?;
    let client = json!({"name": "atoaxis", "version": env!("CARGO_PKG_VERSION")});
    let requests = [
        json!({"id": 1, "method": "initialize", "params": {"clientInfo": client}}),
        json!({"method": "initialized"}),
        json!({"id": 2, "method": "hooks/list", "params": {"cwds": [cwd]}}),
    ]
    .map(|request| format!("{request}\n"))
    .concat();
    stdin
        .write_all(requests.as_bytes())
        .and_then(|()| stdin.flush())
        .map_err(|_| "codex_exited")?;

    let reply = replies
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => "codex_timed_out",
            mpsc::RecvTimeoutError::Disconnected => "codex_exited",
        })?;
    drop(stdin);
    probe.finish();
    // Older Codex builds reject the method.
    reply
        .get("result")
        .cloned()
        .ok_or("codex_cannot_list_hooks")
}

fn is_ours(hook: &Value) -> bool {
    if let Some(plugin) = hook["pluginId"].as_str() {
        return plugin.starts_with(PLUGIN_PREFIX);
    }
    hook["command"].as_str().is_some_and(|command| {
        command.contains("/.wakaclock/agent-plugins/")
            && MANAGED_SCRIPTS
                .iter()
                .any(|script| command.contains(&format!("/codex/{script}")))
    })
}

fn classify(result: &Value) -> CodexHookTrust {
    let ours: Vec<&Value> = result["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry["hooks"].as_array())
        .flatten()
        .filter(|hook| is_ours(hook))
        .collect();
    if ours.is_empty() {
        return CodexHookTrust::unknown("hooks_not_listed");
    }
    let enabled: Vec<&Value> = ours
        .into_iter()
        .filter(|hook| hook["enabled"] != false)
        .collect();
    if enabled.is_empty() {
        return CodexHookTrust::new(HookTrustState::Disabled);
    }

    let mut waiting = Vec::new();
    let mut unrecognised = false;
    for hook in enabled {
        match hook["trustStatus"].as_str() {
            Some("trusted" | "managed") => {}
            Some("modified" | "untrusted") => {
                let event = hook["eventName"].as_str().unwrap_or("hook").to_string();
                if !waiting.contains(&event) {
                    waiting.push(event);
                }
            }
            _ => unrecognised = true,
        }
    }
    if !waiting.is_empty() {
        return CodexHookTrust {
            hooks: waiting,
            suggested_action: Some(REVIEW_ACTION.into()),
            ..CodexHookTrust::new(HookTrustState::ReviewRequired)
        };
    }
    if unrecognised {
        return CodexHookTrust::unknown("trust_status_unrecognised");
    }
    CodexHookTrust::new(HookTrustState::Trusted)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hook(event: &str, trust: &str) -> Value {
        json!({
            "eventName": event,
            "pluginId": "atoaxis-heartbeat@atoaxis-local",
            "command": "bash hook.sh",
            "enabled": true,
            "trustStatus": trust,
        })
    }

    fn listed(hooks: Vec<Value>) -> Value {
        json!({"data": [{"cwd": "/", "hooks": hooks, "warnings": [], "errors": []}]})
    }

    #[test]
    fn changed_or_never_reviewed_hooks_need_review() {
        for status in ["modified", "untrusted"] {
            let trust = classify(&listed(vec![
                hook("preToolUse", status),
                hook("postToolUse", status),
                hook("postToolUse", status),
                hook("stop", "trusted"),
            ]));
            assert_eq!(trust.state, HookTrustState::ReviewRequired);
            assert_eq!(trust.hooks, ["preToolUse", "postToolUse"]);
            assert_eq!(trust.suggested_action.as_deref(), Some(REVIEW_ACTION));
        }
    }

    #[test]
    fn trusted_and_managed_hooks_are_fine() {
        let trust = classify(&listed(vec![
            hook("preToolUse", "trusted"),
            hook("postToolUse", "managed"),
        ]));
        assert_eq!(trust, CodexHookTrust::new(HookTrustState::Trusted));
    }

    #[test]
    fn hooks_of_other_tools_are_ignored() {
        let mut other = hook("stop", "modified");
        other["pluginId"] = Value::Null;
        let trust = classify(&listed(vec![other.clone(), hook("preToolUse", "trusted")]));
        assert_eq!(trust.state, HookTrustState::Trusted);
        assert_eq!(
            classify(&listed(vec![other])),
            CodexHookTrust::unknown("hooks_not_listed")
        );
    }

    #[test]
    fn hooks_written_without_plugin_support_are_recognised() {
        let mut legacy = hook("preToolUse", "modified");
        legacy["pluginId"] = Value::Null;
        legacy["command"] =
            json!("/Users/me/.wakaclock/agent-plugins/1.0.0/codex/git-sweep-before.sh");
        assert_eq!(
            classify(&listed(vec![legacy])).state,
            HookTrustState::ReviewRequired
        );
    }

    #[test]
    fn hooks_turned_off_in_codex_do_not_ask_for_review() {
        let mut off = hook("preToolUse", "modified");
        off["enabled"] = json!(false);
        assert_eq!(classify(&listed(vec![off])).state, HookTrustState::Disabled);
    }

    #[test]
    fn an_unrecognised_answer_is_never_reported_as_trusted() {
        for answer in [json!({}), json!({"data": "?"}), listed(vec![])] {
            assert_eq!(classify(&answer).state, HookTrustState::Unknown);
        }
        let trust = classify(&listed(vec![
            hook("preToolUse", "trusted"),
            hook("postToolUse", "something-new"),
        ]));
        assert_eq!(trust, CodexHookTrust::unknown("trust_status_unrecognised"));
    }

    #[cfg(unix)]
    mod with_codex {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        const PLUGIN: &str = "[plugins.\"atoaxis-heartbeat@atoaxis-local\"]\nenabled = true\n";

        struct Home(PathBuf);

        impl Home {
            fn new(config: Option<&str>) -> Self {
                let path = env::temp_dir().join(format!("codex-trust-{}", uuid::Uuid::new_v4()));
                fs::create_dir_all(&path).unwrap();
                if let Some(config) = config {
                    fs::write(path.join("config.toml"), config).unwrap();
                }
                Self(path)
            }

            fn check(&self, script: &str, timeout: Duration) -> CodexHookTrust {
                let codex = self.0.join("codex");
                fs::write(&codex, format!("#!/bin/sh\n{script}\n")).unwrap();
                fs::set_permissions(&codex, fs::Permissions::from_mode(0o755)).unwrap();
                check_with(&self.0, &self.0, &self.saved(), || Some(codex), timeout)
            }

            fn saved(&self) -> PathBuf {
                self.0.join("saved.json")
            }
        }

        impl Drop for Home {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        const PATIENT: Duration = Duration::from_secs(20);

        #[test]
        fn codex_is_not_started_when_the_hooks_are_not_installed() {
            let leftover =
                "[hooks.state.\"atoaxis-heartbeat@atoaxis-local:x\"]\ntrusted_hash = \"a\"\n";
            for config in [None, Some("model = \"x\"\n"), Some(leftover)] {
                let home = Home::new(config);
                let trust = check_with(
                    &home.0,
                    &home.0,
                    &home.saved(),
                    || panic!("looked for Codex"),
                    PATIENT,
                );
                assert_eq!(trust.state, HookTrustState::NotInstalled);
            }
        }

        #[test]
        fn a_missing_codex_or_broken_config_is_unknown() {
            let home = Home::new(Some(PLUGIN));
            assert_eq!(
                check_with(&home.0, &home.0, &home.saved(), || None, PATIENT),
                CodexHookTrust::unknown("codex_not_found")
            );
            let home = Home::new(Some("not toml ["));
            assert_eq!(
                check_with(&home.0, &home.0, &home.saved(), || None, PATIENT),
                CodexHookTrust::unknown("codex_config_invalid")
            );
        }

        #[test]
        fn the_reply_is_found_among_other_output() {
            let home = Home::new(Some(PLUGIN));
            let answer = json!({"id": 2, "result": listed(vec![hook("preToolUse", "modified")])});
            let script = format!(
                "read -r a; read -r b; read -r c\n\
                 echo 'starting'\n\
                 echo '{{\"id\":1,\"result\":{{}}}}'\n\
                 echo '{{\"method\":\"note\",\"params\":{{}}}}'\n\
                 case \"$c\" in *hooks/list*) echo '{answer}' ;; esac\n\
                 cat >/dev/null; touch \"$(dirname \"$0\")/finished\""
            );
            let trust = home.check(&script, PATIENT);
            assert_eq!(trust.state, HookTrustState::ReviewRequired);
            assert!(
                home.0.join("finished").exists(),
                "Codex must exit by itself"
            );
            assert_eq!(
                fs::read_to_string(home.0.join("config.toml")).unwrap(),
                PLUGIN
            );
        }

        #[test]
        fn codex_is_asked_again_only_after_something_changed() {
            let home = Home::new(Some(PLUGIN));
            let plugin = home
                .0
                .join("plugins/cache/atoaxis-local/atoaxis-heartbeat/1.0.0/hooks");
            fs::create_dir_all(&plugin).unwrap();
            fs::write(plugin.join("hooks.json"), "{}").unwrap();
            let answer = json!({"id": 2, "result": listed(vec![hook("preToolUse", "modified")])});
            let codex = home.0.join("codex");
            fs::write(
                &codex,
                format!("#!/bin/sh\necho x >> \"$(dirname \"$0\")/asked\"\necho '{answer}'\ncat >/dev/null\n"),
            )
            .unwrap();
            fs::set_permissions(&codex, fs::Permissions::from_mode(0o755)).unwrap();
            let asked = || {
                let trust = check_with(
                    &home.0,
                    &home.0,
                    &home.saved(),
                    || Some(codex.clone()),
                    PATIENT,
                );
                assert_eq!(trust.state, HookTrustState::ReviewRequired);
                fs::read_to_string(home.0.join("asked"))
                    .unwrap()
                    .lines()
                    .count()
            };

            assert_eq!(asked(), 1);
            assert_eq!(asked(), 1);
            // The user trusts the hooks: Codex records it in its config.
            fs::write(home.0.join("config.toml"), format!("{PLUGIN}# trusted\n")).unwrap();
            assert_eq!(asked(), 2);
            // The plugin is upgraded.
            fs::write(plugin.join("hooks.json"), "{\"hooks\":{}}").unwrap();
            assert_eq!(asked(), 3);
            assert_eq!(asked(), 3);
            fs::write(home.saved(), "damaged").unwrap();
            assert_eq!(asked(), 4);
        }

        #[test]
        fn a_saved_answer_expires_and_a_failure_expires_sooner() {
            let home = Home::new(None);
            let save = |trust: CodexHookTrust| {
                let answer = SavedAnswer {
                    fingerprint: "a".into(),
                    checked_at: 1_000_000,
                    trust,
                };
                fs::write(home.saved(), serde_json::to_string(&answer).unwrap()).unwrap();
            };
            let found = |age: u64| saved_answer(&home.saved(), "a", 1_000_000 + age).is_some();

            save(CodexHookTrust::new(HookTrustState::Trusted));
            assert!(found(ANSWER_LIFETIME.as_secs() - 1) && !found(ANSWER_LIFETIME.as_secs()));
            assert!(saved_answer(&home.saved(), "b", 1_000_000).is_none());
            assert!(saved_answer(&home.saved(), "a", 999_999).is_none());
            save(CodexHookTrust::unknown("codex_timed_out"));
            assert!(found(FAILURE_LIFETIME.as_secs() - 1) && !found(FAILURE_LIFETIME.as_secs()));
        }

        #[test]
        fn an_older_codex_that_cannot_list_hooks_is_unknown() {
            let home = Home::new(Some(PLUGIN));
            let trust = home.check(
                "echo '{\"id\":2,\"error\":{\"code\":-32601,\"message\":\"no\"}}'; cat >/dev/null",
                PATIENT,
            );
            assert_eq!(trust, CodexHookTrust::unknown("codex_cannot_list_hooks"));
        }

        #[test]
        fn a_codex_that_exits_is_unknown() {
            let home = Home::new(Some(PLUGIN));
            assert_eq!(
                home.check("exit 1", PATIENT),
                CodexHookTrust::unknown("codex_exited")
            );
        }

        #[test]
        fn a_codex_that_hangs_is_stopped() {
            let home = Home::new(Some(PLUGIN));
            let started = Instant::now();
            let trust = home.check(
                "echo $$ > \"$(dirname \"$0\")/pid\"; exec sleep 60",
                Duration::from_secs(2),
            );
            assert_eq!(trust, CodexHookTrust::unknown("codex_timed_out"));
            assert!(started.elapsed() < Duration::from_secs(20));
            let pid = fs::read_to_string(home.0.join("pid")).unwrap();
            let alive = Command::new("kill")
                .args(["-0", pid.trim()])
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success();
            assert!(!alive, "the probe must not outlive the check");
        }
    }
}
