//! Independent metadata-only Codex collector. Delivery remains in its own worker.
use chrono::Utc;
use fs2::FileExt;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use wakaclock_core::{
    ai::{
        activity::{
            is_activity_revision_conflict, opaque, parse_shared_activity_bounded, ActivityBatch,
            ActivityCursor, ActivityKind, ActivityStore, BrokerActivityEventV2,
        },
        state::{recent_codex_hook_failures, AiAttributionState, SourceSwitches},
        AdapterRegistry, AiActivityParser, ClaudeCodeParser, CodexParser, DiscoveryContext,
        DiscoveryState,
    },
    api_client::ApiClient,
    config::Config,
    heartbeat::{
        ActivitySegment, ActorType, Category, EntityType, Heartbeat, MAX_AI_TOOL_DURATION_SECONDS,
    },
    project::resolve_project,
    queue::Queue,
};

fn directory() -> Result<PathBuf, Box<dyn std::error::Error>> {
    Ok(dirs::home_dir()
        .ok_or("home unavailable")?
        .join(".wakaclock"))
}
/// The local marker protects both settled snapshots and stale single-phase
/// pairs. Only a confirmed absence permits retention. Never follow a symlink.
fn boundary_retention_allowed(dir: &Path) -> bool {
    matches!(
        fs::symlink_metadata(dir.join("preserve-tool-boundaries")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    )
}

fn scope_key(api: &ApiClient) -> String {
    let s = api.queue_scope();
    opaque(&format!("{}\0{}", s.destination, s.owner))
}
fn heartbeat(config: &Config, event: &BrokerActivityEventV2, device: &str) -> Heartbeat {
    let mut h = Heartbeat::new(
        config.user_id,
        "codex".into(),
        EntityType::App,
        "wakaclock-cli/codex-activity-v2".into(),
    );
    h.heartbeat_id = Some(format!("ai-activity:{}", event.event_id));
    h.revision = event.revision;
    h.time = event.occurred_at.timestamp_millis() as f64 / 1000.0;
    h.date = Heartbeat::date_from_time(h.time);
    h.project = resolve_project(&event.project_root, Some(&event.project_root))
        .map(|p| p.name)
        .or_else(|| {
            event
                .project_root
                .file_name()
                .map(|v| v.to_string_lossy().into_owned())
        });
    h.editor = event.producer_surface.clone();
    h.category = Category::Coding;
    h.is_write = false;
    h.actor_type = ActorType::AiVerified;
    h.actor_confidence = 1.0;
    h.is_ai_generated = true;
    h.ai_agent = Some("codex".into());
    h.ai_source = Some("transcript".into());
    h.ai_confidence = Some("explicit".into());
    h.ai_event_id = Some(event.event_id.clone());
    h.session_id = Some(wakaclock_core::ai::usage::scoped_session_id(
        device,
        "codex",
        &event.session_id,
    ));
    // Operation ID identifies capture provenance, not a claimed file mutation.
    if event.monitoring_only {
        h.user_agent = "wakaclock-cli/codex-monitoring-v2".into();
    }
    h.operating_system = std::env::consts::OS.into();
    h.machine = hostname::get()
        .ok()
        .and_then(|s| s.into_string().ok())
        .unwrap_or_else(|| "unknown".into());
    let seconds = event
        .started_at
        .map(|s| (event.occurred_at - s).num_milliseconds() as f64 / 1000.0)
        .unwrap_or(0.0)
        .clamp(0.0, MAX_AI_TOOL_DURATION_SECONDS);
    h.active_seconds = Some(seconds);
    if seconds > 0.0 {
        h.activity_segments.push(ActivitySegment {
            segment_id: format!("{}:segment", event.event_id),
            start: h.time - seconds,
            end: h.time,
            source: Some("ai_tool_v1".into()),
        });
    }
    h
}

pub(crate) async fn submit_activity_v3(
    config: &Config,
    api: &ApiClient,
    event: wakaclock_core::ai::activity::BrokerActivityEventV3,
) -> Result<Value, Box<dyn std::error::Error>> {
    submit_activity_v3_with_stop_retry(config, api, event, false).await
}

pub(crate) async fn submit_activity_v3_with_stop_retry(
    config: &Config,
    api: &ApiClient,
    event: wakaclock_core::ai::activity::BrokerActivityEventV3,
    is_stop_hook: bool,
) -> Result<Value, Box<dyn std::error::Error>> {
    event.validate().map_err(std::io::Error::other)?;
    if wakaclock_core::runtime::paused("capture")
        || !wakaclock_core::runtime::capture_allowed_at(event.activity.occurred_at.timestamp())
    {
        return Ok(json!({"schema_version":3,"status":"paused_by_user","durable":false}));
    }
    let mut normalized = event.normalized().map_err(std::io::Error::other)?;
    if let Some(start) = normalized.started_at {
        if wakaclock_core::runtime::read()?.intervals.iter().any(|i| {
            i.component == "capture"
                && i.started_at < normalized.occurred_at.timestamp()
                && i.ended_at.is_none_or(|end| end > start.timestamp())
        }) {
            normalized.started_at = None;
        }
    }
    let scope = scope_key(api);
    let store = ActivityStore::open(&directory()?.join("capture.db"))?;
    store.rebind_verified_scopes(&Queue::open()?, &api.queue_scope())?;
    let duplicate = store
        .evidence_revision(&scope, &normalized.event_id)?
        .is_some_and(|r| r >= normalized.revision);
    if duplicate {
        if let Some(previous) =
            store.evidence_at_revision(&scope, &normalized.event_id, normalized.revision)?
        {
            let previous_contract =
                store.contract_for(&scope, &normalized.event_id, normalized.revision)?;
            let contract = event.contract();
            let mut candidate = normalized.clone();
            // Re-observing the same native operation after stdout loss does not
            // move its original timestamp. Provider timestamps remain immutable.
            if event.provider_schema_version.ends_with("-hook_observed") {
                candidate.occurred_at = previous.occurred_at;
            }
            // An Antigravity Stop can report failure after its marker was already
            // accepted. It carries no measured interval. Keep the first evidence
            // and require its contract and every other field to match.
            if is_stop_hook
                && event.adapter_id == "antigravity"
                && event.provider_schema_version == "antigravity-hook-v1-hook_observed"
                && previous_contract.as_ref() == Some(&contract)
                && matches!(
                    candidate.kind,
                    ActivityKind::TaskEnd | ActivityKind::MessageComplete
                )
                && candidate.started_at.is_none()
                && previous.started_at.is_none()
                && matches!(
                    (previous.status.as_deref(), candidate.status.as_deref()),
                    (None, Some("failed")) | (Some("failed"), None)
                )
            {
                candidate.status.clone_from(&previous.status);
            }
            if candidate != previous || previous_contract.is_some_and(|prior| prior != contract) {
                return Err("activity_duplicate_evidence_conflict".into());
            }
        }
        return Ok(
            json!({"schema_version":3,"event_id":normalized.event_id,"status":"duplicate","durable":true}),
        );
    }
    let contracts = std::collections::BTreeMap::from([(
        (normalized.event_id.clone(), normalized.revision),
        event.contract(),
    )]);
    store.commit_for_adapter(
        &scope,
        "broker-activity-v3",
        &wakaclock_core::ai::activity::ActivityBatch {
            events: vec![normalized.clone()],
            cursor: ActivityCursor::default(),
            records: 1,
            contracts,
        },
        &event.adapter_id,
        &event.execution_surface,
    )?;
    // The ACK is entirely local. The collector negotiates receiver capability
    // and drains this inbox independently of future tool calls or connectivity.
    let _ = config;
    Ok(
        json!({"schema_version":3,"event_id":normalized.event_id,"status":if duplicate{"duplicate"}else{"accepted"},"durable":true}),
    )
}
/// Shared one-shot broker v2 adapter. The durable inbox commit is the producer
/// acknowledgement boundary, including while the backend is unavailable.
pub(crate) async fn submit_activity(
    config: &Config,
    api: &ApiClient,
    event: BrokerActivityEventV2,
) -> Result<Value, Box<dyn std::error::Error>> {
    event.validate().map_err(std::io::Error::other)?;
    if wakaclock_core::runtime::paused("capture")
        || !wakaclock_core::runtime::capture_allowed_at(event.occurred_at.timestamp())
    {
        return Ok(
            json!({"schema_version":2,"status":"paused_by_user","event_id":event.event_id,"durable":false}),
        );
    }
    // v2 contains no boundary-frozen Git evidence. It may be a delayed replay:
    // never read the current branch here to fill a historical context gap.
    let scope = scope_key(api);
    let store = ActivityStore::open(&directory()?.join("capture.db"))?;
    let duplicate = store
        .evidence_revision(&scope, &event.event_id)?
        .is_some_and(|revision| revision >= event.revision);
    let batch = wakaclock_core::ai::activity::ActivityBatch {
        events: vec![event.clone()],
        cursor: ActivityCursor::default(),
        records: 1,
        contracts: std::collections::BTreeMap::new(),
    };
    store.commit(&scope, "broker-activity-v2", &batch)?;
    // Processing is best effort after acceptance. The independent collector
    // resumes this inbox after any failed capability check or durable handoff.
    if api.capture_activity_supported().await {
        let _ = handoff_pending(
            config,
            api,
            &store,
            &scope,
            api.capture_activity_version_supported(3).await,
        );
    }
    Ok(
        json!({"schema_version":2,"status":if duplicate{"duplicate"}else{"accepted"},"event_id":event.event_id,"durable":true}),
    )
}
fn handoff_pending(
    config: &Config,
    api: &ApiClient,
    store: &ActivityStore,
    scope: &str,
    v3_supported: bool,
) -> Result<u32, Box<dyn std::error::Error>> {
    let queue = Queue::open()?;
    store.rebind_verified_scopes(&queue, &api.queue_scope())?;
    let device = queue.device_id()?;
    let mut queued = 0;
    for event in store.pending(scope)? {
        let adapter = store.adapter_for(scope, &event.event_id)?;
        if adapter != "codex" && !v3_supported {
            continue;
        }
        let mut h = heartbeat(config, &event, &device);
        if adapter != "codex" {
            h.entity = adapter.clone();
            h.ai_agent = Some(adapter.clone());
            h.user_agent = "wakaclock-cli/provider-activity-v3".into();
            h.session_id = Some(wakaclock_core::ai::usage::scoped_session_id(
                &device,
                &adapter,
                &event.session_id,
            ));
        }
        if matches!(adapter.as_str(), "codex" | "claude-code")
            && event.kind == ActivityKind::ToolEnd
            && event.provenance == "native"
        {
            // Receipt readback scopes these operations by the collector used for the session ID.
            h.machine = device.clone();
        }
        h.revision = store.wire_revision(scope, &event.event_id, event.revision)?;
        h.enforce_attribution_policy();
        h.validate().map_err(std::io::Error::other)?;
        let inserted =
            queue.push_activity_unless_received(&serde_json::to_value(&h)?, &api.queue_scope())?;
        store.mark_handed_off(scope, &event.event_id, event.revision)?;
        queued += u32::from(inserted);
    }
    Ok(queued)
}

fn save(path: &Path, state: &Value) -> Result<(), Box<dyn std::error::Error>> {
    let temporary_path = path.with_extension("tmp");
    fs::write(&temporary_path, serde_json::to_vec(state)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temporary_path, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(temporary_path, path)?;
    Ok(())
}
const SWITCHES_UNAVAILABLE: &str = "ai_source_settings_unavailable";

/// Remove what a log source reported from a time its tool was turned off. As with a
/// user pause, an operation that crosses such a time keeps its real end marker but
/// has no fully measured interval.
fn drop_switched_off(
    switches: &SourceSwitches,
    adapter: &str,
    events: &mut Vec<BrokerActivityEventV2>,
) {
    events.retain(|e| !switches.off_at(adapter, e.occurred_at.timestamp_millis()));
    for event in events {
        if event.started_at.is_some_and(|start| {
            switches.off_during(
                adapter,
                start.timestamp_millis(),
                event.occurred_at.timestamp_millis(),
            )
        }) {
            event.started_at = None;
        }
    }
}

pub(crate) const ALREADY_RUNNING: &str = "capture collector already running";
#[derive(Debug)]
struct CollectorAlreadyRunning;
impl std::fmt::Display for CollectorAlreadyRunning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(ALREADY_RUNNING)
    }
}
impl std::error::Error for CollectorAlreadyRunning {}

// A saved success describes that scan only. Re-evaluate freshness at read time
// so a stopped collector cannot keep reporting complete while the queue is empty.
fn assess_status(mut state: Value, now: chrono::DateTime<Utc>) -> Value {
    if !state.is_object() {
        return json!({"status":"unavailable","incomplete":true});
    }
    let age = |field: &str| {
        state[field]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|at| {
                now.signed_duration_since(at.with_timezone(&Utc))
                    .num_seconds()
            })
    };
    let checked_age = age("checked_at");
    let scan_age = age("last_scan_success_at");
    let aged = checked_age.is_some_and(|age| age > 300) || scan_age.is_some_and(|age| age > 300);
    let known = state["schema_version"].as_u64() == Some(2)
        && state["enabled"].as_bool() == Some(true)
        && checked_age.is_some_and(|age| age >= -60)
        && scan_age.is_some_and(|age| age >= -60)
        && state["pending"].as_u64().is_some()
        && state["parser_errors"].as_u64().is_some();
    // An on-demand collector exits when a pass finds nothing left. Its last clean
    // result stays the truth until activity asks for another pass; only a request
    // nobody served means it stopped. A service must keep reporting instead.
    let idle = aged
        && known
        && state["status"] == "fresh"
        && state["run_mode"] == "on_demand"
        && state["request_overdue"] != true
        && state["unread_sources"].as_u64().unwrap_or_default() == 0
        && state["pending"].as_u64() == Some(0)
        && state["parser_errors"].as_u64() == Some(0);
    let stale = aged && !idle;
    if state["status"] == "fresh" {
        if stale {
            state["status"] = json!("stale");
        } else if !known {
            state["status"] = json!("unavailable");
        } else if idle {
            state["status"] = json!("idle");
        }
    }
    state["stale"] = json!(stale);
    state["incomplete"] = json!(
        state["incomplete"].as_bool().unwrap_or(true)
            || !known
            || state["unread_sources"].as_u64().unwrap_or_default() > 0
            || stale
            || !(idle || state["status"] == "fresh")
            || state["pending"].as_u64() != Some(0)
            || state["parser_errors"].as_u64() != Some(0)
    );
    state
}
pub fn status() -> Value {
    let now = Utc::now();
    let mut state = saved_state();
    if state["run_mode"] == "on_demand" {
        state["request_overdue"] = json!(state["scope"]
            .as_str()
            .is_some_and(crate::on_demand::overdue));
    }
    let mut state = assess_status(state, now);
    if let Some(gap) = recent_gap(now) {
        state["gap"] = gap;
    }
    state
}
fn saved_state() -> Value {
    directory()
        .ok()
        .and_then(|d| fs::read(d.join("capture-state.json")).ok())
        .and_then(|s| serde_json::from_slice(&s).ok())
        .unwrap_or_else(|| json!({"status":"unavailable"}))
}

const GAP_FILE: &str = "capture-gap.json";
/// A detected gap stays visible this long; `capture run --date` can recover it.
const GAP_VISIBLE_DAYS: i64 = 7;

fn timestamp(value: &Value) -> Option<chrono::DateTime<Utc>> {
    value
        .as_str()
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .map(|at| at.with_timezone(&Utc))
}

fn recent_gap(now: chrono::DateTime<Utc>) -> Option<Value> {
    let bytes = fs::read(directory().ok()?.join(GAP_FILE)).ok()?;
    let gap: Value = serde_json::from_slice(&bytes).ok()?;
    let detected = timestamp(&gap["detected_at"])?;
    (now.signed_duration_since(detected).num_days() < GAP_VISIBLE_DAYS).then_some(gap)
}

// Upgrade only from a successful live scan for this exact account.
pub(crate) fn initial_editor_floor(
    api: &ApiClient,
    now: chrono::DateTime<Utc>,
) -> chrono::DateTime<Utc> {
    let previous = saved_state();
    let first = now - chrono::Duration::hours(24);
    if previous["scope"] == scope_key(api)
        && previous["incomplete"] == false
        && previous["unread_sources"] == 0
        && previous["status"] == "fresh"
        && timestamp(&previous["last_round_at"]) == timestamp(&previous["checked_at"])
    {
        return timestamp(&previous["last_round_at"])
            .unwrap_or(first)
            .min(first);
    }
    first
}

/// Legacy live capture never imports activity older than 24 hours from a transcript it sees
/// for the first time. When no round ran for longer than that, sessions started in
/// between lose their older part. Count them so the loss is reported, not silent.
/// A transcript with a saved cursor continues from it and loses nothing.
fn sources_outside_window(
    store: &ActivityStore,
    scope: &str,
    sources: &[ActivitySource],
    last_round: chrono::DateTime<Utc>,
    now: chrono::DateTime<Utc>,
) -> u32 {
    let cutoff = now - chrono::Duration::hours(24);
    if last_round >= cutoff {
        return 0;
    }
    let missed = sources.iter().filter(|input| {
        let Ok(metadata) = fs::metadata(&input.path) else {
            return false;
        };
        let Ok(modified) = metadata.modified().map(chrono::DateTime::<Utc>::from) else {
            return false;
        };
        // Without a creation time only a file that also ended before the cutoff is certain.
        let started = metadata
            .created()
            .map_or(modified, chrono::DateTime::<Utc>::from)
            .min(modified);
        modified > last_round
            && started < cutoff
            && store
                .cursor(scope, &source_key(input))
                .is_ok_and(|cursor| cursor.file_identity.is_empty())
    });
    missed.count() as u32
}
#[derive(Clone)]
struct ActivitySource {
    adapter: String,
    surface: String,
    path: PathBuf,
    metadata_contract: bool,
}
impl ActivitySource {
    fn capture_floor(
        &self,
        editor_floor: Option<chrono::DateTime<Utc>>,
        now: chrono::DateTime<Utc>,
    ) -> chrono::DateTime<Utc> {
        editor_floor
            .filter(|_| {
                !self.metadata_contract
                    && matches!(
                        self.adapter.as_str(),
                        "codex" | "claude-code" | "antigravity"
                    )
            })
            .unwrap_or(now - chrono::Duration::hours(24))
    }
}

fn scan_source_identity(source: &ActivitySource) -> String {
    opaque(&format!(
        "{}\0{}\0{}",
        source.adapter,
        source.surface,
        source.path.to_string_lossy()
    ))
}

/// The saved-cursor key of a live source.
fn source_key(input: &ActivitySource) -> String {
    let identity = format!("{}\0live", input.path.to_string_lossy());
    opaque(&if input.adapter == "codex" && !input.metadata_contract {
        identity
    } else {
        format!("{}\0{}\0{}", input.adapter, input.surface, identity)
    })
}

fn sources(scope: &str) -> Vec<ActivitySource> {
    let discovery = DiscoveryContext {
        home_dir: dirs::home_dir().unwrap_or_default(),
        config_override: None,
    };
    let parsers: Vec<Box<dyn AiActivityParser>> = vec![
        Box::new(CodexParser::new()),
        Box::new(ClaudeCodeParser::new()),
    ];
    let mut sources = Vec::new();
    for parser in parsers {
        for result in parser.discover_sources(&discovery) {
            if let DiscoveryState::TranscriptFound { path } = result.state {
                sources.push(ActivitySource {
                    adapter: parser.id().into(),
                    surface: if parser.id() == "codex" {
                        "unknown"
                    } else {
                        "cli"
                    }
                    .into(),
                    path,
                    metadata_contract: false,
                });
            }
        }
    }
    // Explicit metadata producers may spool the validated v3 contract. Discovery
    // is shallow and scoped; it never recursively searches the user's home.
    let root = discovery
        .home_dir
        .join(".wakaclock/activity-sources")
        .join(scope);
    for manifest in AdapterRegistry::builtin().manifests() {
        for surface in ["cli", "ide", "desktop", "inline", "mcp"] {
            if let Ok(entries) = fs::read_dir(root.join(&manifest.id).join(surface)) {
                for entry in entries.take(256).flatten() {
                    if entry.path().extension().is_some_and(|s| s == "jsonl") {
                        sources.push(ActivitySource {
                            adapter: manifest.id.clone(),
                            surface: surface.into(),
                            path: entry.path(),
                            metadata_contract: true,
                        });
                    }
                }
            }
        }
    }
    sources
}

/// Sources that were not visited this tick but still hold unread records older
/// than a minute. Recently written files are excluded: a transcript being typed
/// into right now is always a little ahead of its cursor and is not a backlog.
/// Failed sources are already reported as parser failures, and a file that ends
/// mid-line has nothing that could drain, so neither can hold `pending` up.
fn unvisited_backlog(
    store: &ActivityStore,
    scope: &str,
    sources: impl Iterator<Item = ActivitySource>,
    editor_floor: Option<chrono::DateTime<Utc>>,
) -> u32 {
    let mut count = 0;
    for input in sources {
        let source = source_key(&input);
        let Ok(cursor) = store.cursor(scope, &source) else {
            count += u32::from(editor_floor.is_some());
            continue;
        };
        if store.source_failed(scope, &source).unwrap_or(true) {
            count += u32::from(editor_floor.is_some());
            continue;
        }
        if editor_floor.is_some() {
            let floor = input.capture_floor(editor_floor, Utc::now());
            // No autonomous tick follows an editor pass. Include recent and
            // unvisited files, but never seed old archives just to drain them.
            let eligible = !cursor.file_identity.is_empty()
                || fs::metadata(&input.path)
                    .and_then(|m| m.modified())
                    .map_or(true, |t| chrono::DateTime::<Utc>::from(t) >= floor);
            if eligible && cursor.has_unread_complete_line(&input.path) {
                count += 1;
            }
            continue;
        }
        let quiet = fs::metadata(&input.path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(60));
        if quiet && !cursor.file_identity.is_empty() && cursor.has_unread_complete_line(&input.path)
        {
            count += 1;
        }
    }
    count
}

fn commit_source_batch(
    store: &ActivityStore,
    scope: &str,
    source: &str,
    input: &ActivitySource,
    batch: &ActivityBatch,
    live: bool,
) -> Result<Option<&'static str>, Box<dyn std::error::Error>> {
    let surface = if input.adapter == "codex" && !input.metadata_contract {
        match batch.cursor.observed_surface() {
            "codex-desktop" => "desktop",
            _ => "unknown",
        }
    } else {
        &input.surface
    };
    match store.commit_for_adapter(scope, source, batch, &input.adapter, surface) {
        Ok(()) => Ok(None),
        Err(error) if live && is_activity_revision_conflict(&error) => {
            // The transaction rolled back the inbox and byte cursor. Mark the
            // source for retry while the live scan continues its round robin.
            store.parser_failed(scope, source, &input.adapter, surface)?;
            Ok(Some("activity_revision_conflict"))
        }
        Err(error) => Err(error.into()),
    }
}

pub async fn run(
    once: bool,
    dry_run: bool,
    date: Option<String>,
    transcript: Option<PathBuf>,
) -> Result<Value, Box<dyn std::error::Error>> {
    let result = run_inner(once, dry_run, date, transcript).await;
    let busy = result
        .as_ref()
        .err()
        .is_some_and(|error| error.is::<CollectorAlreadyRunning>());
    if result.is_err() && !dry_run && !busy {
        let mut state = status();
        state["checked_at"] = json!(Utc::now());
        state["status"] = json!("unavailable");
        state["error_code"] = json!("capture_storage_or_handoff_failed");
        state["incomplete"] = json!(true);
        if let Ok(dir) = directory() {
            let _ = save(&dir.join("capture-state.json"), &state);
        }
    }
    result
}
async fn run_inner(
    once: bool,
    dry_run: bool,
    date: Option<String>,
    transcript: Option<PathBuf>,
) -> Result<Value, Box<dyn std::error::Error>> {
    let dir = directory()?;
    fs::create_dir_all(&dir)?;
    let _lock = if dry_run {
        None
    } else {
        let f = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("capture.lock"))?;
        if let Err(error) = f.try_lock_exclusive() {
            if error.kind() == std::io::ErrorKind::WouldBlock {
                return Err(Box::new(CollectorAlreadyRunning));
            }
            return Err(Box::new(error));
        }
        Some(f)
    };
    // A dry run uses only in-memory cursors, never opens or creates a store/queue.
    let store = if dry_run {
        None
    } else {
        Some(ActivityStore::open(&dir.join("capture.db"))?)
    };
    let binary_hash = crate::on_demand::executable_hash()?;
    // Short-lived runs start often. Their last finished round stays readable until the
    // next one finishes, or every pass would briefly look like missing data; a run that
    // dies in between leaves its request, which `request_overdue` reports.
    let previous_state = saved_state();
    let mut last_round = timestamp(&previous_state["last_round_at"]);
    // Reading one day or one transcript is a repair, not a round of live collection:
    // how this machine collects and when it last did so stay as they were.
    let repair = date.is_some() || transcript.is_some();
    let run_mode = match previous_state["run_mode"].as_str() {
        Some("service") if repair => "service",
        _ if once || repair => "on_demand",
        _ => "service",
    };
    let on_demand = run_mode == "on_demand";
    let keep_previous = on_demand && last_round.is_some();
    if !dry_run && !keep_previous {
        save(
            &dir.join("capture-state.json"),
            &json!({"schema_version":2,"checked_at":Utc::now(),"status":"starting","run_mode":run_mode,"last_round_at":last_round,"last_scan_success_at":previous_state["last_scan_success_at"],"pid":std::process::id(),"binary_sha256":binary_hash,"incomplete":true}),
        )?;
    }
    let mut interval = tokio::time::interval(Duration::from_secs(15));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Reserve at least one spool and parser batch on every tick, including a
    // fresh --once process. Context/boundary slots must never consume all spool
    // capacity. Alternating 3/4 leaves 2/1 parser batches under the same total 5.
    let mut producer_slots = 3usize;
    loop {
        interval.tick().await;
        if !dry_run && wakaclock_core::runtime::paused("capture") {
            let mut scope = None;
            let mut pending = None;
            if let Some(store) = &store {
                let mut config = Config::load();
                super::apply_env_overrides(&mut config)?;
                let api = ApiClient::new(config.clone())?;
                scope = Some(scope_key(&api));
                store.rebind_verified_scopes(&Queue::open()?, &api.queue_scope())?;
                if api.capture_activity_supported().await {
                    handoff_pending(
                        &config,
                        &api,
                        store,
                        &scope_key(&api),
                        api.capture_activity_version_supported(3).await,
                    )?;
                }
                pending = Some(store.pending_count(&scope_key(&api))?);
            }
            let state = json!({"schema_version":2,"checked_at":Utc::now(),"status":"paused_by_user","binary_sha256":binary_hash,"enabled":true,"scope":scope,"pending":pending,"incomplete":true,"pid":std::process::id()});
            save(&dir.join("capture-state.json"), &state)?;
            if once {
                return Ok(state);
            }
            continue;
        }
        if !once
            && !dry_run
            && date.is_none()
            && fs::read_to_string(dir.join("capture-enabled"))
                .ok()
                .is_some_and(|s| s.trim() == "0")
        {
            let mut state = status();
            state["enabled"] = json!(false);
            state["status"] = json!("disabled");
            state["incomplete"] = json!(true);
            state["checked_at"] = json!(Utc::now());
            save(&dir.join("capture-state.json"), &state)?;
            continue;
        }
        let mut config = Config::load();
        super::apply_env_overrides(&mut config)?;
        let api = ApiClient::new(config.clone())?;
        let scope = scope_key(&api);
        if let Some(store) = &store {
            store.rebind_verified_scopes(&Queue::open()?, &api.queue_scope())?;
        }
        let began = std::time::Instant::now();
        let now = Utc::now();
        let editor_floor = if !repair && !dry_run {
            crate::on_demand::editor_checkpoint(&api)?
                .map(|t| t.min(now - chrono::Duration::hours(24)))
        } else {
            None
        };
        let mut scanned = 0;
        let mut parsed = 0;
        let producer_batch_slots = producer_slots;
        producer_slots = 7 - producer_slots;
        let mut parser_batch_slots = 5 - producer_batch_slots;
        let record_limit = if dry_run || date.is_some() { 2000 } else { 100 };
        let mut tool_boundaries = if dry_run {
            json!({"status":"not_checked_dry_run"})
        } else {
            crate::producer_tool_boundary::health(&api)
                .unwrap_or_else(|_| json!({"status":"unavailable"}))
        };
        let context_slot = !dry_run && date.is_none() && began.elapsed() < Duration::from_secs(10);
        let context = if context_slot {
            crate::team_context_capture::tick(&config, &api, began).await
        } else {
            json!({"status":"unconfirmed"})
        };
        let boundary_slot = !dry_run && tool_boundaries["ready"].as_u64().is_some_and(|n| n > 0);
        if boundary_slot {
            if crate::producer_tool_boundary::drain_pending(&config, &api, 100, began).is_err() {
                tool_boundaries["status"] = json!("unavailable");
            } else {
                tool_boundaries = crate::producer_tool_boundary::health(&api)
                    .unwrap_or_else(|_| json!({"status":"unavailable"}));
            }
        }
        if !dry_run
            && date.is_none()
            && began.elapsed() < Duration::from_secs(10)
            && boundary_retention_allowed(&dir)
        {
            // Storage retention only: a failure here never affects capture status.
            let _ = crate::producer_tool_boundary::prune_settled_payloads();
        }
        let producer_spool = if dry_run {
            json!({"status":"not_checked_dry_run"})
        } else {
            crate::native_spool::drain_bounded(
                &dir,
                &config,
                &api,
                producer_batch_slots - usize::from(boundary_slot) - usize::from(context_slot),
                began,
            )
            .await
        };
        let broker_handoff = if dry_run {
            json!({"status":"not_checked_dry_run"})
        } else {
            match crate::broker::queue_pending(&config, &api, 100).await {
                Ok(report) => {
                    json!({"status":if report.owner_unconfirmed>0{"owner_unconfirmed"}else if report.retained_dead_letters>0{"dead_letter"}else if report.pending>0{"pending"}else{"observed"},"claimed":report.claimed,"processed":report.processed,"retried":report.retried,"dead_lettered":report.dead_lettered,"pending":report.pending,"retained_dead_letters":report.retained_dead_letters,"owner_unconfirmed":report.owner_unconfirmed})
                }
                Err(_) => json!({"status":"unavailable","error_code":"broker_handoff_failed"}),
            }
        };
        let mut errors = 0;
        let mut parser_failure_codes = BTreeSet::new();
        let mut queued = 0;
        let mut candidates = Vec::new();
        let mut last_event = None;
        let mut unread_sources = 0u32;
        let selected_day = date
            .as_deref()
            .map(|s| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d"))
            .transpose()?;
        let mut paths = transcript
            .clone()
            .map(|path| {
                vec![ActivitySource {
                    adapter: "codex".into(),
                    surface: "unknown".into(),
                    path,
                    metadata_contract: false,
                }]
            })
            .unwrap_or_else(|| sources(&scope));
        if transcript.is_none() {
            for alias in Queue::open()?.verified_editor_journal_scopes(&api.queue_scope())? {
                paths.extend(sources(&wakaclock_core::editor_health::scope_id(&alias)));
            }
            paths.sort_by(|a, b| a.path.cmp(&b.path));
            paths.dedup_by(|a, b| a.path == b.path);
        }
        // The per-tool off switch covers the logs this collector finds on its own.
        // Metadata-contract sources come from hooks the user installed.
        let discovered = paths.len();
        let switches = AiAttributionState::read_source_switches().ok();
        paths.retain(|p| {
            p.metadata_contract || switches.as_ref().is_some_and(|s| !s.is_off(&p.adapter))
        });
        // Turned-off tools alone leaving nothing to read is not a broken collector.
        let all_switched_off = switches.is_some() && discovered > 0 && paths.is_empty();
        if switches.is_none() {
            // Unknown choices: read no log now and keep every cursor for later.
            errors += 1;
            parser_failure_codes.insert(SWITCHES_UNAVAILABLE.into());
        }
        let contract_stages: BTreeSet<(String, String)> = paths
            .iter()
            .filter(|p| p.metadata_contract)
            .map(|p| (p.adapter.clone(), p.surface.clone()))
            .collect();
        if transcript.is_none() {
            if let Some(day) = selected_day {
                let start = day
                    .and_hms_opt(0, 0, 0)
                    .unwrap()
                    .and_local_timezone(chrono_tz::Asia::Bangkok)
                    .single()
                    .ok_or("invalid replay date")?
                    .timestamp();
                paths.retain(|p| {
                    fs::metadata(&p.path)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .is_some_and(|t| t.as_secs() >= start as u64)
                });
            }
        }
        paths.sort_by(|a, b| a.adapter.cmp(&b.adapter).then(a.path.cmp(&b.path)));
        if let (Some(store), Some(last), None, None) = (
            &store,
            last_round.filter(|_| editor_floor.is_none()),
            &date,
            &transcript,
        ) {
            let missed = sources_outside_window(store, &scope, &paths, last, now);
            if missed > 0 {
                save(
                    &dir.join(GAP_FILE),
                    &json!({"from":last,"to":now - chrono::Duration::hours(24),"sources":missed,"detected_at":now}),
                )?;
            }
        }
        let scan_checkpoint = dir.join(format!("capture-scan-cursor-{scope}.metadata"));
        if !dry_run && date.is_none() {
            if scan_checkpoint.is_symlink() {
                return Err("capture_cursor_symlink_refused".into());
            }
            if let Ok(last) = fs::read_to_string(&scan_checkpoint) {
                if let Some(index) = paths
                    .iter()
                    .position(|source| scan_source_identity(source) == last)
                {
                    let count = paths.len();
                    if count > 0 {
                        paths.rotate_left((index + 1) % count);
                    }
                }
            }
        }
        let mut remaining_paths = paths.into_iter();
        while let Some(input) = remaining_paths.next() {
            if !dry_run
                && date.is_none()
                && (parser_batch_slots == 0 || began.elapsed() >= Duration::from_secs(10))
            {
                // The budget ended before every source was visited. Say so when
                // a transcript still holds unread bytes, instead of reporting
                // "fresh" while a backlog drains.
                if let Some(store) = &store {
                    unread_sources += unvisited_backlog(
                        store,
                        &scope,
                        std::iter::once(input).chain(remaining_paths.by_ref()),
                        editor_floor,
                    );
                }
                break;
            }
            let scan_identity = scan_source_identity(&input);
            let path = &input.path;
            let identity = format!(
                "{}\0{}",
                path.to_string_lossy(),
                date.as_deref().unwrap_or("live")
            );
            let source = opaque(&if input.adapter == "codex" && !input.metadata_contract {
                identity
            } else {
                format!("{}\0{}\0{}", input.adapter, input.surface, identity)
            });
            let previous = if let Some(store) = &store {
                store.cursor(&scope, &source)?
            } else {
                ActivityCursor::default()
            };
            let floor = input.capture_floor(editor_floor, now);
            if previous.file_identity.is_empty()
                && date.is_none()
                && !dry_run
                && match fs::metadata(path).and_then(|metadata| metadata.modified()) {
                    Ok(modified) => chrono::DateTime::<Utc>::from(modified) < floor,
                    Err(_) => {
                        errors += 1;
                        parser_failure_codes.insert("activity_source_unreadable".into());
                        continue;
                    }
                }
            {
                scanned += 1;
                continue;
            }
            // A live scan spends a parser slot only where a complete line is
            // waiting. A file already read to its end (or ending in a writer's
            // unterminated tail) has nothing to read, so it must not displace a
            // busy transcript. Failed sources keep their retry, and any doubt
            // answers "has work".
            if date.is_none()
                && !dry_run
                && !previous.has_unread_complete_line(path)
                && !store
                    .as_ref()
                    .map(|s| s.source_failed(&scope, &source))
                    .transpose()?
                    .unwrap_or(false)
            {
                scanned += 1;
                continue;
            }
            let mut previous = if date.is_some() {
                ActivityCursor::default()
            } else {
                previous
            };
            if date.is_none() && !dry_run && previous.capture_since.is_none() {
                previous.capture_since = Some(floor);
            }
            if let Some(day) = selected_day {
                let start = day
                    .and_hms_opt(0, 0, 0)
                    .unwrap()
                    .and_local_timezone(chrono_tz::Asia::Bangkok)
                    .single()
                    .ok_or("invalid replay date")?
                    .with_timezone(&Utc);
                previous.capture_since = Some(start);
                previous.capture_until = Some(start + chrono::Duration::days(1));
            }
            loop {
                if !dry_run && date.is_none() {
                    parser_batch_slots -= 1;
                }
                match parse_shared_activity_bounded(
                    &input.adapter,
                    &input.surface,
                    input.metadata_contract,
                    path,
                    &previous,
                    now,
                    record_limit,
                ) {
                    Ok((mut batch, blocked)) => {
                        // Read the switches again: a tool turned off while this
                        // round was running must not store what came after.
                        if !input.metadata_contract {
                            let Ok(switches) = AiAttributionState::read_source_switches() else {
                                errors += 1;
                                parser_failure_codes.insert(SWITCHES_UNAVAILABLE.into());
                                break;
                            };
                            drop_switched_off(&switches, &input.adapter, &mut batch.events);
                        }
                        if let Some(code) = blocked.as_ref() {
                            errors += 1;
                            parser_failure_codes.insert(code.clone());
                        }
                        scanned += 1;
                        if !dry_run {
                            batch.events.retain(|e| {
                                wakaclock_core::runtime::capture_allowed_at(
                                    e.occurred_at.timestamp(),
                                )
                            });
                            for event in &mut batch.events {
                                if let Some(start) = event.started_at {
                                    let state = wakaclock_core::runtime::read()?;
                                    if state.intervals.iter().any(|i| {
                                        i.component == "capture"
                                            && i.started_at < event.occurred_at.timestamp()
                                            && i.ended_at.is_none_or(|end| end > start.timestamp())
                                    }) {
                                        // End marker remains real; a tool crossing a user pause has no fully measured interval.
                                        event.started_at = None;
                                    }
                                }
                            }
                        }
                        if let Some(day) = &date {
                            batch.events.retain(|e| {
                                e.occurred_at
                                    .with_timezone(&chrono_tz::Asia::Bangkok)
                                    .date_naive()
                                    .to_string()
                                    == *day
                            });
                        } else if !dry_run {
                            let cutoff = previous
                                .capture_since
                                .unwrap_or(now - chrono::Duration::hours(24));
                            batch.events.retain(|e| e.occurred_at >= cutoff);
                        }
                        if let Some(code) = store
                            .as_ref()
                            .map(|store| {
                                commit_source_batch(
                                    store,
                                    &scope,
                                    &source,
                                    &input,
                                    &batch,
                                    date.is_none(),
                                )
                            })
                            .transpose()?
                            .flatten()
                        {
                            errors += 1;
                            parser_failure_codes.insert(code.into());
                            break;
                        }
                        // Records count once stored. A rejected batch is read again
                        // next round and must not look like progress.
                        parsed += batch.records;
                        for e in &batch.events {
                            last_event = Some(
                                last_event.map_or(e.occurred_at, |old: chrono::DateTime<Utc>| {
                                    old.max(e.occurred_at)
                                }),
                            );
                            if dry_run {
                                candidates.push(json!({"event_id":e.event_id,"revision":e.revision,"kind":e.kind,"occurred_at":e.occurred_at,"started_at":e.started_at,"provenance":e.provenance,"source_id":source}));
                            }
                        }
                        if batch.records == record_limit && !dry_run && date.is_none() {
                            unread_sources += 1;
                        }
                        previous = batch.cursor.clone();
                        if blocked.is_some() {
                            if let Some(store) = &store {
                                store.parser_failed(
                                    &scope,
                                    &source,
                                    &input.adapter,
                                    &input.surface,
                                )?;
                            }
                        }
                        if blocked.is_none() && (dry_run || date.is_some()) && batch.records == 2000
                        {
                            continue;
                        }
                    }
                    Err(code) => {
                        errors += 1;
                        parser_failure_codes.insert(code);
                        if let Some(store) = &store {
                            store.parser_failed(&scope, &source, &input.adapter, &input.surface)?;
                        }
                    }
                }
                break;
            }
            if !dry_run && date.is_none() {
                crate::native_spool::persist_checkpoint(&scan_checkpoint, &scan_identity)?;
            }
        }
        let capability = if dry_run {
            false
        } else {
            api.capture_activity_supported().await
        };
        if let Some(store) = &store {
            if capability {
                queued += handoff_pending(
                    &config,
                    &api,
                    store,
                    &scope,
                    api.capture_activity_version_supported(3).await,
                )?;
            }
        }
        if !dry_run
            && date.is_none()
            && config.api_key.is_some()
            && !crate::on_demand::editor_invocation()
            && began.elapsed() < Duration::from_secs(10)
        {
            // Retry local evidence after handoff, outside the heartbeat budgets.
            let deadline = (std::time::Instant::now() + Duration::from_millis(150))
                .min(began + Duration::from_secs(10));
            crate::producer_tool_boundary::drain_replay_bindings(&api, deadline);
            let sync_budget = Duration::from_secs(10)
                .saturating_sub(began.elapsed())
                .min(Duration::from_secs(2));
            crate::run_bounded_agent_sync(&config, &api, "antigravity", sync_budget).await;
        }
        let pending = store
            .as_ref()
            .map(|s| s.pending_count(&scope))
            .transpose()?
            .unwrap_or(0)
            .saturating_add(unread_sources);
        // The suffix tells the dashboard that this collector reports only when it runs
        // (`isOnDemandCollector`); the stage contract has no field for it.
        let build_version = format!(
            "{}-{}{}",
            env!("CARGO_PKG_VERSION"),
            env!("WAKACLOCK_GIT_SHA"),
            if on_demand { ".on-demand" } else { "" }
        );
        let context_unconfigured = context_is_unconfigured(&context);
        let stage = |name: &str, value: &Value, status: &str| {
            json!({
                "adapter_id": "all",
                "execution_surface": "unknown",
                "stage": name,
                "status": status,
                "pending": value["pending"],
                "failure_count": value["failure_count"].as_u64().unwrap_or(0),
                "last_observed_at": value["last_observed_at"],
                "oldest_pending_at": value["oldest_pending_at"],
                "error_code": value["error_code"],
                "version": build_version,
            })
        };
        let mut pipeline = Vec::new();
        if !context_unconfigured {
            pipeline.push(stage(
                "context",
                &context,
                context["status"].as_str().unwrap_or("unconfirmed"),
            ));
            pipeline.push(stage(
                "context_delivery",
                &json!({
                    "last_observed_at": context["last_observed_at"],
                    "pending": context["delivery"]["pending"],
                    "oldest_pending_at": context["delivery"]["oldest_pending_at"],
                    "error_code": context["delivery"]["error_code"],
                }),
                context["delivery"]["status"]
                    .as_str()
                    .unwrap_or("unconfirmed"),
            ));
        }
        if !dry_run
            && date.is_none()
            && !crate::on_demand::editor_only()
            && !crate::on_demand::editor_invocation()
        {
            if let Some(home) = dirs::home_dir() {
                let log = home.join(".codex/logs_2.sqlite");
                if let Some(failed) = recent_codex_hook_failures(&log, now.timestamp()) {
                    tool_boundaries["codex_hook_failures"] = json!(failed);
                }
            }
        }
        pipeline.push(tool_boundaries_stage(&tool_boundaries, now, &build_version));
        pipeline.push(stage("spool", &json!({"pending":producer_spool["pending"],"failure_count":producer_spool["failure_count"],"last_observed_at":producer_spool["last_scan_success_at"],"error_code":producer_spool["error_code"]}), producer_spool["status"].as_str().unwrap_or("unconfirmed")));
        let nothing_found = scanned == 0 && !all_switched_off;
        let settings_error = switches.is_none().then_some(SWITCHES_UNAVAILABLE);
        pipeline.push(stage("parser", &json!({"pending":pending,"failure_count":errors,"last_observed_at":if errors==0&&!nothing_found{json!(now)}else{Value::Null},"error_code":settings_error}), if errors>0{"capture_failure"}else if !nothing_found{"observed"}else{"unconfirmed"}));
        pipeline.push(stage(
            "inbox",
            &json!({"pending":broker_handoff["pending"],"last_observed_at":now}),
            if broker_handoff["status"] == "unavailable" {
                "unavailable"
            } else if broker_handoff["retained_dead_letters"]
                .as_u64()
                .is_some_and(|n| n > 0)
                || broker_handoff["dead_lettered"]
                    .as_u64()
                    .is_some_and(|n| n > 0)
            {
                "dead_letter"
            } else if broker_handoff["owner_unconfirmed"]
                .as_u64()
                .is_some_and(|n| n > 0)
            {
                "unresolved"
            } else if broker_handoff["pending"].as_u64().is_some_and(|n| n > 0) {
                "pending"
            } else {
                "observed"
            },
        ));
        if let Some(store) = &store {
            pipeline.extend(
                store
                    .pipeline_health(&scope, &build_version)?
                    .iter()
                    // An old log failure of a turned-off tool is not a current one.
                    .filter(|stage| {
                        !(stage.stage == "parser"
                            && stage.failure_count > 0
                            && switches
                                .as_ref()
                                .is_some_and(|s| s.is_off(&stage.adapter_id))
                            && !contract_stages.contains(&(
                                stage.adapter_id.clone(),
                                stage.execution_surface.clone(),
                            )))
                    })
                    .map(|stage| serde_json::to_value(stage).expect("stage metadata serializes")),
            );
        }
        if let Some(stages) = producer_spool["stages"].as_array() {
            pipeline.extend(stages.iter().cloned());
        }
        if !context_unconfigured {
            if let Some(stages) = context["stages"].as_array() {
                pipeline.extend(stages.iter().cloned());
            }
        }
        let incomplete = (!context_unconfigured
            && (context["status"] != "observed"
                || context["delivery"]["status"] != "observed"
                || context["delivery"]["pending"]
                    .as_u64()
                    .is_some_and(|n| n > 0)))
            || errors > 0
            || unread_sources > 0
            || pending > 0
            || nothing_found
            || tool_boundaries_incomplete(&tool_boundaries)
            || producer_spool["pending"].as_u64().is_some_and(|n| n > 0)
            || producer_spool["status"] == "unavailable"
            || producer_spool["status"] == "capture_failure"
            || producer_spool["pending"].is_null()
            || broker_handoff["status"] == "unavailable"
            || broker_handoff["pending"].as_u64().is_some_and(|n| n > 0)
            || broker_handoff["retained_dead_letters"]
                .as_u64()
                .is_some_and(|n| n > 0)
            || broker_handoff["owner_unconfirmed"]
                .as_u64()
                .is_some_and(|n| n > 0)
            || broker_handoff["dead_lettered"]
                .as_u64()
                .is_some_and(|n| n > 0);
        // A round that could not read the switches did not cover the logs, so gap
        // detection keeps counting from the last round that did.
        let complete_round = !repair && switches.is_some();
        let state = json!({"schema_version":2,"checked_at":now,"run_mode":run_mode,"last_round_at":if complete_round{Some(now)}else{last_round},"pid":std::process::id(),"version":env!("CARGO_PKG_VERSION"),"git_sha":env!("WAKACLOCK_GIT_SHA"),"binary_sha256":binary_hash,"scope":scope,"enabled":true,"status":if errors>0{"parser_failure"}else if nothing_found{"unavailable"}else{"fresh"},"last_scan_success_at":if errors==0&&!nothing_found{json!(now)}else{status()["last_scan_success_at"].clone()},"parser_errors":errors,"parser_failure_codes":parser_failure_codes,"pending":pending,"unread_sources":unread_sources,"scanned_sources":scanned,"parsed_records":parsed,"queued":queued,"receiver_capable":capability,"producer_spool":producer_spool,"tool_boundaries":tool_boundaries,"context":context,"pipeline":pipeline,"broker_handoff":broker_handoff,"last_event_at":last_event,"tick_elapsed_ms":began.elapsed().as_millis(),"incomplete":incomplete,"dry_run":dry_run,"candidates":if dry_run{Some(candidates)}else{None}});
        if !dry_run {
            save(&dir.join("capture-state.json"), &state)?;
            if complete_round {
                last_round = Some(now);
            }
        }
        if once || dry_run || date.is_some() {
            return Ok(state);
        }
    }
}

/// Disable only capture. Accepted inbox/queue records, IDs and schema survive.
pub fn uninstall() -> Result<Value, Box<dyn std::error::Error>> {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        return crate::runtime_service::uninstall("capture");
    }
    let dir = directory()?;
    fs::write(dir.join("capture-enabled"), "0")?;
    let uid = String::from_utf8(std::process::Command::new("id").arg("-u").output()?.stdout)?
        .trim()
        .to_owned();
    let _ = std::process::Command::new("launchctl")
        .args([
            "bootout",
            &format!("gui/{uid}/com.atoaxis.wakaclock.capture"),
        ])
        .output();
    let path = dirs::home_dir()
        .ok_or("home unavailable")?
        .join("Library/LaunchAgents/com.atoaxis.wakaclock.capture.plist");
    if path.exists() {
        fs::remove_file(path)?;
    }
    let mut state = status();
    state["enabled"] = json!(false);
    state["status"] = json!("disabled");
    state["incomplete"] = json!(true);
    state["checked_at"] = json!(Utc::now());
    save(&dir.join("capture-state.json"), &state)?;
    Ok(state)
}

pub fn install() -> Result<Value, Box<dyn std::error::Error>> {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        return crate::runtime_service::install("capture");
    }
    if !cfg!(target_os = "macos") {
        return Err("install currently supports macOS".into());
    }
    let dir = directory()?;
    fs::create_dir_all(dir.join("bin"))?;
    fs::write(dir.join("capture-enabled"), "1")?;
    let exe = dir.join("bin/wakaclock-capture");
    let temporary_path = exe.with_extension("new");
    fs::copy(std::env::current_exe()?, &temporary_path)?;
    fs::rename(temporary_path, &exe)?;
    let uid = String::from_utf8(std::process::Command::new("id").arg("-u").output()?.stdout)?
        .trim()
        .to_owned();
    let label = "com.atoaxis.wakaclock.capture";
    let _ = std::process::Command::new("launchctl")
        .args(["bootout", &format!("gui/{uid}/{label}")])
        .output();
    let escape = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let plist=format!("<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>Label</key><string>{label}</string><key>ProgramArguments</key><array><string>{}</string><string>capture</string><string>run</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>15</integer><key>EnvironmentVariables</key><dict><key>HOME</key><string>{}</string></dict></dict></plist>",escape(&exe.to_string_lossy()),escape(&dirs::home_dir().unwrap().to_string_lossy()));
    let path = dirs::home_dir()
        .unwrap()
        .join("Library/LaunchAgents")
        .join(format!("{label}.plist"));
    fs::write(&path, plist)?;
    crate::delivery_service::bootstrap_launch_agent(&uid, label, &path)?;
    Ok(json!({"installed":true}))
}

fn context_is_unconfigured(context: &Value) -> bool {
    context["error_code"].as_str() == Some("context_configuration_missing")
}

fn boundary_alerts(value: &Value) -> u64 {
    value["overdue_unpaired"]
        .as_u64()
        .unwrap_or(0)
        .saturating_add(value["codex_hook_failures"].as_u64().unwrap_or(0))
}

fn tool_boundaries_incomplete(tool_boundaries: &Value) -> bool {
    let actionable = tool_boundaries["ready"]
        .as_u64()
        .unwrap_or(0)
        .saturating_add(tool_boundaries["retry_pending"].as_u64().unwrap_or(0));
    boundary_alerts(tool_boundaries) > 0
        || tool_boundaries["status"] == "unavailable"
        || tool_boundaries["unavailable"].as_u64().unwrap_or(0) > 0
        || tool_boundaries["clock_unconfirmed"].as_u64().unwrap_or(0) > 0
        || actionable > 0
}

fn tool_boundaries_stage(
    tool_boundaries: &Value,
    now: chrono::DateTime<Utc>,
    build_version: &str,
) -> Value {
    let actionable = tool_boundaries["ready"]
        .as_u64()
        .unwrap_or(0)
        .saturating_add(tool_boundaries["retry_pending"].as_u64().unwrap_or(0));
    let unavailable = tool_boundaries["unavailable"].as_u64().unwrap_or(0);
    let clock_unconfirmed = tool_boundaries["clock_unconfirmed"].as_u64().unwrap_or(0);
    let failures = unavailable
        .saturating_add(clock_unconfirmed)
        .saturating_add(boundary_alerts(tool_boundaries));
    let status = if tool_boundaries["status"] == "unavailable" || failures > 0 {
        "capture_failure"
    } else if actionable > 0 {
        "pending"
    } else {
        "observed"
    };
    json!({
        "adapter_id": "all",
        "execution_surface": "unknown",
        "stage": "tool_boundaries",
        "status": status,
        "pending": actionable,
        "failure_count": failures,
        "last_observed_at": now,
        "oldest_pending_at": Value::Null,
        "error_code": tool_boundaries["error_code"],
        "version": build_version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use wakaclock_core::ai::activity::ActivityKind;

    #[test]
    fn hook_alerts_ignore_other_plugins_and_expire_without_inventing_events() {
        let file = std::env::temp_dir().join(format!("hook-health-{}.db", std::process::id()));
        let db = rusqlite::Connection::open(&file).unwrap();
        db.execute_batch(r#"CREATE TABLE logs(id INTEGER PRIMARY KEY, ts INTEGER, target TEXT, feedback_log_body TEXT);
            CREATE INDEX idx_logs_ts ON logs(ts);
            INSERT INTO logs VALUES (1,1000,'codex_hook_timing','source="plugin" plugin="other" status=Failed failed=true'),
            (2,1000,'codex_hook_timing','source="plugin" plugin="atoaxis-heartbeat" status=Failed failed=true');"#).unwrap();
        assert_eq!(recent_codex_hook_failures(&file, 1000), Some(1));
        assert_eq!(recent_codex_hook_failures(&file, 1301), None);
        drop(db);
        fs::remove_file(file).unwrap();
        for v in [
            json!({"overdue_unpaired":1}),
            json!({"codex_hook_failures":1}),
        ] {
            assert!(tool_boundaries_incomplete(&v));
            assert_eq!(
                tool_boundaries_stage(&v, Utc::now(), "test")["status"],
                "capture_failure"
            );
        }
    }

    #[test]
    fn boundary_retention_requires_confirmed_marker_absence() {
        let dir = std::env::temp_dir().join(format!("boundary-retention-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let marker = dir.join("preserve-tool-boundaries");
        assert!(boundary_retention_allowed(&dir));
        fs::write(&marker, []).unwrap();
        assert!(!boundary_retention_allowed(&dir));
        assert!(!boundary_retention_allowed(&marker));
        fs::remove_file(&marker).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("missing"), &marker).unwrap();
            assert!(!boundary_retention_allowed(&dir));
            fs::remove_file(&marker).unwrap();
        }
        assert!(boundary_retention_allowed(&dir));
        fs::remove_dir(dir).unwrap();
    }

    fn event(kind: ActivityKind, started: Option<chrono::DateTime<Utc>>) -> BrokerActivityEventV2 {
        BrokerActivityEventV2 {
            schema_version: 2,
            event_id: "opaque".into(),
            revision: 2,
            session_id: "session".into(),
            project_root: PathBuf::from("/workspace/project"),
            kind,
            operation_id: "operation".into(),
            occurred_at: chrono::DateTime::parse_from_rfc3339("2026-10-07T01:00:05Z")
                .unwrap()
                .with_timezone(&Utc),
            started_at: started,
            provenance: "native".into(),
            tool: Some("exec_command".into()),
            status: Some("failed".into()),
            producer_surface: "codex-desktop".into(),
            monitoring_only: false,
        }
    }

    #[test]
    fn live_conflict_leaves_cursor_and_inbox_intact_and_allows_other_sources() {
        let store = ActivityStore::open(Path::new(":memory:")).unwrap();
        let input = ActivitySource {
            adapter: "codex".into(),
            surface: "unknown".into(),
            path: PathBuf::from("synthetic.jsonl"),
            metadata_contract: false,
        };
        let original = event(ActivityKind::TaskStart, None);
        let batch = |offset, events| ActivityBatch {
            events,
            cursor: ActivityCursor {
                offset,
                ..ActivityCursor::default()
            },
            records: 1,
            contracts: Default::default(),
        };
        let initial = batch(10, vec![original.clone()]);
        assert_eq!(
            commit_source_batch(&store, "test", "conflict", &input, &initial, true).unwrap(),
            None
        );

        let mut rejected = original.clone();
        rejected.occurred_at += chrono::Duration::seconds(1);
        let mut unrelated = original.clone();
        unrelated.event_id = "independent".into();
        let conflicting = batch(20, vec![unrelated.clone(), rejected]);
        let replay_error =
            commit_source_batch(&store, "test", "conflict", &input, &conflicting, false)
                .unwrap_err();
        assert!(replay_error
            .downcast_ref::<rusqlite::Error>()
            .is_some_and(is_activity_revision_conflict));
        assert!(!store.source_failed("test", "conflict").unwrap());
        assert_eq!(
            commit_source_batch(&store, "test", "conflict", &input, &conflicting, true).unwrap(),
            Some("activity_revision_conflict")
        );
        assert!(store.source_failed("test", "conflict").unwrap());
        assert_eq!(store.cursor("test", "conflict").unwrap().offset, 10);
        assert_eq!(store.pending("test").unwrap(), vec![original]);

        let next = batch(30, vec![unrelated.clone()]);
        assert_eq!(
            commit_source_batch(&store, "test", "independent", &input, &next, true).unwrap(),
            None
        );
        assert_eq!(store.cursor("test", "independent").unwrap().offset, 30);
        assert!(store.pending("test").unwrap().contains(&unrelated));
        assert!(store.source_failed("test", "conflict").unwrap());

        let repaired = batch(20, Vec::new());
        assert_eq!(
            commit_source_batch(&store, "test", "conflict", &input, &repaired, true).unwrap(),
            None
        );
        assert_eq!(store.cursor("test", "conflict").unwrap().offset, 20);
        assert!(!store.source_failed("test", "conflict").unwrap());
    }

    #[test]
    fn markers_are_app_activity_not_fabricated_file_edits() {
        let config = Config::default();
        for kind in [
            ActivityKind::TaskStart,
            ActivityKind::TaskEnd,
            ActivityKind::ToolStart,
            ActivityKind::MessageComplete,
        ] {
            let h = heartbeat(&config, &event(kind, None), "device");
            assert_eq!(h.entity_type, EntityType::App);
            assert!(!h.is_write);
            assert_eq!(h.active_seconds, Some(0.0));
            assert!(h.activity_segments.is_empty());
            assert!(h.ai_lines_added.is_none());
            assert!(h.ai_change_id.is_none());
            assert!(h.validate().is_ok());
        }
    }
    #[test]
    fn completed_failed_tool_uses_only_its_measured_interval() {
        let start = chrono::DateTime::parse_from_rfc3339("2026-10-07T01:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut h = heartbeat(
            &Config::default(),
            &event(ActivityKind::ToolEnd, Some(start)),
            "device",
        );
        h.enforce_attribution_policy();
        assert_eq!(h.active_seconds, Some(5.0));
        assert_eq!(h.activity_segments.len(), 1);
        assert_eq!(h.activity_segments[0].source.as_deref(), Some("ai_tool_v1"));
        assert!(h.ai_lines_added.is_none());
        assert!(!h.is_write);
        assert!(h.validate().is_ok());
    }
    #[test]
    fn stopped_or_invalid_capture_cannot_keep_a_saved_complete_status() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-10-08T01:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let fresh = json!({"schema_version":2,"enabled":true,"status":"fresh",
            "checked_at":now,"last_scan_success_at":now,"pending":0,"parser_errors":0,"incomplete":false});
        assert_eq!(assess_status(fresh.clone(), now)["incomplete"], false);
        assert_eq!(
            assess_status(fresh.clone(), now + chrono::Duration::seconds(300))["incomplete"],
            false
        );
        let mut backlog = fresh.clone();
        backlog["run_mode"] = json!("on_demand");
        backlog["unread_sources"] = json!(1);
        assert_eq!(assess_status(backlog.clone(), now)["incomplete"], true);
        assert_eq!(
            assess_status(backlog, now + chrono::Duration::seconds(301))["status"],
            "stale"
        );
        let stale = assess_status(fresh.clone(), now + chrono::Duration::seconds(301));
        assert_eq!(stale["status"], "stale");
        assert_eq!(stale["incomplete"], true);
        for field in [
            "checked_at",
            "last_scan_success_at",
            "pending",
            "parser_errors",
            "schema_version",
            "enabled",
        ] {
            let mut missing = fresh.clone();
            missing.as_object_mut().unwrap().remove(field);
            assert_eq!(assess_status(missing, now)["incomplete"], true, "{field}");
        }
        let mut invalid = fresh.clone();
        invalid["checked_at"] = json!("not-a-date");
        assert_eq!(assess_status(invalid, now)["status"], "unavailable");
        let mut failure = fresh.clone();
        failure["status"] = json!("parser_failure");
        failure["parser_errors"] = json!(1);
        let failure = assess_status(failure, now + chrono::Duration::minutes(10));
        assert_eq!(
            failure["status"], "parser_failure",
            "staleness must not erase a known parser failure"
        );
        assert_eq!(failure["incomplete"], true);
        assert_eq!(assess_status(json!(null), now)["incomplete"], true);
    }

    #[test]
    fn unconfigured_team_context_and_unpaired_tool_boundaries_do_not_escalate_pipeline() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-08T16:30:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let unconfigured = json!({
            "status": "unresolved",
            "error_code": "context_configuration_missing",
            "pending": 14500
        });
        assert!(context_is_unconfigured(&unconfigured));
        let configured_error = json!({
            "status": "unresolved",
            "error_code": "context_identity_unconfirmed",
            "pending": 3
        });
        assert!(!context_is_unconfigured(&configured_error));

        let unpaired_only = json!({
            "pending": 2422,
            "ready": 0,
            "retry_pending": 0,
            "unavailable": 0,
            "clock_unconfirmed": 0
        });
        assert!(!tool_boundaries_incomplete(&unpaired_only));
        let stage = tool_boundaries_stage(&unpaired_only, now, "0.2.0-test");
        assert_eq!(stage["status"], "observed");
        assert_eq!(stage["pending"], 0);
        assert_eq!(stage["failure_count"], 0);
        assert_eq!(stage["last_observed_at"], json!(now));

        let actionable = json!({
            "pending": 10,
            "ready": 2,
            "retry_pending": 1,
            "unavailable": 0,
            "clock_unconfirmed": 0
        });
        assert!(tool_boundaries_incomplete(&actionable));
        let stage = tool_boundaries_stage(&actionable, now, "0.2.0-test");
        assert_eq!(stage["status"], "pending");
        assert_eq!(stage["pending"], 3);

        let broken = json!({
            "pending": 0,
            "ready": 0,
            "retry_pending": 0,
            "unavailable": 1,
            "clock_unconfirmed": 0
        });
        assert!(tool_boundaries_incomplete(&broken));
        let stage = tool_boundaries_stage(&broken, now, "0.2.0-test");
        assert_eq!(stage["status"], "capture_failure");
        assert_eq!(stage["failure_count"], 1);
    }
}
