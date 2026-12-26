//! Event-driven capture and delivery: the work of the two background services
//! without a resident process.
//!
//! A command that just recorded activity leaves a request and starts one detached
//! worker. The worker waits for a fixed window so nearby events share one pass, runs
//! the same `capture run --once` and `delivery run --once` rounds the services run,
//! and exits as soon as a pass finds nothing new. No activity means no process.
//! During continuous work it may live for hours, so after each pass it checks whether
//! its program file was replaced and, if so, leaves the rest to the new version.
//!
//! Only *when* a round runs changes here. Event identity, timestamps, intervals,
//! queue backoff and retention belong to the rounds themselves.
//!
//! Requests are files, so they survive a killed worker: `request` is waiting,
//! `claimed` is being worked on, and `claimed` is removed only after a complete pass.
use fs2::FileExt;
use serde_json::{json, Value};
use std::{
    error::Error,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant, SystemTime},
};
use wakaclock_core::{
    ai::{builtin_parsers, DiscoveryContext, DiscoveryState},
    api_client::ApiClient,
    config::Config,
    queue::{Queue, QueueScope},
};

/// Activity is collected once per window. Fixed from the start of the window, never
/// extended by later events, so continuous work cannot postpone collection.
const WINDOW: Duration = Duration::from_secs(120);
/// How often the waiting worker looks at the wall clock and at Antigravity requests.
const STEP: Duration = Duration::from_secs(15);
/// Upper bound for one pass; anything left is picked up by the next window.
const PASS_BUDGET: Duration = Duration::from_secs(90);
/// A service or another one-shot run may hold a lock for one 10 s round.
const BUSY_WAIT: Duration = Duration::from_secs(45);
const MAX_FAILED_PASSES: u32 = 3;
/// A request older than this with no worker alive means collection really stopped.
const OVERDUE: Duration = Duration::from_secs(600);

/// `off` keeps every command self-contained (tests, or a machine that runs the
/// background services). Any other value, or none, enables the worker.
const MODE_ENV: &str = "WAKACLOCK_ON_DEMAND";
const WINDOW_ENV: &str = "WAKACLOCK_ON_DEMAND_WINDOW_MS";

const REQUEST: &str = "request";
const CLAIMED: &str = "claimed";
/// Antigravity has no hook that syncs its own transcript; the capture service did it
/// every 15 s. Its branch and project are read at sync time, so keep that latency.
const ANTIGRAVITY: &str = "antigravity";
/// No hook announces the end of a session in these tools, so each pass reads their
/// logs once. All of them share this budget.
const LOG_ONLY_TOOLS: [&str; 3] = ["copilot", "cursor", "windsurf"];
const LOG_ONLY_BUDGET: Duration = Duration::from_secs(2);
const LOCK: &str = "worker.lock";

type Outcome<T> = Result<T, Box<dyn Error>>;

fn root() -> Outcome<PathBuf> {
    Ok(wakaclock_core::runtime::directory()?.join("on-demand"))
}

/// Requests and workers are separate per server + account: a worker never serves a
/// request made under another identity.
fn scope_directory(scope: &QueueScope) -> Outcome<PathBuf> {
    Ok(root()?.join(wakaclock_core::editor_health::scope_id(scope)))
}

fn window() -> Duration {
    std::env::var(WINDOW_ENV)
        .ok()
        .and_then(|value| value.parse().ok())
        .map_or(WINDOW, Duration::from_millis)
}

fn open_lock(directory: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(directory.join(LOCK))
}

/// Create the file unless it is already waiting. An existing request has not been
/// claimed yet, so the pass that claims it starts after the caller's data was stored.
fn mark(path: &Path) -> std::io::Result<()> {
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        other => other.map(|_| ()),
    }
}

/// Ask for a collection pass. Called after the command stored its own data. Failing
/// to schedule never fails the command: the data is durable and the next event asks
/// again.
/// An extension invocation must not create a worker that survives its parent.
pub(crate) fn editor_invocation() -> bool {
    std::env::var("WAKACLOCK_EDITOR_ONCE").is_ok_and(|value| value == "1")
}

pub(crate) fn editor_only() -> bool {
    dirs::home_dir().is_some_and(|home| home.join(".wakaclock/editor-only").is_file())
}

pub fn request(scope: &QueueScope, antigravity: bool) {
    if editor_invocation() || editor_only() {
        return;
    }
    if std::env::var(MODE_ENV).is_ok_and(|mode| mode == "off") {
        return;
    }
    let _ = schedule(scope, antigravity);
}

fn schedule(scope: &QueueScope, antigravity: bool) -> Outcome<()> {
    let directory = scope_directory(scope)?;
    fs::create_dir_all(&directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o700))?;
    }
    if antigravity {
        mark(&directory.join(ANTIGRAVITY))?;
    }
    mark(&directory.join(REQUEST))?;
    // The probe is released before the worker starts. Whoever probed successfully
    // always starts one, so a worker losing the lock to a probe is never the last.
    // Shared, so that a concurrent status check never passes for a worker.
    let probe = open_lock(&directory)?;
    if FileExt::try_lock_shared(&probe).is_err() {
        return Ok(());
    }
    drop(probe);
    spawn_worker(&std::env::current_exe()?)
}

/// The program file a worker was started from, as it was then.
struct Program {
    path: PathBuf,
    identity: Option<FileIdentity>,
}

#[derive(PartialEq)]
struct FileIdentity {
    length: u64,
    modified: Option<SystemTime>,
    inode: u64,
}

impl FileIdentity {
    fn of(path: &Path) -> Option<Self> {
        let metadata = fs::metadata(path).ok()?;
        #[cfg(unix)]
        let inode = std::os::unix::fs::MetadataExt::ino(&metadata);
        #[cfg(not(unix))]
        let inode = 0;
        Some(Self {
            length: metadata.len(),
            modified: metadata.modified().ok(),
            inode,
        })
    }
}

impl Program {
    /// Read once at the start: on Linux the path of a replaced program is lost later.
    fn current() -> Outcome<Self> {
        let path = std::env::current_exe()?;
        let identity = FileIdentity::of(&path);
        Ok(Self { path, identity })
    }

    /// A missing file is an uninstall or an installation in progress, not a new version.
    fn replaced(&self) -> bool {
        let now = FileIdentity::of(&self.path);
        now.is_some() && self.identity.is_some() && now != self.identity
    }
}

fn spawn_worker(program: &Path) -> Outcome<()> {
    let mut command = Command::new(program);
    command
        .args(["on-demand", "run"])
        .current_dir(wakaclock_core::runtime::directory()?)
        // Inherited pipes would keep the hook or editor waiting for this process.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // The services never saw the caller's editor, terminal or remote session, and
    // those values label heartbeats. Keep only identity and this module's settings.
    for (name, _) in std::env::vars_os() {
        let Some(name) = name.to_str() else { continue };
        let describes_caller = matches!(
            name,
            "TERM_PROGRAM"
                | "EDITOR"
                | "SSH_CONNECTION"
                | "WSL_DISTRO_NAME"
                | "REMOTE_CONTAINERS"
                | "DEV_CONTAINER"
        ) || name.starts_with("WAKACLOCK_")
            && !matches!(
                name,
                "WAKACLOCK_API_KEY" | "WAKACLOCK_SERVER_URL" | "WAKACLOCK_RECOVERY_PROBE"
            )
            && name != WINDOW_ENV;
        if describes_caller {
            command.env_remove(name);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    command.spawn()?;
    Ok(())
}

/// External timer entry point. No synthetic activity, clock changes, or forced
/// retries. A missed wakeup (including a killed worker or a missing request)
/// is recoverable from the stores, independently of the last process's exit.
pub async fn recover(config: &Config, api: &ApiClient) -> Outcome<Value> {
    if editor_only() {
        return Ok(json!({"status":"editor_only"}));
    }
    recover_inner(config, api, false).await
}

// The start of the last complete pass, isolated by destination and owner.
// Persist the lower bound before scanning: an interrupted pass must never
// advance it, even if capture-state.json was already refreshed.
const EDITOR_CHECKPOINT: &str = "editor-complete-at";

pub(crate) fn editor_checkpoint(api: &ApiClient) -> Outcome<Option<chrono::DateTime<chrono::Utc>>> {
    if !editor_invocation() {
        return Ok(None);
    }
    let path = scope_directory(&api.queue_scope())?.join(EDITOR_CHECKPOINT);
    if path.is_symlink() {
        return Err("editor_checkpoint_symlink".into());
    }
    match fs::read_to_string(path) {
        Ok(value) => {
            let t = value.trim().parse::<chrono::DateTime<chrono::Utc>>()?;
            if t > chrono::Utc::now() {
                return Err("editor_checkpoint_in_future".into());
            }
            Ok(Some(t))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub async fn editor(config: &Config, api: &ApiClient) -> Outcome<Value> {
    if !editor_invocation()
        || std::env::var("WAKACLOCK_API_KEY")
            .ok()
            .is_none_or(|k| k.trim().is_empty())
    {
        return Err("editor credentials required".into());
    }
    recover_inner(config, api, true).await
}

async fn recover_inner(config: &Config, api: &ApiClient, editor: bool) -> Outcome<Value> {
    if config
        .api_key
        .as_deref()
        .is_none_or(|key| key.trim().is_empty())
        || std::env::var(MODE_ENV).is_ok_and(|v| v == "off")
    {
        return Ok(json!({"status":"disabled"}));
    }
    let directory = scope_directory(&api.queue_scope())?;
    fs::create_dir_all(&directory)?;
    let worker = open_lock(&directory)?;
    let began = Instant::now();
    let request = directory.join(REQUEST);
    let claimed = directory.join(CLAIMED);
    let owns_worker = match worker.try_lock_exclusive() {
        Ok(()) => true,
        Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => false,
        Err(err) => return Err(err.into()),
    };
    let enabled =
        !fs::read_to_string(wakaclock_core::runtime::directory()?.join("capture-enabled"))
            .is_ok_and(|s| s.trim() == "0")
            && !wakaclock_core::runtime::paused("capture");
    // A busy worker owns its request and scan. The independent delivery lock
    // still permits the timer to service already queued rows during its wait.
    // A continuous transcript must never postpone previously queued work until
    // the end of a capture pass. Use the same lock, scope and retry policy.
    if owns_worker && enabled && !wakaclock_core::runtime::paused("delivery") {
        if let Ok(queue) = Queue::open() {
            let scope = api.queue_scope();
            if queue.eligible_len_scoped(&scope).is_ok_and(|n| n > 0)
                || queue
                    .due_readbacks(&scope)
                    .is_ok_and(|batch| !batch.is_empty())
            {
                // Still capture if delivery is offline. The final pass below
                // reports any persistent failure and sends newly captured rows.
                if let Err(error) = deliver(api, Instant::now()).await {
                    eprintln!("Warning: early delivery deferred ({error})");
                }
            }
        }
    }
    let started = chrono::Utc::now();
    let checkpoint = directory.join(EDITOR_CHECKPOINT);
    if editor && owns_worker && enabled && editor_checkpoint(api)?.is_none() {
        let since = crate::capture_service::initial_editor_floor(api, started);
        crate::native_spool::persist_checkpoint(&checkpoint, &since.to_rfc3339())?;
    }
    let mut usage_deferred = false;
    let scan = if owns_worker && enabled {
        if request.try_exists()? && !claimed.try_exists()? {
            fs::rename(&request, &claimed)?;
        }
        let result = if editor {
            // Never wait for a 120-second window or loop on a growing transcript.
            crate::capture_service::run(true, false, None, None)
                .await
                .map(|state| {
                    !capture_caught_up(&state)
                        || state["broker_handoff"]["pending"].as_u64().unwrap_or(0) > 0
                        || state["status"] != "fresh"
                })
        } else {
            collect(api, began).await
        };
        if result.is_ok() {
            // In an editor pass the capture scanner leaves Antigravity to
            // this loop so it cannot be starved by a busy producer spool.
            let agents: &[&str] = if editor {
                &["codex", "claude-code", "antigravity"]
            } else {
                &["codex", "claude-code"]
            };
            for &agent in agents {
                if editor {
                    usage_deferred |=
                        !crate::run_bounded_agent_sync(config, api, agent, Duration::from_secs(4))
                            .await;
                } else {
                    crate::run_bounded_agent_sync(config, api, agent, Duration::from_secs(3)).await;
                }
            }
            // Resume the other tools too when
            // recovering an abandoned request, before releasing its marker.
            if editor || claimed.try_exists()? {
                read_tool_logs(config, api, began).await;
            }
        }
        result
    } else {
        Ok(false)
    };
    // A corrupt source must not stop an unrelated durable queue draining.
    if !wakaclock_core::runtime::paused("delivery") {
        deliver(api, Instant::now()).await?;
    }
    let more = scan?;
    if editor && enabled && owns_worker {
        usage_deferred |= wakaclock_core::ai::state::AiAttributionState::open()?
            .usage_queue_status(chrono::Utc::now().timestamp())?
            .pending
            > 0;
    }
    if editor && owns_worker && enabled && !more && !usage_deferred {
        crate::native_spool::persist_checkpoint(&checkpoint, &started.to_rfc3339())?;
    }
    if owns_worker && enabled && claimed.try_exists()? {
        fs::remove_file(&claimed)?;
    }
    let scope = api.queue_scope();
    let queue = Queue::open()?;
    let status = queue.status_scoped(&scope)?;
    let details = queue.delivery_details_scoped(&scope)?;
    Ok(
        json!({"status":if wakaclock_core::runtime::paused("delivery") {"paused_by_user"}
        else if status.dead_letter>0 {"needs_attention"}
        else if status.pending>0 {"waiting"}
        else {"queue_empty"},
        "capture_checked":owns_worker && enabled,
        "retry":editor && (enabled && (!owns_worker || more || usage_deferred)
            || (!wakaclock_core::runtime::paused("delivery") && (status.pending>0
            || queue.readback_health(&scope)?.pending.unwrap_or_default()>0))),
        "pending":status.pending,"dead_letter":status.dead_letter,
        "details":details}),
    )
}

/// The worker. Returns when there is nothing left to do.
pub async fn run(config: &Config, api: &ApiClient) -> Outcome<Value> {
    if editor_only() || editor_invocation() {
        return Ok(json!({"status":"editor_only"}));
    }
    let program = Program::current()?;
    let directory = scope_directory(&api.queue_scope())?;
    let mut passes = 0;
    // Never recreate a removed directory: a deleted home stays deleted.
    while directory.is_dir() {
        let mut lock = open_lock(&directory)?;
        if !acquire(&lock).await {
            return Ok(json!({"status":"already_running","passes":passes}));
        }
        lock.set_len(0)?;
        writeln!(lock, "{}", std::process::id())?;
        passes += work(config, api, &directory, &program).await?;
        drop(lock);
        // A request made between the last look and the release found the lock held
        // and started no worker, so it is ours.
        if !directory.join(REQUEST).exists() {
            break;
        }
        // If the new version cannot be started, this one keeps collecting.
        if program.replaced() && spawn_worker(&program.path).is_ok() {
            return Ok(json!({"status":"replaced","passes":passes}));
        }
    }
    Ok(json!({"status":"idle","passes":passes}))
}

/// A status check holds the lock for an instant; only a lasting holder is a worker.
async fn acquire(lock: &fs::File) -> bool {
    for _ in 0..5 {
        if lock.try_lock_exclusive().is_ok() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    false
}

async fn work(
    config: &Config,
    api: &ApiClient,
    directory: &Path,
    program: &Program,
) -> Outcome<u32> {
    let (request, claimed) = (directory.join(REQUEST), directory.join(CLAIMED));
    let mut passes = 0;
    let mut failed = 0;
    loop {
        wait(config, api, directory).await;
        if !directory.is_dir() {
            return Ok(passes);
        }
        if request.exists() {
            fs::rename(&request, &claimed)?;
        }
        passes += 1;
        // Newly read activity means work is still going on: look once more later, so
        // the end of a session is collected even if no further event announces it.
        let active = match pass(config, api).await {
            Ok(active) => {
                failed = 0;
                if claimed.exists() {
                    fs::remove_file(&claimed)?;
                }
                active
            }
            Err(_) => {
                // The claim stays, for the next window or the next worker.
                failed += 1;
                if failed == MAX_FAILED_PASSES {
                    return Ok(passes);
                }
                true
            }
        };
        if !active && !request.exists() {
            return Ok(passes);
        }
        // Only after a complete pass, so that failing passes still end the worker.
        if failed == 0 && program.replaced() {
            // The request carries the remaining work over to the new version.
            mark(&request)?;
            return Ok(passes);
        }
    }
}

/// Sleep until the window ends by the wall clock, so a laptop that slept through it
/// collects on wake instead of starting the wait again.
async fn wait(config: &Config, api: &ApiClient, directory: &Path) {
    let window = window();
    let started = SystemTime::now();
    let antigravity = directory.join(ANTIGRAVITY);
    // A clock set backwards ends the wait early instead of extending it.
    let left = || {
        let elapsed = started.elapsed().ok()?;
        window.checked_sub(elapsed).filter(|left| !left.is_zero())
    };
    while let Some(left) = left() {
        tokio::time::sleep(left.min(STEP)).await;
        if antigravity.exists()
            && fs::remove_file(&antigravity).is_ok()
            && !wakaclock_core::runtime::paused("capture")
        {
            crate::run_bounded_agent_sync(config, api, "antigravity", Duration::from_secs(2)).await;
        }
    }
}

/// One complete collection. `Ok(true)` when it read new AI activity.
async fn pass(config: &Config, api: &ApiClient) -> Outcome<bool> {
    let began = Instant::now();
    // An explicit `capture uninstall` where no service exists writes "0".
    let capture_disabled =
        fs::read_to_string(wakaclock_core::runtime::directory()?.join("capture-enabled"))
            .is_ok_and(|value| value.trim() == "0");
    let active = !capture_disabled && collect(api, began).await?;
    if !capture_disabled && !wakaclock_core::runtime::paused("capture") {
        read_tool_logs(config, api, began).await;
    }
    deliver(api, began).await?;
    Ok(active)
}

/// Read the logs of the tools above that are present on this machine. What they hold
/// neither keeps the worker alive nor fails the pass.
async fn read_tool_logs(config: &Config, api: &ApiClient, began: Instant) {
    let deadline =
        Instant::now() + LOG_ONLY_BUDGET.min(PASS_BUDGET.saturating_sub(began.elapsed()));
    // Looking for the files first keeps an absent tool nearly free: a sync also
    // takes the lock, opens the state and flushes pending usage.
    let Some(home_dir) = dirs::home_dir() else {
        return;
    };
    let context = DiscoveryContext {
        home_dir,
        config_override: None,
    };
    let present: Vec<&str> = builtin_parsers()
        .iter()
        .filter(|entry| LOG_ONLY_TOOLS.contains(&entry.id))
        .filter(|entry| {
            entry
                .parser
                .discover_sources(&context)
                .iter()
                .any(|found| matches!(found.state, DiscoveryState::TranscriptFound { .. }))
        })
        .map(|entry| entry.id)
        .collect();
    for (index, tool) in present.iter().enumerate() {
        // A sync started by a hook holds the lock briefly and may be for another tool.
        while Instant::now() < deadline && !matches!(crate::AiSyncLock::acquire(), Ok(Some(_))) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let share =
            deadline.saturating_duration_since(Instant::now()) / (present.len() - index) as u32;
        crate::run_bounded_agent_sync(config, api, tool, share).await;
    }
}

fn capture_caught_up(state: &Value) -> bool {
    state["pending"] == 0
        && state["unread_sources"] == 0
        && state["tool_boundaries"]["ready"] == 0
        && state["producer_spool"]["pending"] == 0
        && state["broker_handoff"]["processed"] == 0
}

#[test]
fn live_transcript_does_not_force_another_scan_after_handoff() {
    let mut state = json!({"parsed_records":20,"queued":20,"pending":0,"unread_sources":0,
        "tool_boundaries":{"ready":0},"producer_spool":{"pending":0},"broker_handoff":{"processed":0}});
    assert!(capture_caught_up(&state));
    state["unread_sources"] = json!(1);
    assert!(!capture_caught_up(&state));
    state["unread_sources"] = json!(0);
    state["tool_boundaries"]["ready"] = json!(1);
    assert!(!capture_caught_up(&state));
    assert!(!capture_caught_up(&Value::Null));
}

/// Run capture rounds until one moves nothing.
async fn collect(api: &ApiClient, began: Instant) -> Outcome<bool> {
    let since = chrono::Utc::now();
    let mut active = false;
    let mut boundaries_left = u64::MAX;
    let mut busy_since = None;
    loop {
        let state = match crate::capture_service::run(true, false, None, None).await {
            Ok(state) => state,
            Err(error) if error.to_string() == crate::capture_service::ALREADY_RUNNING => {
                if served_by_other_collector(api, since) {
                    return Ok(active);
                }
                if busy_since.get_or_insert_with(Instant::now).elapsed() >= BUSY_WAIT {
                    return Err(error);
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            Err(error) => return Err(error),
        };
        let count = |value: &Value| value.as_u64().unwrap_or(0);
        let parsed = count(&state["parsed_records"]);
        active |= parsed > 0;
        // One round reads a bounded number of batches. Continue only while a round
        // moves something; what stays pending after that waits for its own retry.
        let ready = count(&state["tool_boundaries"]["ready"]);
        let progress = parsed
            + count(&state["queued"])
            + count(&state["producer_spool"]["accepted"])
            + count(&state["broker_handoff"]["processed"]);
        let boundaries_moved = ready > 0 && ready < boundaries_left;
        boundaries_left = ready;
        // Parsed records alone are not backlog. A busy host appends more
        // transcript bytes while we scan, otherwise starving delivery for 90s.
        if capture_caught_up(&state) || (progress == 0 && !boundaries_moved) {
            return Ok(active);
        }
        if began.elapsed() >= PASS_BUDGET {
            // Cursors are saved; the next window continues from them.
            return Ok(true);
        }
    }
}

async fn deliver(api: &ApiClient, began: Instant) -> Outcome<()> {
    let waiting_since = Instant::now();
    loop {
        match crate::delivery_service::run(true).await {
            // `flushed` stops at zero on a refusal or an offline server. The queue
            // keeps those rows and their own backoff.
            Ok(state) if state["flushed"].as_u64().unwrap_or(0) == 0 => return Ok(()),
            Ok(state) if state["pending"].as_u64() == Some(0) => return Ok(()),
            Ok(_) if began.elapsed() >= PASS_BUDGET => return Ok(()),
            Ok(_) => {}
            Err(error) if error.to_string() == crate::delivery_service::ALREADY_RUNNING => {
                let left = Queue::open()?.eligible_len_scoped(&api.queue_scope())?;
                if left == 0 {
                    return Ok(());
                }
                if waiting_since.elapsed() >= BUSY_WAIT {
                    return Err(error);
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            Err(error) => return Err(error),
        }
    }
}

/// Whoever holds `capture.lock` only counts once it finished a scan of this scope
/// after the pass began; a busy lock alone proves nothing.
fn served_by_other_collector(api: &ApiClient, since: chrono::DateTime<chrono::Utc>) -> bool {
    let state = crate::capture_service::status();
    state["scope"].as_str() == Some(&wakaclock_core::editor_health::scope_id(&api.queue_scope()))
        && state["parsed_records"].is_u64()
        && state["checked_at"]
            .as_str()
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
            .is_some_and(|at| at >= since)
}

/// Work was requested and nobody has done it for a while: a real stop, as opposed to
/// a quiet collector with nothing to collect. A live worker still owns the request
/// however old it is: after the laptop slept, it collects within seconds of waking.
pub fn overdue(scope: &str) -> bool {
    root().is_ok_and(|root| {
        let directory = root.join(scope);
        waiting_too_long(&directory) && !worker_alive(&directory)
    })
}

/// Never creates the lock: reading a status leaves the directory as it was.
fn worker_alive(directory: &Path) -> bool {
    fs::File::open(directory.join(LOCK)).is_ok_and(|lock| FileExt::try_lock_shared(&lock).is_err())
}

fn waiting_too_long(directory: &Path) -> bool {
    [REQUEST, CLAIMED].iter().any(|name| {
        fs::metadata(directory.join(name))
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > OVERDUE)
    })
}

/// The running binary's digest. It cannot change while this process lives, and the
/// file is over 100 MB, so repeated rounds in one worker read it once.
pub fn executable_hash() -> Outcome<String> {
    static HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    if let Some(hash) = HASH.get() {
        return Ok(hash.clone());
    }
    let hash = crate::runtime_service::executable_hash()?;
    Ok(HASH.get_or_init(|| hash).clone())
}
