//! The on-demand worker must collect exactly what the background services collect,
//! lose nothing when it is interrupted, and leave no process behind.

use super::*;
use std::time::Instant;

const WINDOW_MS: u64 = 400;

fn command(home: &TempHome, url: &str, key: &str, args: &[&str]) -> tokio::process::Command {
    let path = Path::new(env!("CARGO_BIN_EXE_wakaclock"));
    program(path, home, url, key, args)
}

fn program(
    path: &Path,
    home: &TempHome,
    url: &str,
    key: &str,
    args: &[&str],
) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(path);
    command
        .args(args)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", home.path())
        .env("USERPROFILE", home.path())
        .env("TMPDIR", std::env::temp_dir())
        .env("WAKACLOCK_SERVER_URL", url)
        .env("WAKACLOCK_API_KEY", key)
        .env("WAKACLOCK_RECOVERY_PROBE", "1")
        .env("WAKACLOCK_ON_DEMAND_WINDOW_MS", WINDOW_MS.to_string())
        .current_dir(home.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

/// What a tool hook runs after each tool: it must return without waiting for the pass.
async fn trigger(home: &TempHome, url: &str, key: &str) {
    let args = ["sync", "--agent", "codex", "--automatic", "--json"];
    let status = timeout(CLI_TIMEOUT, command(home, url, key, &args).status())
        .await
        .expect("trigger did not return")
        .unwrap();
    assert!(status.success());
}

fn scopes(home: &TempHome) -> Vec<PathBuf> {
    fs::read_dir(home.path().join(".wakaclock/on-demand"))
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default()
}

fn worker_running(scope: &Path) -> bool {
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(scope.join("worker.lock"))
        .is_ok_and(|lock| lock.try_lock_exclusive().is_err())
}

async fn until(what: &str, seconds: u64, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(
            started.elapsed() < Duration::from_secs(seconds),
            "timed out: {what}"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Every request was served and every worker has exited.
async fn settled(home: &TempHome) {
    until("worker did not finish", 60, || {
        let scopes = scopes(home);
        !scopes.is_empty()
            && scopes.iter().all(|scope| {
                !scope.join("request").exists()
                    && !scope.join("claimed").exists()
                    && !worker_running(scope)
            })
    })
    .await;
}

fn worker_pid(home: &TempHome) -> String {
    fs::read_to_string(scopes(home)[0].join("worker.lock"))
        .unwrap()
        .trim()
        .to_string()
}

fn codex_operation(id: &str, start: chrono::DateTime<chrono::Utc>, seconds: i64) -> String {
    let end = start + chrono::Duration::seconds(seconds);
    serde_json::json!({"timestamp":end,"type":"event_msg","payload":{"type":"item_completed",
        "started_at_ms":start.timestamp_millis(),"completed_at_ms":end.timestamp_millis(),
        "item":{"type":"CommandExecution","id":id,"status":"completed","command":"DO_NOT_PERSIST"}}})
    .to_string()
        + "\n"
}

fn codex_transcript(home: &TempHome, name: &str, at: chrono::DateTime<chrono::Utc>) -> PathBuf {
    let directory = home.path().join(".codex/sessions/2026/12/22");
    fs::create_dir_all(&directory).unwrap();
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, name.as_bytes());
    let path = directory.join(format!("rollout-2026-12-22T00-00-00-{id}.jsonl"));
    let head = [
        serde_json::json!({"timestamp":at,"type":"session_meta","payload":{"id":id,"cwd":home.path().join("workspace")}}),
        serde_json::json!({"timestamp":at,"type":"event_msg","payload":{"type":"task_started","turn_id":format!("turn-{name}")}}),
    ];
    fs::write(
        &path,
        head.iter()
            .map(|line| format!("{line}\n"))
            .collect::<String>(),
    )
    .unwrap();
    path
}

/// A Claude Code session of `calls` tool calls of eight seconds each.
fn claude_transcript(home: &TempHome, at: chrono::DateTime<chrono::Utc>, calls: i64) {
    let directory = home.path().join(".claude/projects/workspace");
    fs::create_dir_all(&directory).unwrap();
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, b"claude");
    let record = |kind: &str, seconds: i64, block: Value| {
        serde_json::json!({"type":kind,"sessionId":id,"cwd":home.path().join("workspace"),
            "timestamp":at + chrono::Duration::seconds(seconds),"message":{"content":[block]}})
        .to_string()
            + "\n"
    };
    let lines: String = (0..calls)
        .flat_map(|call| {
            let id = format!("call-{call}");
            [
                record("assistant", call * 20, serde_json::json!({"type":"tool_use","id":id,"name":"Bash","input":{"command":"DO_NOT_PERSIST"}})),
                record("user", call * 20 + 8, serde_json::json!({"type":"tool_result","tool_use_id":id,"content":"DO_NOT_PERSIST"})),
            ]
        })
        .collect();
    fs::write(directory.join(format!("{id}.jsonl")), lines).unwrap();
}

fn append(path: &Path, text: &str) {
    use std::io::Write;
    fs::OpenOptions::new()
        .append(true)
        .open(path)
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
}

/// Heartbeats as the server received them, without the identity of the disposable
/// local store (a new store gets a new device id, which also scopes the session id)
/// and without the moment the row was built. Every other field must match.
async fn received(api: &MockApi) -> Vec<Value> {
    let mut rows: Vec<Value> = api
        .received()
        .await
        .into_iter()
        .map(|row| {
            let mut payload = row.payload;
            let object = payload.as_object_mut().unwrap();
            object.remove("machine");
            object.remove("session_id");
            object.remove("user_id");
            object.remove("created_at");
            payload
        })
        .collect();
    rows.sort_by_key(|row| row["heartbeat_id"].as_str().unwrap_or_default().to_string());
    rows
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn on_demand_sends_exactly_what_the_services_send() {
    let home = TempHome::new("on-demand-equivalence");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    // Claude Code activity uses contract 3.
    api.state.lock().await.capture_versions = vec![2, 3];
    let start = chrono::Utc::now() - chrono::Duration::minutes(30);
    let mut transcripts = Vec::new();
    // More files and records than one bounded round reads.
    for index in 0..3 {
        let path = codex_transcript(&home, &format!("session-{index}"), start);
        for step in 0..60 {
            append(
                &path,
                &codex_operation(
                    &format!("op-{index}-{step}"),
                    start + chrono::Duration::seconds(step * 20 + index),
                    5 + step % 7,
                ),
            );
        }
        transcripts.push(path);
    }
    claude_transcript(&home, start, 40);
    for service in ["capture", "capture", "capture", "delivery"] {
        let run = cli(&home, &api.url, KEY_A, &[service, "run", "--once"]).await;
        assert!(run.success, "{}", run.describe());
    }
    assert!(queue_rows(&home).is_empty());
    let services = received(&api).await;
    let from = |agent: &str| {
        let rows = services.iter().filter(|row| row["ai_agent"] == agent);
        rows.count()
    };
    assert_eq!(from("codex"), 3 * (1 + 2 * 60), "{}", services[0]);
    assert_eq!(from("claude-code"), 2 * 40);
    assert_eq!(
        services.len(),
        from("codex") + from("claude-code"),
        "fixture produced {}",
        services.len()
    );

    fs::remove_dir_all(home.path().join(".wakaclock")).unwrap();
    api.state.lock().await.received.clear();
    let trigger_started = Instant::now();
    trigger(&home, &api.url, KEY_A).await;
    println!("trigger returned after {:?}", trigger_started.elapsed());
    settled(&home).await;
    assert!(queue_rows(&home).is_empty());
    let on_demand = received(&api).await;
    for (expected, actual) in services.iter().zip(&on_demand) {
        for (field, value) in expected.as_object().unwrap() {
            assert_eq!(
                &actual[field], value,
                "{field} of {}",
                expected["heartbeat_id"]
            );
        }
    }
    assert_eq!(on_demand.len(), services.len());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn many_triggers_share_one_worker_and_late_activity_is_still_collected() {
    let home = TempHome::new("on-demand-burst");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    let path = codex_transcript(&home, "burst", start);
    append(&path, &codex_operation("first", start, 5));
    let mut children = (0..20)
        .map(|_| {
            command(&home, &api.url, KEY_A, &["sync", "--automatic", "--json"])
                .spawn()
                .unwrap()
        })
        .collect::<Vec<_>>();
    for child in &mut children {
        assert!(child.wait().await.unwrap().success());
    }
    until("first pass", 30, || {
        !queue_rows(&home).is_empty() || !scopes(&home)[0].join("request").exists()
    })
    .await;
    // Nothing announces this one. The worker looks once more after an active pass.
    append(
        &path,
        &codex_operation("unannounced", start + chrono::Duration::seconds(30), 5),
    );
    settled(&home).await;
    let ids = api.received_ids().await;
    let unique: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len(), "an event was sent twice");
    // One task marker, then a start and an end for each of the two operations.
    assert_eq!(ids.len(), 5, "{ids:?}");
    let rounds: usize = fs::read_dir(home.path().join(".wakaclock/delivery-history"))
        .unwrap()
        .flatten()
        .map(|file| fs::read_to_string(file.path()).unwrap().lines().count())
        .sum();
    assert!(rounds <= 8, "20 triggers ran {rounds} delivery rounds");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_killed_worker_leaves_its_request_for_the_next_trigger() {
    let home = TempHome::new("on-demand-killed");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    append(
        &codex_transcript(&home, "killed", start),
        &codex_operation("operation", start, 5),
    );
    // The collector lock is busy, so the pass stays claimed until the kill.
    fs::create_dir_all(home.path().join(".wakaclock")).unwrap();
    let busy = fs::File::create(home.path().join(".wakaclock/capture.lock")).unwrap();
    busy.lock_exclusive().unwrap();
    trigger(&home, &api.url, KEY_A).await;
    until("claim", 30, || scopes(&home)[0].join("claimed").exists()).await;
    let killed = std::process::Command::new("kill")
        .args(["-9", &worker_pid(&home)])
        .status()
        .unwrap();
    assert!(killed.success());
    until("exit", 10, || !worker_running(&scopes(&home)[0])).await;
    assert!(scopes(&home)[0].join("claimed").exists());
    assert!(api.received_ids().await.is_empty());
    drop(busy);
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    assert_eq!(api.received_ids().await.len(), 3);
}

/// Start a worker from an installed copy, replace that file during its first pass and
/// let it finish. Returns the ids the server received.
#[cfg(unix)]
async fn replace_program_during_a_pass(home: &TempHome, new: &[u8], mode: u32) -> Vec<String> {
    use std::os::unix::fs::PermissionsExt;
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    let path = codex_transcript(home, "replaced", start);
    append(&path, &codex_operation("before", start, 5));
    let installed = home.path().join("wakaclock");
    fs::copy(env!("CARGO_BIN_EXE_wakaclock"), &installed).unwrap();
    // The collector lock is busy, so the pass lasts until the replacement is in place.
    fs::create_dir_all(home.path().join(".wakaclock")).unwrap();
    let busy = fs::File::create(home.path().join(".wakaclock/capture.lock")).unwrap();
    busy.lock_exclusive().unwrap();
    let args = ["sync", "--agent", "codex", "--automatic", "--json"];
    let status = program(&installed, home, &api.url, KEY_A, &args).status();
    assert!(timeout(CLI_TIMEOUT, status)
        .await
        .unwrap()
        .unwrap()
        .success());
    until("claim", 30, || scopes(home)[0].join("claimed").exists()).await;
    let temporary = home.path().join("wakaclock.new");
    fs::write(&temporary, new).unwrap();
    fs::set_permissions(&temporary, fs::Permissions::from_mode(mode)).unwrap();
    fs::rename(&temporary, &installed).unwrap();
    drop(busy);
    until("first pass", 30, || {
        !scopes(home)[0].join("claimed").exists()
    })
    .await;
    // Nothing announces this one: the work left over must still collect it.
    append(
        &path,
        &codex_operation("after", start + chrono::Duration::seconds(30), 5),
    );
    settled(home).await;
    api.received_ids().await
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replaced_program_takes_over_the_remaining_work() {
    let home = TempHome::new("on-demand-replaced");
    let started = home.path().join("started");
    let new = format!(
        "#!/bin/sh\necho \"$@\" >> '{}'\nexec '{}' \"$@\"\n",
        started.display(),
        env!("CARGO_BIN_EXE_wakaclock")
    );
    let ids = replace_program_during_a_pass(&home, new.as_bytes(), 0o755).await;
    let unique: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!((ids.len(), unique.len()), (5, 5), "{ids:?}");
    assert_eq!(fs::read_to_string(started).unwrap(), "on-demand run\n");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replacement_that_cannot_start_loses_nothing() {
    let home = TempHome::new("on-demand-broken-replacement");
    let ids = replace_program_during_a_pass(&home, b"not a program", 0o644).await;
    let unique: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!((ids.len(), unique.len()), (5, 5), "{ids:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_busy_collector_lock_is_waited_for_not_mistaken_for_done() {
    let home = TempHome::new("on-demand-busy");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    append(
        &codex_transcript(&home, "busy", start),
        &codex_operation("operation", start, 5),
    );
    fs::create_dir_all(home.path().join(".wakaclock")).unwrap();
    let busy = fs::File::create(home.path().join(".wakaclock/capture.lock")).unwrap();
    busy.lock_exclusive().unwrap();
    trigger(&home, &api.url, KEY_A).await;
    until("claim", 30, || scopes(&home)[0].join("claimed").exists()).await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(scopes(&home)[0].join("claimed").exists());
    drop(busy);
    settled(&home).await;
    assert_eq!(api.received_ids().await.len(), 3);
}

/// Rolling back to the services needs no other change: a worker started next to a
/// running service leaves the collection to it and still exits.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_running_service_serves_the_request() {
    let home = TempHome::new("on-demand-service");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let mut service = command(&home, &api.url, KEY_A, &["capture", "run"])
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let state = home.path().join(".wakaclock/capture-state.json");
    until("service round", 30, || {
        fs::read_to_string(&state).is_ok_and(|state| state.contains("parsed_records"))
    })
    .await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    append(
        &codex_transcript(&home, "service", start),
        &codex_operation("operation", start, 5),
    );
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    assert_eq!(api.received_ids().await.len(), 3);
    let state: Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    assert_eq!(state["run_mode"], "service", "the service did the scan");
    service.kill().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_offline_worker_exits_and_the_next_trigger_delivers() {
    let home = TempHome::new("on-demand-offline");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    api.set_online(false).await;
    assert_queued(
        &heartbeat(&home, &api.url, KEY_A, "offline", now() - 5.0).await,
        1,
    );
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let waiting = queue_rows(&home);
    assert_eq!(waiting.len(), 1, "an offline pass must keep the row");
    api.set_online(true).await;
    // Backoff belongs to the queue. Make the row due instead of waiting for it.
    Connection::open(home.queue_db())
        .unwrap()
        .execute("UPDATE heartbeat_queue SET next_retry_at = 0", [])
        .unwrap();
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    assert_eq!(api.received_ids().await, sorted(&["offline"]));
    assert!(queue_rows(&home).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_accounts_never_serve_each_others_request() {
    let home = TempHome::new("on-demand-scopes");
    let api = MockApi::start(&[(KEY_A, "account-1"), (KEY_C, "account-2")]).await;
    api.set_online(false).await;
    heartbeat(&home, &api.url, KEY_A, "belongs-to-a", now() - 5.0).await;
    heartbeat(&home, &api.url, KEY_C, "belongs-to-c", now() - 4.0).await;
    Connection::open(home.queue_db())
        .unwrap()
        .execute("UPDATE heartbeat_queue SET next_retry_at = 0", [])
        .unwrap();
    api.set_online(true).await;
    tokio::join!(
        trigger(&home, &api.url, KEY_A),
        trigger(&home, &api.url, KEY_C)
    );
    settled(&home).await;
    assert_eq!(scopes(&home).len(), 2);
    let mut owners: Vec<_> = api
        .received()
        .await
        .into_iter()
        .map(|row| (row.heartbeat_id, row.bearer))
        .collect();
    owners.sort();
    assert_eq!(
        owners,
        [
            ("belongs-to-a".to_string(), KEY_A.to_string()),
            ("belongs-to-c".to_string(), KEY_C.to_string())
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paused_capture_reads_nothing_while_delivery_continues() {
    let home = TempHome::new("on-demand-paused");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    api.set_online(false).await;
    heartbeat(&home, &api.url, KEY_A, "before-pause", now() - 5.0).await;
    Connection::open(home.queue_db())
        .unwrap()
        .execute("UPDATE heartbeat_queue SET next_retry_at = 0", [])
        .unwrap();
    api.set_online(true).await;
    let at = chrono::Utc::now().timestamp();
    fs::write(
        home.path().join(".wakaclock/runtime-desired.json"),
        serde_json::json!({"schema_version":1,"generation":1,"desired":{"capture":false},
            "intervals":[{"component":"capture","started_at":at,"ended_at":null}],"updated_at":at})
        .to_string(),
    )
    .unwrap();
    let start = chrono::Utc::now() + chrono::Duration::seconds(1);
    append(
        &codex_transcript(&home, "paused", start),
        &codex_operation("while-paused", start, 5),
    );
    let run = command(&home, &api.url, KEY_A, &["on-demand", "run"])
        .status()
        .await
        .unwrap();
    // No request was made, so there is no scope directory and nothing to do.
    assert!(run.success());
    let scope = wakaclock_scope(&api.url, KEY_A);
    let directory = home.path().join(".wakaclock/on-demand").join(scope);
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join("request"), "").unwrap();
    let run = command(&home, &api.url, KEY_A, &["on-demand", "run"])
        .status()
        .await
        .unwrap();
    assert!(run.success());
    assert_eq!(api.received_ids().await, sorted(&["before-pause"]));
}

fn wakaclock_scope(url: &str, key: &str) -> String {
    use sha2::{Digest, Sha256};
    let owner = format!("key:{:x}", Sha256::digest(key.as_bytes()));
    format!("{:x}", Sha256::digest(format!("{url}\0{owner}").as_bytes()))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_idle_collector_is_up_to_date_until_a_request_goes_unserved() {
    let home = TempHome::new("on-demand-idle-status");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    codex_transcript(&home, "idle", start);
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let path = home.path().join(".wakaclock/capture-state.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(state["status"], "fresh", "{state}");
    assert_eq!(state["run_mode"], "on_demand");
    let hour_ago = chrono::Utc::now() - chrono::Duration::hours(1);
    state["checked_at"] = serde_json::json!(hour_ago);
    state["last_scan_success_at"] = serde_json::json!(hour_ago);
    fs::write(&path, state.to_string()).unwrap();
    let status = |home: &TempHome| {
        let url = api.url.clone();
        let home = TempHome(home.path().to_path_buf());
        async move {
            let run = cli(&home, &url, KEY_A, &["capture", "status"]).await;
            std::mem::forget(home);
            run.json()
        }
    };
    let idle = status(&home).await;
    assert_eq!(idle["status"], "idle", "{idle}");
    assert_eq!(idle["stale"], false);

    let request = scopes(&home)[0].join("request");
    fs::write(&request, "").unwrap();
    assert_eq!(status(&home).await["status"], "idle", "just requested");
    fs::File::options()
        .write(true)
        .open(&request)
        .unwrap()
        .set_modified(std::time::SystemTime::now() - Duration::from_secs(1200))
        .unwrap();
    let lock = fs::File::open(scopes(&home)[0].join("worker.lock")).unwrap();
    lock.lock_exclusive().unwrap();
    let waking = status(&home).await;
    assert_eq!(waking["status"], "idle", "a live worker owns it: {waking}");
    drop(lock);
    let stopped = status(&home).await;
    assert_eq!(stopped["status"], "stale", "{stopped}");
    assert_eq!(stopped["incomplete"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_conflicting_transcript_blocks_neither_other_files_nor_the_worker_exit() {
    let home = TempHome::new("on-demand-conflict");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let start = chrono::Utc::now() - chrono::Duration::minutes(10);
    codex_transcript(&home, "conflict", start);
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let before = received(&api).await.len();

    // The same turn again with another time, as a replaced file.
    let moved = codex_transcript(&home, "conflict", start + chrono::Duration::minutes(1));
    let copy = moved.with_extension("copy");
    fs::copy(&moved, &copy).unwrap();
    fs::rename(&copy, &moved).unwrap();
    let healthy = codex_transcript(&home, "healthy", start);
    append(&healthy, &codex_operation("healthy", start, 20));
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;

    let state = fs::read(home.path().join(".wakaclock/capture-state.json")).unwrap();
    let state: Value = serde_json::from_slice(&state).unwrap();
    assert_eq!(
        state["parser_failure_codes"],
        serde_json::json!(["activity_revision_conflict"]),
        "{state}"
    );
    assert!(received(&api).await.len() > before, "healthy file not sent");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sessions_older_than_the_capture_window_are_reported_not_skipped_silently() {
    let home = TempHome::new("on-demand-gap");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let now = chrono::Utc::now();
    let known = codex_transcript(&home, "known", now - chrono::Duration::minutes(5));
    let first = cli(&home, &api.url, KEY_A, &["capture", "run", "--once"]).await;
    assert!(first.json()["gap"].is_null(), "{}", first.describe());
    let path = home.path().join(".wakaclock/capture-state.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    state["last_round_at"] = serde_json::json!(now - chrono::Duration::days(5));
    fs::write(&path, state.to_string()).unwrap();
    let missed = codex_transcript(&home, "missed", now - chrono::Duration::days(2));
    let two_days_ago = std::time::SystemTime::now() - Duration::from_secs(2 * 86400);
    for path in [&missed, &known] {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(two_days_ago)
            .unwrap();
    }
    let run = cli(&home, &api.url, KEY_A, &["capture", "run", "--once"]).await;
    assert!(run.success, "{}", run.describe());
    // Reported once, for the unseen session only, and still visible after more rounds.
    cli(&home, &api.url, KEY_A, &["capture", "run", "--once"]).await;
    let today = cli(&home, &api.url, KEY_A, &["today", "--json"]).await;
    assert_eq!(today.json()["capture"]["gap"]["sources"], 1);
}

/// The repair the gap warning suggests must not look like a live round: it neither
/// hides a gap that was not reported yet nor turns the machine into a stopped service.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovering_a_missed_day_sends_it_and_keeps_the_collection_state() {
    let home = TempHome::new("on-demand-repair");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let now = chrono::Utc::now();
    codex_transcript(&home, "known", now - chrono::Duration::minutes(5));
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let path = home.path().join(".wakaclock/capture-state.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let last_round = serde_json::json!(now - chrono::Duration::days(5));
    state["last_round_at"] = last_round.clone();
    fs::write(&path, state.to_string()).unwrap();
    let two_days_ago = now - chrono::Duration::days(2);
    let missed = codex_transcript(&home, "missed", two_days_ago);
    append(&missed, &codex_operation("missed", two_days_ago, 5));
    fs::File::options()
        .write(true)
        .open(&missed)
        .unwrap()
        .set_modified(two_days_ago.into())
        .unwrap();
    api.state.lock().await.received.clear();

    let day = two_days_ago
        .with_timezone(&chrono::FixedOffset::east_opt(7 * 3600).unwrap())
        .format("%Y-%m-%d")
        .to_string();
    let repair = ["capture", "run", "--date", &day];
    let run = command(&home, &api.url, KEY_A, &repair).status().await;
    assert!(run.unwrap().success());
    let state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(state["run_mode"], "on_demand");
    assert_eq!(state["last_round_at"], last_round);
    assert!(state["pipeline"][0]["version"]
        .as_str()
        .unwrap()
        .ends_with(".on-demand"));
    settled(&home).await;
    assert_eq!(api.received_ids().await.len(), 3, "the repaired rows");
    let status = cli(&home, &api.url, KEY_A, &["capture", "status"]).await;
    assert_eq!(status.json()["gap"]["sources"], 1, "{}", status.describe());
}

/// What the dashboard receives after a break: a new device snapshot that still carries
/// the last pass. `isOnDemandCollector` devices are judged with exactly this in mind.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_activity_uploads_a_snapshot_with_an_older_capture_state() {
    let home = TempHome::new("on-demand-snapshot");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    codex_transcript(&home, "snapshot", chrono::Utc::now());
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let path = home.path().join(".wakaclock/capture-state.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let hour_ago = chrono::Utc::now() - chrono::Duration::hours(1);
    state["checked_at"] = serde_json::json!(hour_ago);
    state["last_scan_success_at"] = serde_json::json!(hour_ago);
    fs::write(&path, state.to_string()).unwrap();
    api.state.lock().await.status_snapshots.clear();

    // An idle editor window: totals on focus, journal keepalive every four minutes.
    let today = cli(&home, &api.url, KEY_A, &["today", "--json"]).await;
    assert_eq!(today.json()["capture"]["status"], "idle");
    let scope = cli(&home, &api.url, KEY_A, &["journal-scope"]).await.json();
    let journal = serde_json::json!({"schema_version":1,"scope_id":scope["scope_id"],
        "collector_id":uuid::Uuid::new_v4(),"health":{"last_observed_at":chrono::Utc::now(),
        "status":"ready","pending":0,"dead_letter":0}});
    cli_with_input(
        &home,
        &api.url,
        KEY_A,
        &["journal-health"],
        Some(&journal.to_string()),
    )
    .await;
    assert_eq!(api.state.lock().await.status_snapshots.len(), 0);

    heartbeat(&home, &api.url, KEY_A, "after-break", now() - 1.0).await;
    let snapshots = api.state.lock().await.status_snapshots.clone();
    assert!(!snapshots.is_empty());
    assert_eq!(
        snapshots[0]["capture"]["captured_at"],
        serde_json::json!(hour_ago)
    );
    // The pass that activity starts replaces it.
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let snapshots = api.state.lock().await.status_snapshots.clone();
    let last = snapshots.last().unwrap()["capture"]["captured_at"].clone();
    assert_ne!(last, serde_json::json!(hour_ago));
}

/// Antigravity has no hook that reads its transcript. Its activity hook asks the
/// worker to, and the result must equal a direct sync.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_antigravity_hook_collects_its_transcript() {
    let home = TempHome::new("on-demand-antigravity");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let workspace = home.path().join("workspace");
    fs::create_dir_all(&workspace).unwrap();
    let session = "6f1f5c3e-0000-4000-8000-000000000001";
    let logs = home
        .path()
        .join(".gemini/antigravity-ide/brain")
        .join(session)
        .join(".system_generated/logs");
    fs::create_dir_all(&logs).unwrap();
    let edits = |from: i64, at: chrono::DateTime<chrono::Utc>| -> String {
        [
            serde_json::json!({"type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE","step_index":from,
                "created_at":at,"model":"gemini-4-neon-xhigh","input_tokens":12,"output_tokens":4,
                "tool_calls":[{"name":"edit_file","args":{"Path":workspace.join(format!("{from}.rs")),
                    "Target":"a","Replacement":"b"}}]}),
            serde_json::json!({"type":"GENERIC","source":"MODEL","status":"DONE","step_index":from + 1,
                "created_at":at + chrono::Duration::seconds(1)}),
        ]
        .iter()
        .map(|line| format!("{line}\n"))
        .collect()
    };
    // The first sync of a source only records where it starts.
    let transcript = logs.join("transcript.jsonl");
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    fs::write(&transcript, edits(1, start)).unwrap();
    let sync = ["sync", "--agent", "antigravity", "--automatic", "--json"];
    cli(&home, &api.url, KEY_A, &sync).await;
    append(&transcript, &edits(3, start + chrono::Duration::minutes(1)));
    api.state.lock().await.received.clear();

    let hook = serde_json::json!({"hook_event_name":"Stop","conversationId":session,
        "workspacePaths":[workspace],"executionNum":0,"fullyIdle":true,"failed":false});
    let args = [
        "ai",
        "activity-hook",
        "--adapter",
        "antigravity",
        "--surface",
        "ide",
    ];
    let mut child = command(&home, &api.url, KEY_A, &args)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(hook.to_string().as_bytes()).await.unwrap();
    drop(stdin);
    assert!(child.wait().await.unwrap().success());
    settled(&home).await;
    assert!(!scopes(&home)[0].join("antigravity").exists());
    let entity = workspace.join("3.rs");
    let edited = received(&api).await;
    assert!(
        edited
            .iter()
            .any(|row| row["entity"].as_str() == entity.to_str()),
        "{edited:?}"
    );
}

/// Copilot, Cursor and Windsurf announce nothing when a session ends, so each pass
/// reads their logs once. A log with nothing new must not keep the worker alive.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_reads_copilot_logs_and_still_ends() {
    let home = TempHome::new("on-demand-copilot");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    let session = home.path().join(".copilot/session-state/session-1");
    fs::create_dir_all(&session).unwrap();
    let start = serde_json::json!({"type":"session.start","timestamp":chrono::Utc::now(),
        "data":{"sessionId":"session-1"}});
    fs::write(session.join("events.jsonl"), format!("{start}\n")).unwrap();
    let cursors = || -> i64 {
        rusqlite::Connection::open(home.path().join(".wakaclock/ai-attribution.sqlite3"))
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM parser_state WHERE parser_id LIKE 'copilot:%'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    assert_eq!(cursors(), 1);
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_home_is_never_recreated() {
    let home = TempHome::new("on-demand-removed");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    trigger(&home, &api.url, KEY_A).await;
    let state = home.path().join(".wakaclock");
    let moved = home.path().join("moved");
    fs::rename(&state, &moved).unwrap();
    until("exit", 30, || {
        fs::read_dir(moved.join("on-demand"))
            .unwrap()
            .flatten()
            .all(|scope| !worker_running(&scope.path()))
    })
    .await;
    assert!(!state.join("on-demand").exists());
}

async fn recovery_tick(home: &TempHome, api: &MockApi, key: &str) {
    let result = command(home, &api.url, key, &["on-demand", "recover"])
        .stderr(Stdio::piped())
        .output()
        .await
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timer_resumes_an_abandoned_claim_without_an_activity_trigger() {
    let home = TempHome::new("offline-claim");
    let api = MockApi::start(&[(KEY_A, "account-1"), (KEY_C, "account-2")]).await;
    api.set_online(false).await;
    assert_queued(
        &heartbeat(&home, &api.url, KEY_A, "recover-me", now() - 5.0).await,
        1,
    );
    trigger(&home, &api.url, KEY_A).await;
    settled(&home).await;
    let claim = scopes(&home)[0].join("claimed");
    fs::write(&claim, "").unwrap();
    api.set_online(true).await;
    let db = Connection::open(home.queue_db()).unwrap();
    db.execute(
        "UPDATE heartbeat_queue SET next_retry_at=strftime('%s','now')+3600",
        [],
    )
    .unwrap();
    recovery_tick(&home, &api, KEY_A).await;
    assert!(!claim.exists());
    assert!(api.received_ids().await.is_empty());
    db.execute("UPDATE heartbeat_queue SET next_retry_at=0", [])
        .unwrap();
    recovery_tick(&home, &api, KEY_C).await;
    assert!(api.received_ids().await.is_empty());
    recovery_tick(&home, &api, KEY_A).await;
    recovery_tick(&home, &api, KEY_A).await;
    assert_eq!(api.received_ids().await, sorted(&["recover-me"]));
    assert!(queue_rows(&home).is_empty());
    assert_eq!(
        db.query_row("SELECT count(*) FROM heartbeat_readback_pending", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timer_recovers_three_agents_after_outage_without_new_transcript_bytes() {
    three_agent_outage(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn editor_only_recovers_three_agents_without_hooks_timer_or_detached_worker() {
    three_agent_outage(true).await;
}

async fn three_agent_outage(editor: bool) {
    async fn pass(home: &TempHome, api: &MockApi, editor: bool) {
        if !editor {
            recovery_tick(home, api, KEY_A).await;
            return;
        }
        let run = command(home, &api.url, KEY_A, &["on-demand", "editor"])
            .env("WAKACLOCK_EDITOR_ONCE", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .await
            .unwrap();
        assert!(
            run.status.success(),
            "{}",
            String::from_utf8_lossy(&run.stderr)
        );
        let report: serde_json::Value = serde_json::from_slice(&run.stdout).unwrap();
        assert_eq!(report["capture_checked"], true);
        assert!(scopes(home)
            .iter()
            .all(|p| !p.join("request").exists() && !worker_running(p)));
    }
    let home = TempHome::new("offline-three");
    if editor {
        let dir = home.path().join(".wakaclock");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("editor-only"), "1").unwrap();
    }
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    api.state.lock().await.capture_versions = vec![2, 3];
    let workspace = home.path().join("workspace");
    fs::create_dir_all(&workspace).unwrap();
    let session = "6f1f5c3e-0000-4000-8000-000000000001";
    let logs = home
        .path()
        .join(".gemini/antigravity-ide/brain")
        .join(session)
        .join(".system_generated/logs");
    fs::create_dir_all(&logs).unwrap();
    let edits = |from: i64, at: chrono::DateTime<chrono::Utc>| -> String {
        [
            serde_json::json!({"type":"PLANNER_RESPONSE","source":"MODEL","status":"DONE","step_index":from,
                "created_at":at,"model":"gemini-4-neon-xhigh","input_tokens":12,"output_tokens":4,
                "tool_calls":[{"name":"edit_file","args":{"Path":workspace.join(format!("{from}.rs")),
                    "Target":"a","Replacement":"b"}}]}),
            serde_json::json!({"type":"GENERIC","source":"MODEL","status":"DONE","step_index":from + 1,
                "created_at":at + chrono::Duration::seconds(1)}),
        ]
        .iter()
        .map(|line| format!("{line}\n"))
        .collect()
    };
    // The first sync of a source only records where it starts.
    let transcript = logs.join("transcript.jsonl");
    let start = chrono::Utc::now() - chrono::Duration::minutes(5);
    fs::write(&transcript, edits(1, start)).unwrap();
    let sync = ["sync", "--agent", "antigravity", "--automatic", "--json"];
    cli(&home, &api.url, KEY_A, &sync).await;
    append(&transcript, &edits(3, start + chrono::Duration::minutes(1)));

    api.state.lock().await.received.clear();
    api.set_online(false).await;
    let path = codex_transcript(&home, "restore", start);
    append(&path, &codex_operation("test-op", start, 6));
    claude_transcript(&home, start, 1);
    pass(&home, &api, editor).await;
    assert!(api.received_ids().await.is_empty());
    let db = Connection::open(home.path().join(".wakaclock/capture.db")).unwrap();
    let pending = || {
        db.query_row(
            "SELECT count(*) FROM activity_inbox_v2 WHERE handed_off=0",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    assert!(pending() > 0);
    if editor {
        api.set_online(true).await;
        recovery_tick(&home, &api, KEY_A).await;
        assert!(api.received_ids().await.is_empty());
        assert!(pending() > 0);
    }
    api.set_online(true).await;
    for _ in 0..3 {
        pass(&home, &api, editor).await;
    }
    assert_eq!(pending(), 0);
    let rows = received(&api).await;
    for a in ["codex", "claude-code", "antigravity"] {
        assert!(
            rows.iter().any(|r| r["ai_agent"] == a),
            "missing {a}: {:?}",
            rows.iter().map(|r| &r["ai_agent"]).collect::<Vec<_>>()
        );
    }
    let unique = rows
        .iter()
        .map(|r| (r["heartbeat_id"].to_string(), r["revision"].to_string()))
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(unique.len(), rows.len());
    assert!(queue_rows(&home).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_checks_multiple_batches_without_replaying_missing_receipts() {
    let home = TempHome::new("readback-burst");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    api.set_online(false).await;
    assert_queued(
        &heartbeat(&home, &api.url, KEY_A, "scope-example", now() - 5.0).await,
        1,
    );
    let db = Connection::open(home.queue_db()).unwrap();
    db.execute(
        "UPDATE heartbeat_queue SET next_retry_at=strftime('%s','now')+3600",
        [],
    )
    .unwrap();
    db.execute("WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<324)
        INSERT INTO server_handoff_receipts(destination,owner_scope,heartbeat_id,revision,accepted_at)
        SELECT destination,owner_scope,'check-'||n,0,strftime('%s','now')-600 FROM heartbeat_queue CROSS JOIN ids", []).unwrap();
    api.set_online(true).await;
    recovery_tick(&home, &api, KEY_A).await;
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM heartbeat_readback_pending WHERE result='missing'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 324);
    assert!(api.received_ids().await.is_empty());
    assert_eq!(queue_rows(&home).len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn editor_catches_up_across_days_and_partial_rounds_after_initial_seed() {
    let home = TempHome::new("editor-long-gap");
    let api = MockApi::start(&[(KEY_A, "account-1")]).await;
    api.state.lock().await.capture_versions = vec![2, 3];
    fs::create_dir_all(home.path().join("workspace")).unwrap();
    let pass = || {
        let mut c = command(&home, &api.url, KEY_A, &["on-demand", "editor"]);
        c.env("WAKACLOCK_EDITOR_ONCE", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        async move {
            let r = c.output().await.unwrap();
            assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
            serde_json::from_slice::<Value>(&r.stdout).unwrap()
        }
    };
    let now = chrono::Utc::now();
    let old = now - chrono::Duration::days(2);
    for i in 0..7 {
        let path = codex_transcript(&home, &format!("missed-{i}"), old);
        append(&path, &codex_operation(&format!("op-{i}"), old, 5));
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(172800))
            .unwrap();
    }
    pass().await;
    assert!(api.received_ids().await.is_empty());
    let checkpoint = scopes(&home)[0].join("editor-complete-at");
    let last = (now - chrono::Duration::days(3)).to_rfc3339();
    fs::write(&checkpoint, &last).unwrap();
    assert_eq!(pass().await["retry"], true);
    assert_eq!(fs::read_to_string(&checkpoint).unwrap(), last);
    for _ in 0..10 {
        if pass().await["retry"] == false {
            break;
        }
    }
    let ids = api.received_ids().await;
    let db = Connection::open(home.path().join(".wakaclock/capture.db")).unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(distinct source) FROM activity_cursor",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 7);
    assert!(ids.len() >= 7, "{ids:?}");
    assert_ne!(fs::read_to_string(&checkpoint).unwrap(), last);
    pass().await;
    assert_eq!(ids, api.received_ids().await);
}
