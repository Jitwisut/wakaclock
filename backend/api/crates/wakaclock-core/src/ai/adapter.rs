//! planai2.md Phase 1 (decision p1.0 / D6): the **declarative adapter manifest**.
//!
//! One manifest describes how to detect, install, health-check and rate the trust
//! of a single AI coding agent's integration. It is deliberately data, not code:
//! adding an agent is adding a manifest, and the correlation / heartbeat layers
//! never learn a new agent's name (planai2.md §"Adapter manifest" + acceptance
//! p1.A1). The manifest is **not** part of the `BrokerEventV1` wire envelope — it
//! never travels with an event.

use std::io;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::broker::BrokerChangeKind;

/// How far an adapter has been proven to work. `Unverified` is the only value a
/// manifest may claim without evidence — `Verified` requires a recorded live check
/// (planai2.md line 604: a fixture is not live verification).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    /// No live run against the real tool yet — treat its output as best-effort.
    #[default]
    Unverified,
    /// Code exists and parses fixtures, but the real payload shape is unconfirmed.
    Scaffold,
    /// Exercised against the real tool; `Verification::live_checked_at` is set.
    Verified,
}

/// The trust record for an adapter. Construct through the smart constructors so a
/// `Verified` value cannot exist without its evidence; `validate` re-checks that
/// invariant after deserialization.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verification {
    #[serde(default)]
    pub status: VerificationStatus,
    /// When the adapter was last run against the real tool. Required for `Verified`.
    #[serde(default)]
    pub live_checked_at: Option<DateTime<Utc>>,
    /// The tool/app version the live check ran against.
    #[serde(default)]
    pub tool_version: Option<String>,
    /// Free-text, metadata only (never a payload sample).
    #[serde(default)]
    pub notes: Option<String>,
}

impl Default for Verification {
    fn default() -> Self {
        Self::unverified()
    }
}

impl Verification {
    pub fn unverified() -> Self {
        Self {
            status: VerificationStatus::Unverified,
            live_checked_at: None,
            tool_version: None,
            notes: None,
        }
    }

    pub fn scaffold(notes: impl Into<String>) -> Self {
        Self {
            status: VerificationStatus::Scaffold,
            live_checked_at: None,
            tool_version: None,
            notes: Some(notes.into()),
        }
    }

    /// The only way to mint a `Verified` record — it demands the evidence.
    pub fn verified(live_checked_at: DateTime<Utc>, tool_version: impl Into<String>) -> Self {
        Self {
            status: VerificationStatus::Verified,
            live_checked_at: Some(live_checked_at),
            tool_version: Some(tool_version.into()),
            notes: None,
        }
    }

    /// `Verified` requires a live-check timestamp; anything else is a lie and is
    /// reported as `Scaffold` instead.
    pub fn effective_status(&self) -> VerificationStatus {
        match self.status {
            VerificationStatus::Verified if self.live_checked_at.is_none() => {
                VerificationStatus::Scaffold
            }
            other => other,
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.status == VerificationStatus::Verified && self.live_checked_at.is_none() {
            return Err("verification_status=verified requires live_checked_at".to_string());
        }
        Ok(())
    }
}

/// How to find the agent's executable on `PATH`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExecutableDetection {
    /// Candidate command names (`["codex"]`, `["claude"]`, `["gemini"]`).
    pub command_names: Vec<String>,
    /// Argument that prints a version string, if the tool has one.
    #[serde(default)]
    pub version_arg: Option<String>,
}

/// How the AtoAxis integration is wired into the agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum InstallStrategy {
    /// A first-class plugin/extension the agent installs (`claude plugin ...`,
    /// `gemini extensions install ...`).
    NativePlugin { install_args: Vec<String> },
    /// A managed block written into the agent's own config file, under a marker.
    ConfigHookBlock {
        /// Path relative to `$HOME`, e.g. `.codex/config.toml`.
        config_path_from_home: String,
        /// The comment marker that bounds the AtoAxis-managed region.
        marker: String,
    },
    /// No install possible — only the passive transcript scanner applies.
    TranscriptOnly,
    /// Requires a manual step the platform forces on the user.
    Manual { instruction: String },
}

/// Which native hook points the agent exposes. All default `false` so an
/// unfilled manifest under-claims rather than over-claims.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct NativeHookCapabilities {
    #[serde(default)]
    pub pre_tool_use: bool,
    #[serde(default)]
    pub post_tool_use: bool,
    #[serde(default)]
    pub session_lifecycle: bool,
    #[serde(default)]
    pub apply_patch: bool,
    #[serde(default)]
    pub shell_mutation: bool,
}

/// How to tell whether a live adapter is actually feeding the pipeline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum HealthProbe {
    /// The transcript's mtime should be within `max_lag_seconds` of its cursor.
    TranscriptFreshness { max_lag_seconds: u64 },
    /// A native-hook event should have arrived within `max_age_seconds`.
    HookEventRecency { max_age_seconds: u64 },
    /// Nothing to probe (e.g. a pure scaffold).
    None,
}

/// The full declarative description of one agent integration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdapterManifest {
    /// Stable id — must match `crate::ai::normalize_agent_id` output.
    pub id: String,
    pub provider: String,
    pub executable: ExecutableDetection,
    pub install: InstallStrategy,
    #[serde(default)]
    pub native_hooks: NativeHookCapabilities,
    /// Glob-ish paths, relative to `$HOME`, where this agent writes transcripts.
    #[serde(default)]
    pub transcript_roots: Vec<String>,
    /// Known payload/transcript schema shapes this adapter can parse.
    #[serde(default)]
    pub payload_schema_versions: Vec<String>,
    #[serde(default)]
    pub supported_change_kinds: Vec<BrokerChangeKind>,
    #[serde(default)]
    pub verification: Verification,
    #[serde(default = "default_health_probe")]
    pub health_probe: HealthProbe,
}

/// The implementation selected by the adapter catalog.  A manifest can be
/// useful for discovery without having a local installer or transcript parser;
/// keeping that distinction in the registry prevents callers from treating
/// every `InstallStrategy` value as executable code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AdapterRuntime {
    ClaudeCode,
    Codex,
    GeminiCli,
    KiloCode,
    KimiCodeCli,
    #[default]
    None,
}

impl AdapterRuntime {
    /// Whether transcript edits from this runtime may be sent as heartbeats.
    ///
    /// Every heartbeat becomes a timeline anchor, even with `active_seconds = 0`, so a
    /// newly added transcript parser would add AI time on its first sync. New runtimes
    /// therefore send usage only and keep their edits locally (`dry_run_edits`) until
    /// a separate, certified approval turns this on. Claude Code, Codex and Gemini CLI
    /// already sent transcript edits before that rule and keep doing so.
    pub fn emits_edit_heartbeats(self) -> bool {
        matches!(self, Self::ClaudeCode | Self::Codex | Self::GeminiCli)
    }
}

/// Versioned, resolved registry entry consumed by CLI and editor installers.
/// `manifest` is flattened so older clients can continue reading the ordinary
/// adapter fields while newer clients also get aliases, platform support,
/// implementation selection and the resource set required for installation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdapterCatalogEntry {
    #[serde(flatten)]
    pub manifest: AdapterManifest,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub supported_platforms: Vec<String>,
    #[serde(default)]
    pub runtime: AdapterRuntime,
    #[serde(default)]
    pub resources: Vec<String>,
    #[serde(default)]
    pub activity_capabilities: Vec<super::activity_capability::ActivityCapability>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdapterCatalogV1 {
    pub schema_version: u8,
    pub adapters: Vec<AdapterCatalogEntry>,
}

pub const ADAPTER_CATALOG_SCHEMA_VERSION: u8 = 1;

impl AdapterCatalogEntry {
    pub fn id(&self) -> &str {
        &self.manifest.id
    }

    pub fn supports_platform(&self, platform: &str) -> bool {
        self.supported_platforms.is_empty()
            || self
                .supported_platforms
                .iter()
                .any(|candidate| candidate == platform)
    }
}

fn default_health_probe() -> HealthProbe {
    HealthProbe::None
}

impl AdapterManifest {
    /// Structural checks a registry runs on load (planai2.md p1.3): non-empty id
    /// and provider, and the "no verified without evidence" rule.
    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() {
            return Err("adapter manifest id is empty".to_string());
        }
        if self.provider.trim().is_empty() {
            return Err(format!("adapter '{}' has no provider", self.id));
        }
        self.verification
            .validate()
            .map_err(|error| format!("adapter '{}': {error}", self.id))?;
        Ok(())
    }

    /// The status to *show*, never above what the evidence supports.
    pub fn effective_status(&self) -> VerificationStatus {
        self.verification.effective_status()
    }

    pub fn is_live_verified(&self) -> bool {
        self.effective_status() == VerificationStatus::Verified
    }
}

// ---------------------------------------------------------------------------
// planai2.md Phase 1 — p1.4 adapter registry
// ---------------------------------------------------------------------------

/// What `AdapterRegistry::install` did or wants the caller to do. The registry
/// itself only ever touches a config *file* (the `ConfigHookBlock` strategy);
/// anything that needs a subprocess (`claude plugin install`, …) or a human is
/// returned as a plan so the registry stays pure, testable and correlation-free
/// (planai2.md acceptance p1.A1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallOutcome {
    /// A managed block was written into the agent's config file just now.
    ConfigBlockWritten { config_path: PathBuf },
    /// The managed block (identified by its marker) was already present — no write.
    AlreadyInstalled,
    /// The caller must run this external command to finish install.
    RequiresExternalCommand { program: String, args: Vec<String> },
    /// The platform forces a manual step; surface this text to the user.
    ManualStep { instruction: String },
    /// Passive transcript-only adapter — nothing to install.
    NothingToInstall,
}

/// Inputs an install needs that the manifest itself does not carry.
pub struct InstallContext {
    pub home_dir: PathBuf,
    /// The exact managed-block text to write for a `ConfigHookBlock` strategy.
    /// Ignored by the other strategies.
    pub config_block_body: Option<String>,
}

/// An ordered set of `AdapterManifest`s, validated on load, with no two sharing an
/// `id`. Adding an agent is `register()` + a manifest — correlation and heartbeat
/// code never change (planai2.md acceptance p1.A1).
#[derive(Debug, Clone, Default)]
pub struct AdapterRegistry {
    manifests: Vec<AdapterManifest>,
}

impl AdapterRegistry {
    pub fn from_manifests(manifests: Vec<AdapterManifest>) -> Result<Self, String> {
        let mut registry = Self::default();
        for manifest in manifests {
            registry.register(manifest)?;
        }
        Ok(registry)
    }

    /// The manifests for the agents this build actually has a parser for.
    pub fn builtin() -> Self {
        let mut manifests = vec![
            claude_code_manifest(),
            codex_manifest(),
            gemini_cli_manifest(),
        ];
        // planai2.md Phase 2 (p2.3): rollout order 4-10. None of these tools is
        // installed on any inspection machine, so every manifest here is
        // `Scaffold` (a documented payload shape exists) or `Unverified` (nothing
        // to go on yet) — never `Verified`. See VERIFICATION.md.
        manifests.extend(rollout_scaffold_manifests());
        let registry = Self::from_manifests(manifests).expect("builtin manifests are valid");
        registry
            .validate_catalog()
            .expect("builtin adapter catalog is valid");
        registry
    }

    pub fn register(&mut self, manifest: AdapterManifest) -> Result<(), String> {
        manifest.validate()?;
        if self
            .manifests
            .iter()
            .any(|existing| existing.id == manifest.id)
        {
            return Err(format!("adapter '{}' is already registered", manifest.id));
        }
        self.manifests.push(manifest);
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<&AdapterManifest> {
        self.manifests.iter().find(|manifest| manifest.id == id)
    }

    pub fn ids(&self) -> Vec<&str> {
        self.manifests.iter().map(|m| m.id.as_str()).collect()
    }

    pub fn manifests(&self) -> &[AdapterManifest] {
        &self.manifests
    }

    /// Resolve the declarative manifests into the contract shared by CLI and
    /// editor setup.  Metadata lives here rather than in either client, so an
    /// adapter cannot silently appear in one surface with a different alias,
    /// platform or installer implementation.
    pub fn catalog_v1(&self) -> AdapterCatalogV1 {
        AdapterCatalogV1 {
            schema_version: ADAPTER_CATALOG_SCHEMA_VERSION,
            adapters: self
                .manifests
                .iter()
                .map(|manifest| catalog_entry(manifest.clone()))
                .collect(),
        }
    }

    /// Validate the resolved catalog independently of the wire serializer.
    /// Aliases are canonical identifiers, so collisions are rejected before an
    /// installer can choose the wrong adapter.
    pub fn validate_catalog(&self) -> Result<(), String> {
        let catalog = self.catalog_v1();
        let mut names = std::collections::BTreeSet::new();
        for entry in &catalog.adapters {
            if !names.insert(entry.manifest.id.clone()) {
                return Err(format!("duplicate adapter id '{}'", entry.manifest.id));
            }
            for alias in &entry.aliases {
                if alias.trim().is_empty() || !names.insert(alias.clone()) {
                    return Err(format!("duplicate or empty adapter alias '{alias}'"));
                }
            }
            for resource in &entry.resources {
                let path = std::path::Path::new(resource);
                if path.is_absolute() || resource.split('/').any(|part| part == "..") {
                    return Err(format!(
                        "adapter '{}' has unsafe resource path '{resource}'",
                        entry.manifest.id
                    ));
                }
            }
        }
        Ok(())
    }

    /// Idempotent, atomic where it writes. `ConfigHookBlock`: writes the managed
    /// block once (marker-guarded), preserving every existing byte of the file;
    /// a second call is a no-op `AlreadyInstalled`. Other strategies return a plan.
    pub fn install(&self, id: &str, ctx: &InstallContext) -> Result<InstallOutcome, String> {
        let manifest = self
            .get(id)
            .ok_or_else(|| format!("no adapter registered for '{id}'"))?;
        match &manifest.install {
            InstallStrategy::ConfigHookBlock {
                config_path_from_home,
                marker,
            } => {
                let body = ctx.config_block_body.as_deref().ok_or_else(|| {
                    format!("adapter '{id}' needs a config_block_body to install")
                })?;
                let path = ctx.home_dir.join(config_path_from_home);
                install_config_hook_block(&path, marker, body)
                    .map_err(|error| format!("adapter '{id}': {error}"))
            }
            InstallStrategy::NativePlugin { install_args } => {
                let (program, args) = install_args
                    .split_first()
                    .ok_or_else(|| format!("adapter '{id}' NativePlugin has no install command"))?;
                Ok(InstallOutcome::RequiresExternalCommand {
                    program: program.clone(),
                    args: args.to_vec(),
                })
            }
            InstallStrategy::Manual { instruction } => Ok(InstallOutcome::ManualStep {
                instruction: instruction.clone(),
            }),
            InstallStrategy::TranscriptOnly => Ok(InstallOutcome::NothingToInstall),
        }
    }
}

fn catalog_entry(manifest: AdapterManifest) -> AdapterCatalogEntry {
    let (aliases, supported_platforms, runtime, resources) = match manifest.id.as_str() {
        "claude-code" => (
            vec!["claude".to_string()],
            vec!["macos".to_string(), "linux".to_string()],
            AdapterRuntime::ClaudeCode,
            vec![
                "common/emit-event.sh".to_string(),
                "plugins/atoaxis-heartbeat/.claude-plugin/plugin.json".to_string(),
            ],
        ),
        "codex" => (
            vec!["codex-cli".to_string()],
            vec!["macos".to_string(), "linux".to_string()],
            AdapterRuntime::Codex,
            vec![
                "common/emit-event.sh".to_string(),
                "codex/.codex-plugin/plugin.json".to_string(),
                "codex/hooks/hooks.json".to_string(),
                "codex/.agents/plugins/marketplace.json".to_string(),
                "codex/heartbeat-hook.sh".to_string(),
                "codex/git-sweep-before.sh".to_string(),
                "codex/git-sweep-after.sh".to_string(),
                "codex/tool-abort.sh".to_string(),
            ],
        ),
        "gemini-cli" => (
            vec!["gemini".to_string()],
            vec!["macos".to_string(), "linux".to_string()],
            AdapterRuntime::GeminiCli,
            vec![
                "common/emit-event.sh".to_string(),
                "gemini-cli/gemini-extension.json".to_string(),
            ],
        ),
        "kilo-code" => (
            vec!["kilo".to_string(), "kilocode".to_string()],
            vec!["macos".to_string(), "linux".to_string()],
            AdapterRuntime::KiloCode,
            vec![
                "common/emit-event.sh".to_string(),
                "kilo-code/src/plugin.ts".to_string(),
                "kilo-code/installer/entrypoint.ts".to_string(),
            ],
        ),
        "kimi-code-cli" => (
            vec!["kimi".to_string()],
            vec!["macos".to_string(), "linux".to_string()],
            AdapterRuntime::KimiCodeCli,
            vec![
                "common/emit-event.sh".to_string(),
                "kimi-code/installer/install.sh".to_string(),
            ],
        ),
        "cursor" => (
            Vec::new(),
            vec![
                "macos".to_string(),
                "linux".to_string(),
                "windows".to_string(),
            ],
            AdapterRuntime::None,
            vec!["cursor/hooks/hooks.json".to_string()],
        ),
        _ => (
            Vec::new(),
            vec![
                "macos".to_string(),
                "linux".to_string(),
                "windows".to_string(),
            ],
            AdapterRuntime::None,
            Vec::new(),
        ),
    };
    AdapterCatalogEntry {
        activity_capabilities: super::activity_capability::for_adapter(&manifest.id),
        manifest,
        aliases,
        supported_platforms,
        runtime,
        resources,
    }
}

/// Write a marker-bounded managed block into a config file exactly once.
/// - Already contains `marker` ⇒ `AlreadyInstalled`, no write (idempotent).
/// - Otherwise: append `\n{body}\n` to the current contents and replace the file
///   via a temp-file rename (atomic), preserving everything already there.
fn install_config_hook_block(path: &Path, marker: &str, body: &str) -> io::Result<InstallOutcome> {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    if existing.contains(marker) {
        return Ok(InstallOutcome::AlreadyInstalled);
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut next = existing;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push('\n');
    next.push_str(body.trim_end_matches('\n'));
    next.push('\n');

    let staging = path.with_extension(format!("atoaxis-staging-{}", std::process::id()));
    std::fs::write(&staging, next.as_bytes())?;
    std::fs::rename(&staging, path)?;
    Ok(InstallOutcome::ConfigBlockWritten {
        config_path: path.to_path_buf(),
    })
}

fn claude_code_manifest() -> AdapterManifest {
    AdapterManifest {
        id: "claude-code".to_string(),
        provider: "anthropic".to_string(),
        executable: ExecutableDetection {
            command_names: vec!["claude".to_string()],
            version_arg: Some("--version".to_string()),
        },
        install: InstallStrategy::NativePlugin {
            install_args: vec![
                "claude".to_string(),
                "plugin".to_string(),
                "install".to_string(),
                "atoaxis-heartbeat@atoaxis-plugins".to_string(),
            ],
        },
        native_hooks: NativeHookCapabilities {
            pre_tool_use: true,
            post_tool_use: true,
            session_lifecycle: true,
            apply_patch: true,
            shell_mutation: true,
        },
        transcript_roots: vec![".claude/projects".to_string()],
        payload_schema_versions: vec!["jsonl-v1".to_string()],
        supported_change_kinds: vec![BrokerChangeKind::Create, BrokerChangeKind::Modify],
        // The old live check predates the current CLI/plugin bundle. Keep the
        // integration enabled, but require a fresh exact-runtime certification
        // before exposing a Verified label again.
        verification: Verification::scaffold(
            "historical live evidence is stale; recertify the installed Claude Code and bundle tuple",
        ),
        health_probe: HealthProbe::TranscriptFreshness {
            max_lag_seconds: 300,
        },
    }
}

fn codex_manifest() -> AdapterManifest {
    AdapterManifest {
        id: "codex".to_string(),
        provider: "openai".to_string(),
        executable: ExecutableDetection {
            command_names: vec!["codex".to_string()],
            version_arg: Some("--version".to_string()),
        },
        // Codex releases with the plugin command use the versioned local
        // marketplace. The setup layer probes that command and keeps the
        // marker-bounded TOML block only as a compatibility fallback for older
        // CLI/Desktop builds.
        install: InstallStrategy::NativePlugin {
            install_args: vec![
                "codex".to_string(),
                "plugin".to_string(),
                "add".to_string(),
                "atoaxis-heartbeat@atoaxis-local".to_string(),
            ],
        },
        native_hooks: NativeHookCapabilities {
            pre_tool_use: true,
            post_tool_use: true,
            apply_patch: true,
            shell_mutation: true,
            ..Default::default()
        },
        transcript_roots: vec![".codex/sessions".to_string()],
        payload_schema_versions: vec!["response_item".to_string(), "event_msg".to_string()],
        supported_change_kinds: vec![
            BrokerChangeKind::Create,
            BrokerChangeKind::Modify,
            BrokerChangeKind::Delete,
            BrokerChangeKind::Rename,
        ],
        // The previous native-hook run covered codex-cli 0.151.0-alpha.7.1.
        // This workspace currently resolves 0.153.4, so the exact tuple is
        // stale until F5-02 reruns the live CLI matrix. Keep the adapter usable
        // for capture while preventing a version-mismatched global Verified label.
        verification: Verification::scaffold(
            "historical native-hook evidence is pinned to codex-cli 0.151.0-alpha.7.1; refresh the exact current CLI tuple before promotion",
        ),
        health_probe: HealthProbe::TranscriptFreshness {
            max_lag_seconds: 300,
        },
    }
}

fn gemini_cli_manifest() -> AdapterManifest {
    AdapterManifest {
        id: "gemini-cli".to_string(),
        provider: "google".to_string(),
        executable: ExecutableDetection {
            command_names: vec!["gemini".to_string()],
            version_arg: Some("--version".to_string()),
        },
        install: InstallStrategy::NativePlugin {
            install_args: vec![
                "gemini".to_string(),
                "extensions".to_string(),
                "install".to_string(),
            ],
        },
        native_hooks: NativeHookCapabilities::default(),
        transcript_roots: vec![".gemini/tmp".to_string()],
        payload_schema_versions: vec!["jsonl-edit-result".to_string()],
        supported_change_kinds: vec![BrokerChangeKind::Create, BrokerChangeKind::Modify],
        // No Gemini CLI on any inspection machine — entirely unverified.
        verification: Verification::unverified(),
        health_probe: HealthProbe::TranscriptFreshness {
            max_lag_seconds: 600,
        },
    }
}

/// A minimal all-`false` capability set for a rollout scaffold whose real hook
/// surface has not been inspected.
fn no_hooks() -> NativeHookCapabilities {
    NativeHookCapabilities::default()
}

/// planai2.md Phase 2 (p2.3) plus Universal AI Detection rollout. Every entry is a
/// manifest only —
/// no parser, no verified capability — recorded so the pipeline *knows about* the
/// agent and can show it as `scaffold` / `unverified` rather than pretending it
/// does not exist. Cursor is `Scaffold` because a documented hook payload shape
/// exists (`extensions/ai-agents/cursor/`); the rest are `Unverified`.
fn rollout_scaffold_manifests() -> Vec<AdapterManifest> {
    let file_kinds = vec![BrokerChangeKind::Create, BrokerChangeKind::Modify];
    vec![
        AdapterManifest {
            id: "cursor".to_string(),
            provider: "anysphere".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["cursor".to_string()],
                version_arg: None,
            },
            install: InstallStrategy::ConfigHookBlock {
                config_path_from_home: ".cursor/hooks.json".to_string(),
                marker: "atoaxis".to_string(),
            },
            native_hooks: NativeHookCapabilities {
                pre_tool_use: true,
                post_tool_use: true,
                apply_patch: true,
                shell_mutation: true,
                ..Default::default()
            },
            // Read by CursorFamilyParser (usage only; edits stay dry-run until certified).
            transcript_roots: vec![
                "Library/Application Support/Cursor/User/globalStorage/state.vscdb".to_string(),
                ".config/Cursor/User/globalStorage/state.vscdb".to_string(),
                "AppData/Roaming/Cursor/User/globalStorage/state.vscdb".to_string(),
            ],
            payload_schema_versions: vec!["afterFileEdit-v1".to_string()],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::scaffold(
                "hook payload shape from Cursor public docs only; extensions/ai-agents/cursor/ is a scaffold, not run against a real Cursor",
            ),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "kilo-code".to_string(),
            // Kilo can route to OpenAI, Anthropic, Moonshot, DeepSeek or a local
            // model. `multi-provider` is intentionally not presented as the model
            // vendor; the native plugin reports provider/model per tool call.
            provider: "multi-provider".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["kilo".to_string(), "kilocode".to_string()],
                version_arg: Some("--version".to_string()),
            },
            install: InstallStrategy::NativePlugin {
                install_args: vec![
                    "kilo".to_string(),
                    "plugin".to_string(),
                    "@atoaxis/kilo-code".to_string(),
                ],
            },
            native_hooks: NativeHookCapabilities {
                pre_tool_use: true,
                post_tool_use: true,
                session_lifecycle: true,
                shell_mutation: true,
                ..Default::default()
            },
            transcript_roots: vec![".config/kilo/sessions".to_string()],
            payload_schema_versions: vec!["kilo-plugin-event-v1".to_string()],
            supported_change_kinds: vec![
                BrokerChangeKind::Create,
                BrokerChangeKind::Modify,
                BrokerChangeKind::Rename,
                BrokerChangeKind::Delete,
            ],
            verification: Verification::scaffold(
                "native plugin package is implemented from Kilo's documented hook surface; real Kilo CLI and VS Code runs are still required",
            ),
            health_probe: HealthProbe::HookEventRecency {
                max_age_seconds: 900,
            },
        },
        AdapterManifest {
            id: "kimi-code-cli".to_string(),
            provider: "moonshot".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["kimi".to_string()],
                version_arg: Some("--version".to_string()),
            },
            install: InstallStrategy::ConfigHookBlock {
                // Current Kimi releases use ~/.kimi-code; the installer and
                // doctor also recognize the legacy ~/.kimi Beta location.
                config_path_from_home: ".kimi-code/config.toml".to_string(),
                marker: "# AtoAxis managed Kimi Code hooks".to_string(),
            },
            native_hooks: NativeHookCapabilities {
                pre_tool_use: true,
                post_tool_use: true,
                session_lifecycle: true,
                shell_mutation: true,
                ..Default::default()
            },
            transcript_roots: vec![".kimi-code/sessions".to_string(), ".kimi/sessions".to_string()],
            payload_schema_versions: vec!["kimi-hooks-v1".to_string(), "stream-json-v1".to_string()],
            supported_change_kinds: vec![
                BrokerChangeKind::Create,
                BrokerChangeKind::Modify,
                BrokerChangeKind::Rename,
                BrokerChangeKind::Delete,
            ],
            verification: Verification::scaffold(
                "Kimi Code hooks are Beta; install and capture a real payload before promoting to Verified",
            ),
            health_probe: HealthProbe::HookEventRecency {
                max_age_seconds: 900,
            },
        },
        AdapterManifest {
            id: "deep-code".to_string(),
            // Product identity must be confirmed by the owner; a model vendor
            // name is not evidence for a standalone client integration.
            provider: "unconfirmed".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["deep-code".to_string()],
                version_arg: Some("--version".to_string()),
            },
            install: InstallStrategy::Manual {
                instruction: "product_identity_unconfirmed: confirm the product before hook setup".to_string(),
            },
            native_hooks: no_hooks(),
            transcript_roots: vec![],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            // A model name or process presence cannot promote this adapter.  It
            // stays unverified until a real client→broker→backend run exists.
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "antigravity".to_string(),
            provider: "google".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["antigravity".to_string()],
                version_arg: None,
            },
            install: InstallStrategy::Manual {
                instruction: "no documented AtoAxis integration point yet".to_string(),
            },
            native_hooks: no_hooks(),
            // Read by AntigravityParser (JSONL only; usage-only, edits stay dry-run).
            transcript_roots: vec![
                ".gemini/antigravity/brain".to_string(),
                ".gemini/antigravity-ide/brain".to_string(),
                ".gemini/antigravity-cli/brain".to_string(),
                ".gemini/antigravity-acp/brain".to_string(),
            ],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "copilot".to_string(),
            provider: "github".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["copilot".to_string()],
                version_arg: Some("--version".to_string()),
            },
            install: InstallStrategy::Manual {
                instruction: "Copilot CLI/IDE hook surface not yet inspected".to_string(),
            },
            native_hooks: no_hooks(),
            // Read by CopilotParser; edits stay dry-run until certified.
            transcript_roots: vec![
                "Library/Application Support/Code/User/workspaceStorage/*/GitHub.copilot-chat/transcripts".to_string(),
                ".config/Code/User/workspaceStorage/*/GitHub.copilot-chat/transcripts".to_string(),
                "AppData/Roaming/Code/User/workspaceStorage/*/GitHub.copilot-chat/transcripts".to_string(),
                ".copilot/session-state".to_string(),
            ],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "windsurf".to_string(),
            provider: "codeium".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["windsurf".to_string()],
                version_arg: None,
            },
            install: InstallStrategy::Manual {
                instruction: "Windsurf hook surface not yet inspected".to_string(),
            },
            native_hooks: no_hooks(),
            // Read by CursorFamilyParser (usage only; edits stay dry-run until certified).
            transcript_roots: vec![
                "Library/Application Support/Windsurf/User/globalStorage/state.vscdb".to_string(),
                ".config/Windsurf/User/globalStorage/state.vscdb".to_string(),
                "AppData/Roaming/Windsurf/User/globalStorage/state.vscdb".to_string(),
            ],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "cline".to_string(),
            provider: "cline".to_string(),
            executable: ExecutableDetection {
                command_names: vec![],
                version_arg: None,
            },
            install: InstallStrategy::Manual {
                instruction: "macOS: wakaclock ai activity-setup --adapter cline --yes, then enable Cline Hooks. Foreign hook files are preserved; Windows provider-version contract evidence is pending".to_string(),
            },
            native_hooks: NativeHookCapabilities {
                pre_tool_use: true,
                post_tool_use: true,
                session_lifecycle: true,
                ..Default::default()
            },
            transcript_roots: vec![],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::scaffold("documented metadata-only native file hooks are wired on macOS; native version and Windows certification remain pending"),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "roo-code".to_string(),
            provider: "roo-code".to_string(),
            executable: ExecutableDetection {
                command_names: vec![],
                version_arg: None,
            },
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "opencode".to_string(),
            provider: "opencode".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["opencode".to_string()],
                version_arg: Some("--version".to_string()),
            },
            // Session database read by SqliteAppParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![".local/share/opencode".to_string()],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "qwen-code".to_string(),
            provider: "alibaba".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["qwen".to_string()],
                version_arg: Some("--version".to_string()),
            },
            // Transcript-only: read by JsonlFamilyParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![".qwen/projects".to_string()],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "pi".to_string(),
            provider: "pi".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["pi".to_string()],
                version_arg: Some("--version".to_string()),
            },
            // Transcript-only: read by JsonlFamilyParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![".pi/agent/sessions".to_string()],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "kiro".to_string(),
            provider: "aws".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["kiro-cli".to_string()],
                version_arg: Some("--version".to_string()),
            },
            // Transcript-only: read by JsonlFamilyParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![".kiro/sessions".to_string()],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "factory-droid".to_string(),
            provider: "factory".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["droid".to_string()],
                version_arg: Some("--version".to_string()),
            },
            // Transcript-only: read by JsonlFamilyParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![".factory/sessions".to_string()],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "ibm-bob".to_string(),
            provider: "ibm".to_string(),
            executable: ExecutableDetection {
                command_names: vec![],
                version_arg: None,
            },
            // Transcript-only: task logs read by UiMessagesParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![
                "Library/Application Support/IBM Bob/User/globalStorage/ibm.bob-code/tasks".to_string(),
                "Library/Application Support/Bob-IDE/User/globalStorage/ibm.bob-code/tasks".to_string(),
            ],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "qoder".to_string(),
            provider: "qoder".to_string(),
            executable: ExecutableDetection {
                command_names: vec![],
                version_arg: None,
            },
            // Transcript-only: local.db read by SqliteAppParser; usage only, edits dry-run.
            install: InstallStrategy::TranscriptOnly,
            native_hooks: no_hooks(),
            transcript_roots: vec![
                "Library/Application Support/Qoder/SharedClientCache/cache/db".to_string(),
            ],
            payload_schema_versions: vec![],
            supported_change_kinds: file_kinds.clone(),
            verification: Verification::unverified(),
            health_probe: HealthProbe::None,
        },
        AdapterManifest {
            id: "generic-mcp".to_string(),
            provider: "generic".to_string(),
            executable: ExecutableDetection {
                command_names: vec![],
                version_arg: None,
            },
            // The generic ingress *is* `wakaclock ai emit --json` / `ai tool-before`
            // / `ai tool-after` — that path is real and tested (p2.2), hence
            // `Scaffold` not `Unverified`, but no specific producer is verified.
            install: InstallStrategy::Manual {
                instruction: "emit metadata-only events via `wakaclock ai emit --json`".to_string(),
            },
            native_hooks: NativeHookCapabilities {
                pre_tool_use: true,
                post_tool_use: true,
                apply_patch: true,
                shell_mutation: true,
                ..Default::default()
            },
            transcript_roots: vec![],
            payload_schema_versions: vec!["ai-emit-v1".to_string()],
            supported_change_kinds: vec![
                BrokerChangeKind::Create,
                BrokerChangeKind::Modify,
                BrokerChangeKind::Rename,
                BrokerChangeKind::Delete,
            ],
            verification: Verification::scaffold(
                "the `wakaclock ai emit` ingress path is tested; no specific external MCP producer is live-verified",
            ),
            health_probe: HealthProbe::None,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_manifest() -> AdapterManifest {
        AdapterManifest {
            id: "codex".to_string(),
            provider: "openai".to_string(),
            executable: ExecutableDetection {
                command_names: vec!["codex".to_string()],
                version_arg: Some("--version".to_string()),
            },
            install: InstallStrategy::ConfigHookBlock {
                config_path_from_home: ".codex/config.toml".to_string(),
                marker: "# AtoAxis managed AI attribution hook".to_string(),
            },
            native_hooks: NativeHookCapabilities {
                post_tool_use: true,
                apply_patch: true,
                ..Default::default()
            },
            transcript_roots: vec![".codex/sessions".to_string()],
            payload_schema_versions: vec!["response_item".to_string(), "event_msg".to_string()],
            supported_change_kinds: vec![
                BrokerChangeKind::Create,
                BrokerChangeKind::Modify,
                BrokerChangeKind::Delete,
                BrokerChangeKind::Rename,
            ],
            verification: Verification::unverified(),
            health_probe: HealthProbe::TranscriptFreshness {
                max_lag_seconds: 300,
            },
        }
    }

    #[test]
    fn manifest_round_trips_through_json() {
        let manifest = base_manifest();
        let json = serde_json::to_string(&manifest).unwrap();
        let back: AdapterManifest = serde_json::from_str(&json).unwrap();
        assert_eq!(manifest, back);
    }

    #[test]
    fn builtin_catalog_is_versioned_and_resolves_runtime_metadata() {
        let registry = AdapterRegistry::builtin();
        registry.validate_catalog().unwrap();
        let catalog = registry.catalog_v1();
        assert_eq!(catalog.schema_version, ADAPTER_CATALOG_SCHEMA_VERSION);
        let codex = catalog
            .adapters
            .iter()
            .find(|entry| entry.id() == "codex")
            .unwrap();
        assert_eq!(codex.runtime, AdapterRuntime::Codex);
        assert!(codex.aliases.iter().any(|alias| alias == "codex-cli"));
        assert!(codex
            .resources
            .iter()
            .any(|path| path.ends_with("heartbeat-hook.sh")));
        assert!(codex.supports_platform("macos"));
        assert!(!codex.supports_platform("windows"));
    }

    #[test]
    fn verification_status_defaults_to_unverified() {
        // A manifest that omits `verification` entirely.
        let json = r#"{
            "id": "cursor",
            "provider": "anysphere",
            "executable": { "command_names": ["cursor"] },
            "install": { "kind": "transcript_only" }
        }"#;
        let manifest: AdapterManifest = serde_json::from_str(json).unwrap();
        assert_eq!(manifest.verification.status, VerificationStatus::Unverified);
        assert_eq!(manifest.effective_status(), VerificationStatus::Unverified);
        assert!(!manifest.is_live_verified());
        assert!(matches!(manifest.health_probe, HealthProbe::None));
        manifest.validate().unwrap();
    }

    #[test]
    fn a_manifest_cannot_claim_verified_without_a_live_check() {
        // Hand-rolled JSON that lies: status verified, no evidence.
        let json = r#"{
            "id": "codex",
            "provider": "openai",
            "executable": { "command_names": ["codex"] },
            "install": { "kind": "transcript_only" },
            "verification": { "status": "verified" }
        }"#;
        let manifest: AdapterManifest = serde_json::from_str(json).unwrap();
        assert!(
            manifest.validate().is_err(),
            "validate must reject verified-without-evidence"
        );
        // ...and the shown status degrades rather than lying.
        assert_eq!(manifest.effective_status(), VerificationStatus::Scaffold);
        assert!(!manifest.is_live_verified());

        // The smart constructor is the only honest path to Verified.
        let mut ok = base_manifest();
        ok.verification = Verification::verified(Utc::now(), "codex 0.44.0");
        ok.validate().unwrap();
        assert!(ok.is_live_verified());
    }

    #[test]
    fn validate_rejects_an_empty_id_or_provider() {
        let mut m = base_manifest();
        m.id = "  ".to_string();
        assert!(m.validate().is_err());
        let mut m = base_manifest();
        m.provider = String::new();
        assert!(m.validate().is_err());
    }

    fn temp_home(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wakaclock-registry-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn builtin_registry_loads_and_validates_every_manifest() {
        let registry = AdapterRegistry::builtin();
        // The three with a real parser, followed by the p2.3 rollout scaffolds.
        assert_eq!(
            &registry.ids()[..3],
            &["claude-code", "codex", "gemini-cli"]
        );
        for manifest in registry.manifests() {
            manifest.validate().unwrap();
        }
        // Trust is graded honestly.
        assert_eq!(
            registry.get("claude-code").unwrap().effective_status(),
            VerificationStatus::Scaffold
        );
        assert_eq!(
            registry.get("codex").unwrap().effective_status(),
            VerificationStatus::Scaffold
        );
        assert_eq!(
            registry.get("gemini-cli").unwrap().effective_status(),
            VerificationStatus::Unverified
        );
    }

    #[test]
    fn p2_a4_no_builtin_adapter_reports_a_verification_state_it_cannot_back() {
        // planai2.md p2.A4: every adapter's verification status is recorded and
        // honest — `Verified` only ever appears alongside its evidence
        // (`live_checked_at` + `tool_version`); everything else is Scaffold /
        // Unverified. The human-readable record lives in VERIFICATION.md.
        for manifest in AdapterRegistry::builtin().manifests() {
            manifest.validate().unwrap();
            match manifest.effective_status() {
                VerificationStatus::Verified => {
                    assert!(
                        manifest.verification.live_checked_at.is_some()
                            && manifest.verification.tool_version.is_some(),
                        "{} claims Verified without evidence",
                        manifest.id
                    );
                }
                VerificationStatus::Scaffold | VerificationStatus::Unverified => {
                    assert!(!manifest.is_live_verified());
                }
            }
        }
    }

    #[test]
    fn p2_3_rollout_adapters_are_registered_and_never_claim_verified() {
        // planai2.md p2.3: every rollout scaffold is known to the registry, and
        // NONE is live-verified — Cursor / generic-MCP are `Scaffold` (a
        // documented / tested shape exists), the rest `Unverified`.
        let registry = AdapterRegistry::builtin();
        for id in [
            "cursor",
            "kilo-code",
            "kimi-code-cli",
            "deep-code",
            "antigravity",
            "copilot",
            "windsurf",
            "cline",
            "roo-code",
            "opencode",
            "generic-mcp",
        ] {
            let manifest = registry
                .get(id)
                .unwrap_or_else(|| panic!("rollout adapter {id} not registered"));
            manifest.validate().unwrap();
            assert!(
                !manifest.is_live_verified(),
                "rollout scaffold {id} must not claim verified"
            );
            assert!(matches!(
                manifest.effective_status(),
                VerificationStatus::Scaffold | VerificationStatus::Unverified
            ));
        }
        assert_eq!(
            registry.get("cursor").unwrap().effective_status(),
            VerificationStatus::Scaffold
        );
        assert_eq!(
            registry.get("windsurf").unwrap().effective_status(),
            VerificationStatus::Unverified
        );
        assert_eq!(
            registry.get("kilo-code").unwrap().effective_status(),
            VerificationStatus::Scaffold
        );
        assert_eq!(
            registry.get("kimi-code-cli").unwrap().effective_status(),
            VerificationStatus::Scaffold
        );
        // Only adapters with recorded live evidence may be verified.
        let verified: Vec<&str> = registry
            .manifests()
            .iter()
            .filter(|m| m.is_live_verified())
            .map(|m| m.id.as_str())
            .collect();
        assert!(verified.is_empty());
    }

    #[test]
    fn a_new_adapter_registers_and_installs_end_to_end_without_touching_core() {
        // planai2.md acceptance p1.A1 — a brand-new agent is a manifest + register(),
        // nothing else. This test imports only the adapter module.
        let mut registry = AdapterRegistry::default();
        registry
            .register(AdapterManifest {
                id: "acme-agent".to_string(),
                provider: "acme".to_string(),
                executable: ExecutableDetection {
                    command_names: vec!["acme".to_string()],
                    version_arg: None,
                },
                install: InstallStrategy::ConfigHookBlock {
                    config_path_from_home: ".acme/config.toml".to_string(),
                    marker: "# AtoAxis managed acme hook".to_string(),
                },
                native_hooks: NativeHookCapabilities::default(),
                transcript_roots: vec![],
                payload_schema_versions: vec![],
                supported_change_kinds: vec![BrokerChangeKind::Modify],
                verification: Verification::unverified(),
                health_probe: HealthProbe::None,
            })
            .unwrap();

        let home = temp_home("acme");
        // A config file the user already had, with an unrelated key.
        std::fs::create_dir_all(home.join(".acme")).unwrap();
        std::fs::write(
            home.join(".acme/config.toml"),
            "[user]\nname = \"keep me\"\n",
        )
        .unwrap();

        let ctx = InstallContext {
            home_dir: home.clone(),
            config_block_body: Some(
                "# AtoAxis managed acme hook\n[hooks]\nenabled = true".to_string(),
            ),
        };

        // First install writes the block.
        let first = registry.install("acme-agent", &ctx).unwrap();
        assert!(matches!(first, InstallOutcome::ConfigBlockWritten { .. }));
        let after_first = std::fs::read_to_string(home.join(".acme/config.toml")).unwrap();
        assert!(after_first.contains("name = \"keep me\"")); // user config preserved
        assert!(after_first.contains("# AtoAxis managed acme hook"));

        // Second install is a no-op — idempotent, file byte-identical.
        let second = registry.install("acme-agent", &ctx).unwrap();
        assert_eq!(second, InstallOutcome::AlreadyInstalled);
        let after_second = std::fs::read_to_string(home.join(".acme/config.toml")).unwrap();
        assert_eq!(after_first, after_second);

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_returns_a_plan_for_native_plugin_and_manual_strategies() {
        let registry = AdapterRegistry::builtin();
        let ctx = InstallContext {
            home_dir: temp_home("plan"),
            config_block_body: None,
        };
        match registry.install("claude-code", &ctx).unwrap() {
            InstallOutcome::RequiresExternalCommand { program, args } => {
                assert_eq!(program, "claude");
                assert!(args.contains(&"install".to_string()));
            }
            other => panic!("expected an external-command plan, got {other:?}"),
        }
        let _ = std::fs::remove_dir_all(&ctx.home_dir);
    }

    #[test]
    fn duplicate_ids_are_rejected() {
        let mut registry = AdapterRegistry::default();
        registry.register(base_manifest()).unwrap();
        assert!(registry.register(base_manifest()).is_err());
    }

    // --- planai2.md Phase 1 acceptance ---------------------------------------

    #[test]
    fn p1_a2_a_scaffold_or_unverified_adapter_is_never_shown_as_verified() {
        // Every surface that reports trust must agree: only a live-checked adapter
        // is `Verified`. Checked across the whole builtin set and a lying manifest.
        for manifest in AdapterRegistry::builtin().manifests() {
            let live = manifest.verification.live_checked_at.is_some();
            assert_eq!(
                manifest.is_live_verified(),
                live && manifest.effective_status() == VerificationStatus::Verified
            );
            if !live {
                assert_ne!(manifest.effective_status(), VerificationStatus::Verified);
            }
        }
        let lying: AdapterManifest = serde_json::from_str(
            r#"{"id":"x","provider":"y","executable":{"command_names":["x"]},
                "install":{"kind":"transcript_only"},
                "verification":{"status":"verified"}}"#,
        )
        .unwrap();
        assert_eq!(lying.effective_status(), VerificationStatus::Scaffold);
        assert!(!lying.is_live_verified());
        assert!(lying.validate().is_err());
    }

    #[test]
    fn p1_a4_every_builtin_adapter_produces_the_same_broker_envelope_shape() {
        // "Every adapter emits the same metadata shape into the broker" — there is
        // exactly one envelope type (`BrokerEventV1`); an event built for any agent
        // normalizes and round-trips identically regardless of `agent`.
        use crate::ai::{AiConfidence, AiEventSource};
        use crate::broker::{BrokerEventType, BrokerEventV1, BROKER_SCHEMA_VERSION};
        use chrono::Utc;

        for manifest in AdapterRegistry::builtin().manifests() {
            for kind in &manifest.supported_change_kinds {
                let event = BrokerEventV1 {
                    schema_version: BROKER_SCHEMA_VERSION,
                    producer_version: Some(crate::ai::producer::PRODUCER_CONTRACT_VERSION),
                    event_type: BrokerEventType::FileChange,
                    event_id: format!("{}-evt", manifest.id),
                    occurred_at: Utc::now(),
                    entity: "/workspace/src/main.rs".to_string(),
                    project_root: Some("/workspace".to_string()),
                    change_kind: *kind,
                    previous_entity: matches!(kind, crate::broker::BrokerChangeKind::Rename)
                        .then(|| "/workspace/src/old.rs".to_string()),
                    agent: manifest.id.clone(),
                    provider: Some(manifest.provider.clone()),
                    model: None,
                    session_id: Some("s1".to_string()),
                    turn_id: None,
                    identity_message_id: None,
                    identity_status: None,
                    identity_reason: None,
                    identity_source: None,
                    producer_surface: None,
                    source: AiEventSource::AgentHook,
                    confidence: AiConfidence::Verified,
                    actor_type: None,
                    actor_confidence: None,
                    lines_added: Some(1),
                    lines_deleted: Some(0),
                    content_fingerprint: None,
                    authorship_fingerprint: None,
                    authorship_proof_version: None,
                    active_seconds: Some(1.0),
                    transport: Some("native_plugin".to_string()),
                    tool: Some("apply_patch".to_string()),
                    tool_event_id: Some("t1".to_string()),
                    editor: None,
                };
                let normalized = event.normalize().expect("every adapter's event normalizes");
                let json = serde_json::to_string(&normalized).unwrap();
                let back: BrokerEventV1 = serde_json::from_str(&json).unwrap();
                assert_eq!(normalized, back);
            }
        }
    }
}
