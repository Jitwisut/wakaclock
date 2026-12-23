//! Log reading alone: no hook files, no `ai setup` consent, no observer config. The
//! only trigger is the one the editor extension runs: `sync --automatic --json`.

use super::*;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde_json::json;
use std::time::Instant;

fn command(home: &TempHome, url: &str, args: &[&str]) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(env!("CARGO_BIN_EXE_wakaclock"));
    command
        .args(args)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("TMPDIR", std::env::temp_dir())
        .env("WAKACLOCK_SERVER_URL", url)
        .env("WAKACLOCK_API_KEY", KEY_A)
        .env("WAKACLOCK_ON_DEMAND_WINDOW_MS", "400")
        .current_dir(home.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

/// The extension's trigger, then wait for the collection worker it asked for.
async fn extension_sync(home: &TempHome, url: &str) {
    let output = timeout(
        CLI_TIMEOUT,
        command(home, url, &["sync", "--automatic", "--json"]).output(),
    )
    .await
    .expect("sync did not return")
    .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    settled(home).await;
}

async fn settled(home: &TempHome) {
    let started = Instant::now();
    loop {
        let scopes: Vec<PathBuf> = fs::read_dir(home.path().join(".wakaclock/on-demand"))
            .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
            .unwrap_or_default();
        let done = !scopes.is_empty()
            && scopes.iter().all(|scope| {
                !scope.join("request").exists()
                    && !scope.join("claimed").exists()
                    && !fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .open(scope.join("worker.lock"))
                        .is_ok_and(|lock| lock.try_lock_exclusive().is_err())
            });
        if done {
            return;
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "worker did not finish"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn workspace(home: &TempHome) -> PathBuf {
    let workspace = home.path().join("workspace");
    fs::create_dir_all(workspace.join(".git")).unwrap();
    fs::create_dir_all(workspace.join("src")).unwrap();
    fs::canonicalize(workspace).unwrap()
}

fn source_file(home: &TempHome, name: &str) -> PathBuf {
    let path = workspace(home).join("src").join(name);
    fs::write(&path, "DO_NOT_PERSIST\n").unwrap();
    path
}

fn append(path: &Path, records: &[Value]) {
    use std::io::Write;
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    for record in records {
        writeln!(file, "{record}").unwrap();
    }
}

fn session(name: &str) -> uuid::Uuid {
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, name.as_bytes())
}

fn claude_path(home: &TempHome) -> PathBuf {
    home.path().join(format!(
        ".claude/projects/workspace/{}.jsonl",
        session("claude")
    ))
}

fn claude_record(home: &TempHome, kind: &str, at: DateTime<Utc>, message: Value) -> Value {
    json!({"type":kind,"sessionId":session("claude"),"cwd":workspace(home),
        "timestamp":at,"message":message})
}

/// One tool call: the assistant's `tool_use`, then its result eight seconds later.
fn claude_tool(
    home: &TempHome,
    id: &str,
    name: &str,
    at: DateTime<Utc>,
    result: Value,
) -> [Value; 2] {
    let call = claude_record(
        home,
        "assistant",
        at,
        json!({"id":format!("msg-{id}"),"model":"claude-sonnet-5",
            "content":[{"type":"tool_use","id":id,"name":name,"input":{"command":"DO_NOT_PERSIST"}}]}),
    );
    let mut done = claude_record(
        home,
        "user",
        at + ChronoDuration::seconds(8),
        json!({"content":[{"type":"tool_result","tool_use_id":id,"content":"DO_NOT_PERSIST"}]}),
    );
    done["toolUseResult"] = result;
    [call, done]
}

/// Claude Code `Edit` of one line into two.
fn claude_edit(home: &TempHome, id: &str, file: &str, at: DateTime<Utc>) -> [Value; 2] {
    let path = source_file(home, file);
    claude_tool(
        home,
        id,
        "Edit",
        at,
        json!({"filePath":path,"structuredPatch":[{"oldStart":1,"oldLines":1,"newStart":1,"newLines":2,
            "lines":["-DO_NOT_PERSIST","+DO_NOT_PERSIST","+DO_NOT_PERSIST"]}]}),
    )
}

fn codex_path(home: &TempHome) -> PathBuf {
    home.path().join(format!(
        ".codex/sessions/2026/12/23/rollout-2026-12-23T00-00-00-{}.jsonl",
        session("codex")
    ))
}

fn codex_head(home: &TempHome, at: DateTime<Utc>) -> [Value; 3] {
    [
        json!({"timestamp":at,"type":"session_meta","payload":{"id":session("codex"),"cwd":workspace(home),"model_provider":"openai"}}),
        json!({"timestamp":at,"type":"turn_context","payload":{"turn_id":"turn-1","cwd":workspace(home),"model":"gpt-6"}}),
        json!({"timestamp":at,"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}),
    ]
}

fn codex_item(at: DateTime<Utc>, item: Value) -> Value {
    let end = at + ChronoDuration::seconds(8);
    json!({"timestamp":end,"type":"event_msg","payload":{"type":"item_completed","turn_id":"turn-1",
        "started_at_ms":at.timestamp_millis(),"completed_at_ms":end.timestamp_millis(),"item":item}})
}

/// Codex `FileChange` of one line into two.
fn codex_file_change(home: &TempHome, id: &str, file: &str, at: DateTime<Utc>) -> Value {
    let path = source_file(home, file);
    codex_item(
        at,
        json!({"type":"FileChange","id":id,"status":"completed","changes":{path.to_str().unwrap():
            {"type":"update","unified_diff":"@@ -1 +1,2 @@\n-DO_NOT_PERSIST\n+DO_NOT_PERSIST\n+DO_NOT_PERSIST\n"}}}),
    )
}

fn codex_command(id: &str, at: DateTime<Utc>) -> Value {
    codex_item(
        at,
        json!({"type":"CommandExecution","id":id,"status":"completed","command":"DO_NOT_PERSIST"}),
    )
}

fn gemini_write(home: &TempHome, id: &str, file: &str, at: DateTime<Utc>) -> Value {
    let path = source_file(home, file);
    json!({"type":"tool_result","tool_name":"write_file","id":id,"session_id":session("gemini"),
        "file_path":path,"cwd":workspace(home),"timestamp":at,"model":"gemini-2.5-pro",
        "new_content":"DO_NOT_PERSIST\nDO_NOT_PERSIST\n"})
}

fn gemini_path(home: &TempHome) -> PathBuf {
    home.path()
        .join(".gemini/tmp/workspace/chats/session.jsonl")
}

/// What the server received for one agent.
#[derive(Debug, Default)]
struct Delivered {
    /// Rows from the activity collector: they carry the time, no file.
    activity: usize,
    /// Rows naming a file, as (file name, lines added, lines deleted).
    edits: Vec<(String, i64, i64)>,
    models: std::collections::BTreeSet<String>,
}

async fn delivered(api: &MockApi, agent: &str) -> Delivered {
    let mut delivered = Delivered::default();
    for row in api.received().await {
        let row = row.payload;
        assert!(!row.to_string().contains("DO_NOT_PERSIST"), "{row}");
        if row["ai_agent"] != agent {
            continue;
        }
        if let Some(model) = row["ai_model"].as_str() {
            delivered.models.insert(model.to_string());
        }
        let entity = row["entity"].as_str().unwrap_or_default();
        if entity == agent {
            delivered.activity += 1;
        } else {
            delivered.edits.push((
                Path::new(entity)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
                row["ai_lines_added"].as_i64().unwrap_or(0),
                row["ai_lines_deleted"].as_i64().unwrap_or(0),
            ));
        }
    }
    delivered.edits.sort();
    delivered
}

async fn mock() -> MockApi {
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    // Claude Code activity uses contract 3.
    api.state.lock().await.capture_versions = vec![2, 3];
    api
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logs_alone_deliver_without_hooks_or_consent() {
    let home = TempHome::new("log-only");
    let api = mock().await;
    let at = Utc::now() - ChronoDuration::minutes(10);
    let step = |n: i64| at + ChronoDuration::seconds(n * 20);

    // Claude Code: an Edit, a Write and a Bash call that changes a file.
    let claude = claude_path(&home);
    append(
        &claude,
        &claude_edit(&home, "edit-1", "claude_edit.rs", step(0)),
    );
    let written = source_file(&home, "claude_write.rs");
    append(
        &claude,
        &claude_tool(
            &home,
            "write-1",
            "Write",
            step(1),
            json!({"filePath":written,"content":"DO_NOT_PERSIST\nDO_NOT_PERSIST\nDO_NOT_PERSIST\n","structuredPatch":[]}),
        ),
    );
    source_file(&home, "claude_bash.rs");
    append(
        &claude,
        &claude_tool(
            &home,
            "bash-1",
            "Bash",
            step(2),
            json!({"stdout":"DO_NOT_PERSIST","stderr":""}),
        ),
    );

    // Codex: a FileChange item, an apply_patch call and a command that changes a file.
    let codex = codex_path(&home);
    append(&codex, &codex_head(&home, at));
    append(
        &codex,
        &[codex_file_change(&home, "fc-1", "codex_change.rs", step(0))],
    );
    source_file(&home, "codex_patch.rs");
    let patch = "*** Begin Patch\n*** Add File: src/codex_patch.rs\n+DO_NOT_PERSIST\n*** End Patch";
    append(
        &codex,
        &[
            json!({"timestamp":step(1),"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"patch-1","input":patch}}),
            json!({"timestamp":step(1),"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"patch-1","status":"completed","output":"Success. Updated the following files:\nA src/codex_patch.rs\n"}}),
        ],
    );
    source_file(&home, "codex_shell.rs");
    append(&codex, &[codex_command("cmd-1", step(2))]);

    // Gemini CLI: one write_file result.
    append(
        &gemini_path(&home),
        &[gemini_write(&home, "g-1", "gemini_write.rs", step(0))],
    );

    extension_sync(&home, &api.url).await;
    // A second trigger must not add or repeat anything.
    let first = api.received_ids().await;
    extension_sync(&home, &api.url).await;
    assert_eq!(api.received_ids().await, first);

    for hook_file in [
        ".claude/settings.json",
        ".codex/hooks.json",
        ".gemini/settings.json",
    ] {
        assert!(!home.path().join(hook_file).exists());
    }
    let claude = delivered(&api, "claude-code").await;
    let codex = delivered(&api, "codex").await;
    let gemini = delivered(&api, "gemini-cli").await;
    println!("claude-code {claude:?}\ncodex {codex:?}\ngemini-cli {gemini:?}");
    let edits = |rows: &[(&str, i64, i64)]| {
        rows.iter()
            .map(|(file, added, deleted)| (file.to_string(), *added, *deleted))
            .collect::<Vec<_>>()
    };
    // Claude Code: time for all three calls; lines for Edit and Write only. The file
    // the Bash call changed is never named.
    assert_eq!(claude.activity, 6);
    assert_eq!(
        claude.edits,
        edits(&[("claude_edit.rs", 2, 1), ("claude_write.rs", 3, 0)])
    );
    // Codex: the file the command changed is never named.
    assert_eq!(codex.activity, 5);
    assert_eq!(
        codex.edits,
        edits(&[("codex_change.rs", 2, 1), ("codex_patch.rs", 1, 0)])
    );
    // Gemini CLI: lines, but the activity collector does not read its log: no time.
    assert_eq!(gemini.activity, 0);
    assert_eq!(gemini.edits, edits(&[("gemini_write.rs", 2, 0)]));
    for (delivered, model) in [
        (&claude, "claude-sonnet-5"),
        (&codex, "gpt-6"),
        (&gemini, "gemini-2.5-pro"),
    ] {
        assert!(delivered.models.iter().eq([model]), "{delivered:?}");
    }
}

async fn run_ok(home: &TempHome, url: &str, args: &[&str]) -> String {
    let run = cli(home, url, KEY_A, args).await;
    assert!(run.success, "{}", run.describe());
    run.stdout
}

async fn switch(home: &TempHome, url: &str, choice: &str, agent: &str) {
    run_ok(home, url, &["ai", "sources", choice, agent, "--json"]).await;
}

/// A wall-clock instant clearly apart from the switches around it.
async fn tick() -> DateTime<Utc> {
    tokio::time::sleep(Duration::from_millis(30)).await;
    let now = Utc::now();
    tokio::time::sleep(Duration::from_millis(30)).await;
    now
}

fn codex_operation(id: &str, start: DateTime<Utc>, end: DateTime<Utc>) -> Value {
    json!({"timestamp":end,"type":"event_msg","payload":{"type":"item_completed","turn_id":"turn-1",
        "started_at_ms":start.timestamp_millis(),"completed_at_ms":end.timestamp_millis(),
        "item":{"type":"CommandExecution","id":id,"status":"completed","command":"DO_NOT_PERSIST"}}})
}

/// A `FileChange` with explicit times, so that it falls inside one period.
fn codex_change_between(
    home: &TempHome,
    id: &str,
    file: &str,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Value {
    let mut change = codex_file_change(home, id, file, start);
    change["timestamp"] = json!(end);
    change["payload"]["completed_at_ms"] = json!(end.timestamp_millis());
    change
}

/// Collector rows of one agent as (time, measured seconds), both in milliseconds.
async fn activity(api: &MockApi, agent: &str) -> Vec<(i64, i64)> {
    let mut rows: Vec<(i64, i64)> = api
        .received()
        .await
        .into_iter()
        .map(|row| row.payload)
        .filter(|row| row["ai_agent"] == agent && row["entity"] == agent)
        .map(|row| {
            let ms = |value: &Value| (value.as_f64().unwrap_or(0.0) * 1000.0).round() as i64;
            (ms(&row["time"]), ms(&row["active_seconds"]))
        })
        .collect();
    rows.sort();
    rows
}

fn capture_state(home: &TempHome) -> Value {
    serde_json::from_slice(&fs::read(home.path().join(".wakaclock/capture-state.json")).unwrap())
        .unwrap()
}

/// Rows without what a new local store changes (see the on-demand equivalence test).
async fn comparable(api: &MockApi, agent: &str) -> Vec<Value> {
    let mut rows: Vec<Value> = api
        .received()
        .await
        .into_iter()
        .map(|row| {
            let mut payload = row.payload;
            let object = payload.as_object_mut().unwrap();
            for field in ["machine", "session_id", "user_id", "created_at"] {
                object.remove(field);
            }
            payload
        })
        .filter(|row| row["ai_agent"] == agent)
        .collect();
    rows.sort_by_key(|row| row["heartbeat_id"].as_str().unwrap_or_default().to_string());
    rows
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_a_tool_off_and_on_collects_only_the_time_it_was_on() {
    let home = TempHome::new("log-only-switch");
    let api = mock().await;
    let t0 = tick().await;
    let t1 = tick().await;
    switch(&home, &api.url, "disable", "codex").await;
    let t2 = tick().await;
    let t3 = tick().await;
    switch(&home, &api.url, "enable", "codex").await;
    let t4 = tick().await;
    let t5 = tick().await;
    switch(&home, &api.url, "disable", "codex").await;
    switch(&home, &api.url, "disable", "codex").await;
    let t6 = tick().await;
    let t7 = tick().await;
    switch(&home, &api.url, "enable", "codex").await;
    switch(&home, &api.url, "enable", "codex").await;
    let t8 = tick().await;
    let t9 = tick().await;

    let codex = codex_path(&home);
    append(&codex, &codex_head(&home, t0));
    append(
        &codex,
        &[
            codex_operation("on-1", t0, t1),
            codex_operation("into-off", t1, t2),
            codex_change_between(&home, "fc-off", "off_change.rs", t2, t3),
            codex_operation("inside-off", t2, t3),
            codex_operation("out-of-off", t3, t4),
            codex_operation("across-off", t1, t4),
            codex_operation("on-2", t4, t5),
            codex_operation("inside-off-2", t6, t7),
            codex_operation("on-3", t8, t9),
        ],
    );
    append(
        &codex,
        &[codex_change_between(&home, "fc-on", "on_change.rs", t8, t9)],
    );
    let claude = claude_path(&home);
    append(
        &claude,
        &claude_edit(&home, "while-codex-off", "claude.rs", t2),
    );

    extension_sync(&home, &api.url).await;

    // The collector takes no time rows from a `FileChange`; its lines are below.
    let at = |t: DateTime<Utc>| t.timestamp_millis();
    let length = |a: DateTime<Utc>, b: DateTime<Utc>| at(b) - at(a);
    let mut expected = vec![
        (at(t0), 0), // task start
        (at(t0), 0),
        (at(t1), length(t0, t1)),
        (at(t1), 0), // into-off: only its start
        (at(t4), 0), // out-of-off: only its end, not measured
        (at(t1), 0),
        (at(t4), 0), // across-off: both markers, not measured
        (at(t4), 0),
        (at(t5), length(t4, t5)),
        (at(t8), 0),
        (at(t9), length(t8, t9)),
    ];
    expected.sort();
    assert_eq!(activity(&api, "codex").await, expected);
    let codex = delivered(&api, "codex").await;
    assert_eq!(codex.edits, [("on_change.rs".to_string(), 2, 1)]);
    let claude = delivered(&api, "claude-code").await;
    assert_eq!(claude.activity, 2);
    assert_eq!(claude.edits, [("claude.rs".to_string(), 2, 1)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn switched_off_tools_are_not_read_and_are_not_a_fault() {
    let home = TempHome::new("log-only-off");
    let api = mock().await;
    let at = Utc::now() - ChronoDuration::minutes(5);
    let codex = codex_path(&home);
    append(&codex, &codex_head(&home, at));
    append(&codex, &[codex_command("cmd", at)]);
    append(&claude_path(&home), &claude_edit(&home, "edit", "a.rs", at));
    let once = ["capture", "run", "--once"];
    let delivery = ["delivery", "run", "--once"];
    run_ok(&home, &api.url, &once).await;
    run_ok(&home, &api.url, &delivery).await;
    let all_on = comparable(&api, "claude-code").await;
    assert_eq!(all_on.len(), 2);
    assert_eq!(activity(&api, "codex").await.len(), 3);

    // The same logs, read afresh with Codex off.
    fs::remove_dir_all(home.path().join(".wakaclock")).unwrap();
    api.state.lock().await.received.clear();
    switch(&home, &api.url, "disable", "codex").await;
    run_ok(&home, &api.url, &once).await;
    let transcript = codex.to_str().unwrap();
    for extra in [
        ["--transcript", transcript],
        [
            "--date",
            &at.with_timezone(&chrono::FixedOffset::east_opt(7 * 3600).unwrap())
                .format("%Y-%m-%d")
                .to_string(),
        ],
    ] {
        run_ok(&home, &api.url, &[&once[..], &extra[..]].concat()).await;
    }
    let dry = run_ok(
        &home,
        &api.url,
        &[
            "capture",
            "run",
            "--once",
            "--dry-run",
            "--transcript",
            transcript,
        ],
    )
    .await;
    let dry: Value = serde_json::from_str(dry.trim()).unwrap();
    assert_eq!(dry["candidates"], json!([]));
    run_ok(&home, &api.url, &delivery).await;
    assert_eq!(comparable(&api, "claude-code").await, all_on);
    assert!(activity(&api, "codex").await.is_empty());

    // Nothing left to read only because both are off.
    switch(&home, &api.url, "disable", "claude-code").await;
    run_ok(&home, &api.url, &once).await;
    let state = capture_state(&home);
    assert_eq!(state["scanned_sources"], 0);
    assert_eq!(state["status"], "fresh", "{state}");
    assert_eq!(state["incomplete"], false, "{state}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_old_log_failure_of_a_switched_off_tool_stops_showing() {
    let home = TempHome::new("log-only-old-failure");
    let api = mock().await;
    let at = Utc::now() - ChronoDuration::minutes(5);
    let codex = codex_path(&home);
    append(&codex, &codex_head(&home, at));
    append(
        &codex,
        &[codex_item(at, json!({"type":"NotAKnownItem","id":"x"}))],
    );
    let failing = |state: &Value| {
        state["pipeline"]
            .as_array()
            .unwrap()
            .iter()
            .any(|stage| stage["adapter_id"] == "codex" && stage["status"] == "capture_failure")
    };
    run_ok(&home, &api.url, &["capture", "run", "--once"]).await;
    let state = capture_state(&home);
    assert_eq!(state["status"], "parser_failure");
    assert!(failing(&state), "{state}");
    switch(&home, &api.url, "disable", "codex").await;
    run_ok(&home, &api.url, &["capture", "run", "--once"]).await;
    let state = capture_state(&home);
    assert_eq!(state["status"], "fresh", "{state}");
    assert!(!failing(&state), "{state}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unreadable_switches_stop_log_reading_without_losing_anything() {
    let home = TempHome::new("log-only-broken-switches");
    let api = mock().await;
    let at = Utc::now() - ChronoDuration::minutes(5);
    let codex = codex_path(&home);
    append(&codex, &codex_head(&home, at));
    append(&codex, &[codex_command("cmd", at)]);
    append(&claude_path(&home), &claude_edit(&home, "edit", "a.rs", at));
    let store = home.path().join(".wakaclock/ai-attribution.sqlite3");

    // A dry run reads the switches without creating their store.
    run_ok(&home, &api.url, &["capture", "run", "--once", "--dry-run"]).await;
    assert!(!store.exists());

    fs::create_dir_all(store.parent().unwrap()).unwrap();
    fs::write(
        &store,
        "not a database, and long enough to be one".repeat(100),
    )
    .unwrap();
    run_ok(&home, &api.url, &["capture", "run", "--once"]).await;
    run_ok(&home, &api.url, &["delivery", "run", "--once"]).await;
    assert!(api.received_ids().await.is_empty());
    let state = capture_state(&home);
    assert_eq!(state["status"], "parser_failure", "{state}");
    assert_eq!(state["incomplete"], true);
    assert_eq!(
        state["parser_failure_codes"],
        json!(["ai_source_settings_unavailable"])
    );
    assert_eq!(state["last_round_at"], Value::Null);

    fs::remove_file(&store).unwrap();
    run_ok(&home, &api.url, &["capture", "run", "--once"]).await;
    run_ok(&home, &api.url, &["delivery", "run", "--once"]).await;
    assert_eq!(activity(&api, "codex").await.len(), 3);
    assert_eq!(activity(&api, "claude-code").await.len(), 2);
}

/// One Codex file that keeps growing across the switches, with saved read positions.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_growing_log_keeps_what_was_done_while_on() {
    let home = TempHome::new("log-only-growing");
    let api = mock().await;
    let codex = codex_path(&home);
    // One command and one edit per period.
    let work = |id: &str, start: DateTime<Utc>, end: DateTime<Utc>| {
        [
            codex_operation(&format!("cmd-{id}"), start, end),
            codex_change_between(&home, &format!("fc-{id}"), &format!("{id}.rs"), start, end),
        ]
    };
    let once = ["capture", "run", "--once"];
    let delivery = ["delivery", "run", "--once"];
    let ends = |rows: Vec<(i64, i64)>| {
        rows.into_iter()
            .filter(|(_, measured)| *measured > 0)
            .map(|(time, _)| time)
            .collect::<Vec<_>>()
    };

    let (a0, a1) = (tick().await, tick().await);
    append(&codex, &codex_head(&home, a0));
    append(&codex, &work("a", a0, a1));
    run_ok(&home, &api.url, &once).await;
    let (b0, b1) = (tick().await, tick().await);
    append(&codex, &work("unread", b0, b1));
    switch(&home, &api.url, "disable", "codex").await;
    // What was stored before the switch is still delivered.
    run_ok(&home, &api.url, &delivery).await;
    assert_eq!(ends(activity(&api, "codex").await), [a1.timestamp_millis()]);
    let (c0, c1) = (tick().await, tick().await);
    append(&codex, &work("off", c0, c1));
    run_ok(&home, &api.url, &once).await;
    switch(&home, &api.url, "enable", "codex").await;
    let (d0, d1) = (tick().await, tick().await);
    append(&codex, &work("after", d0, d1));
    run_ok(&home, &api.url, &once).await;
    extension_sync(&home, &api.url).await;

    assert_eq!(
        ends(activity(&api, "codex").await),
        [a1, b1, d1].map(|t| t.timestamp_millis())
    );
    // Turning a tool back on starts its line counts at the end of the log, so
    // edits not yet read when it was turned off stay uncounted.
    let edits = delivered(&api, "codex").await.edits;
    assert_eq!(edits, [("after.rs".to_string(), 2, 1)]);
}
