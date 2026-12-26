//! CLI arguments and subcommands. Dispatch stays in the crate root.
use chrono::Utc;
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use wakaclock_core::heartbeat::ActorType;

#[derive(Parser)]
#[command(
    name = "wakaclock",
    version,
    about = "AtoAxis CLI Hub — https://www.atoaxis.com"
)]
pub(super) struct Cli {
    #[command(subcommand)]
    pub(super) command: Commands,
}

#[derive(Subcommand)]
#[allow(clippy::large_enum_variant)]
pub(super) enum Commands {
    Runtime {
        #[command(subcommand)]
        action: RuntimeAction,
    },
    /// Offline capability/scope handshake; never probes or drains the server.
    JournalScope,
    #[command(hide = true)]
    ReplayDiff,
    /// Accept metadata batches from stdin into the durable queue, with per-ID ACK.
    HeartbeatBatch,
    JournalHealth,
    /// Inspect existing handoff receipts without modifying the queue.
    JournalReceipts,
    JournalEvidence,
    MatchedAuthorship,
    Heartbeat {
        #[arg(short, long)]
        entity: String,

        #[arg(long = "type", default_value = "file")]
        entity_type: String,

        /// Force this project name, overriding repository detection.
        #[arg(long)]
        project: Option<String>,

        /// Fallback project name (e.g. the editor's workspace folder), used only when no
        /// repository or project marker identifies the entity.
        #[arg(long)]
        alternate_project: Option<String>,

        #[arg(long, default_value = "coding")]
        category: String,

        #[arg(short, long, default_value_t = false)]
        write: bool,

        #[arg(long)]
        line_number: Option<u32>,

        #[arg(long)]
        cursor_position: Option<u32>,

        #[arg(long)]
        keystrokes: Option<u32>,

        #[arg(long)]
        chars_added: Option<u32>,

        #[arg(long)]
        chars_deleted: Option<u32>,

        #[arg(long)]
        clipboard_tracking_version: Option<u8>,

        #[arg(long)]
        copy_actions: Option<u32>,

        #[arg(long)]
        paste_actions: Option<u32>,

        #[arg(long)]
        copied_chars: Option<u32>,

        #[arg(long)]
        copied_lines: Option<u32>,

        #[arg(long)]
        pasted_chars: Option<u32>,

        #[arg(long)]
        pasted_lines: Option<u32>,

        #[arg(long)]
        paste_same_file_actions: Option<u32>,

        #[arg(long)]
        paste_same_workspace_actions: Option<u32>,

        #[arg(long)]
        paste_external_or_unknown_actions: Option<u32>,

        #[arg(long)]
        active_seconds: Option<f64>,

        /// Original event time as Unix seconds. Retries must preserve this value.
        #[arg(long)]
        time: Option<f64>,

        /// Stable transport identity. Retries must reuse this value.
        #[arg(long)]
        heartbeat_id: Option<String>,

        /// JSON array of `{segment_id,start,end,source}` activity intervals.
        #[arg(long)]
        activity_segments: Option<String>,

        /// Canonical attribution state. Legacy clients may omit this and use the
        /// existing AI fields instead.
        #[arg(long)]
        actor_type: Option<ActorType>,

        /// Canonical attribution confidence in the range 0.0..=1.0.
        #[arg(long)]
        actor_confidence: Option<f32>,

        /// Identifies the caller in `user_agent`, e.g. `wakaclock-vscode/0.1.0`.
        /// Without it every heartbeat looks identical on the wire, and a stale editor
        /// build sending legacy payloads is indistinguishable from a current one — which
        /// is precisely how a two-hour timing regression stayed invisible.
        #[arg(long)]
        plugin: Option<String>,

        /// Name of the AI agent that made this edit (e.g. "claude-code", "codex",
        /// "gemini-cli") — this is legacy-compatible AI evidence. The canonical
        /// `actor_type`/`actor_confidence` fields are derived from it unless explicitly
        /// supplied and validated.
        #[arg(long)]
        ai_agent: Option<String>,

        /// Vendor/provider that supplied the AI attribution (e.g. "openai").
        #[arg(long)]
        ai_provider: Option<String>,

        /// Model supplied by the AI integration, when known.
        #[arg(long)]
        ai_model: Option<String>,

        /// Attribution source (e.g. "agent_hook", "ide_telemetry").
        #[arg(long)]
        ai_source: Option<String>,

        /// Attribution confidence (verified, correlated, inferred, unknown).
        #[arg(long)]
        ai_confidence: Option<String>,

        /// Stable id for this AI edit event; used to make retries idempotent downstream.
        #[arg(long)]
        ai_event_id: Option<String>,

        #[arg(long)]
        ai_lines_added: Option<u32>,

        #[arg(long)]
        ai_lines_deleted: Option<u32>,

        #[arg(long)]
        human_lines_added: Option<u32>,

        #[arg(long)]
        human_lines_deleted: Option<u32>,

        /// Lines whose provenance could not be proven as AI or manual.
        #[arg(long)]
        unattributed_lines_added: Option<u32>,

        #[arg(long)]
        unattributed_lines_deleted: Option<u32>,

        #[arg(long)]
        line_metric_version: Option<String>,

        #[arg(long)]
        line_measurement_status: Option<String>,

        #[arg(long)]
        line_measurement_reason: Option<String>,

        #[arg(long)]
        measurement_window_id: Option<String>,

        #[arg(long, default_value_t = false)]
        extra_heartbeats: bool,

        /// Emit a machine-readable outcome in addition to the normal text mode.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Process queued metadata and newly written AI transcripts once, then exit.
    /// This is the supported on-demand collector entry point.
    Sync {
        /// Only sync this agent (`claude-code`, `codex`, or `gemini-cli`).
        #[arg(long)]
        agent: Option<String>,
        /// Use the short hook budget; intended for native lifecycle hooks.
        #[arg(long, hide = true, default_value_t = false)]
        automatic: bool,
        /// Parse and report without contacting the server or advancing delivery state.
        #[arg(long, default_value_t = false)]
        dry_run: bool,
        /// Replay transcript bytes from the beginning while retaining event deduplication.
        #[arg(long, default_value_t = false)]
        from_start: bool,
        /// Parse one exact transcript file. Requires `--agent`.
        #[arg(long)]
        transcript: Option<PathBuf>,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Config {
        #[command(subcommand)]
        action: Option<ConfigAction>,
    },
    Status {
        /// Emit a machine-readable snapshot (build identity, CLI-path resolution,
        /// key check, queue depth) instead of the text summary.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Today {
        /// IANA timezone used for the user's calendar day (defaults to UTC).
        #[arg(long)]
        timezone: Option<String>,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Verify the configured (or WAKACLOCK_API_KEY) identity without mutating
    /// config.toml. This command always exits successfully for an HTTP outcome so
    /// editor clients can handle invalid keys and offline servers uniformly.
    Verify {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Ping presence so a coworking room shows this user as active without a dashboard
    /// tab open. Best-effort like Verify: always exits successfully for an HTTP outcome
    /// so a periodic editor call never surfaces as a process error.
    PresenceHeartbeat {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Ai {
        #[command(subcommand)]
        action: AiAction,
    },
    /// Durable queue delivery, independent of activity capture.
    Delivery {
        #[command(subcommand)]
        action: DeliveryAction,
    },
    /// The short-lived worker started by activity; exits when nothing is left.
    #[command(hide = true)]
    OnDemand {
        #[command(subcommand)]
        action: OnDemandAction,
    },
    /// Codex metadata activity collection, independent of delivery.
    Capture {
        #[command(subcommand)]
        action: CaptureAction,
    },
    Broker {
        #[command(subcommand)]
        action: BrokerAction,
    },
    Agent {
        #[command(subcommand)]
        action: AgentAction,
    },
    Repair {
        #[command(subcommand)]
        action: RepairAction,
    },
    /// planai2.md Phase 0: one command that reports where the AI-detection pipeline
    /// is actually broken — CLI identity, broker health, transcript scan lag, and
    /// the last delivery failure — instead of needing several debug logs and manual
    /// checks to find the same thing (the 2026-08-31 audit that motivated this
    /// command found a stale binary, a stopped service, and a lagging scanner this
    /// way, by hand).
    Doctor {
        #[command(subcommand)]
        target: DoctorTarget,
    },
    /// planai2.md Phase 1: the declarative AI-agent adapter registry — the single
    /// source of truth for which agents exist, how they install, and how far each
    /// is verified. Editor/CLI installers read this instead of hard-coding it.
    Adapter {
        #[command(subcommand)]
        action: AdapterAction,
    },
}

#[derive(Subcommand)]
pub(super) enum AdapterAction {
    /// List every registered adapter manifest.
    List {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum DoctorTarget {
    /// AI-detection pipeline health: CLI identity, broker, transcripts, delivery.
    Ai {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum OnDemandAction {
    Run,
    /// Reconcile local work and retry due deliveries once, even after an idle restart.
    Recover,
    /// Run one capture, usage and delivery pass owned by the editor. Never detach.
    Editor,
}

#[derive(Subcommand)]
pub(super) enum DeliveryAction {
    Run {
        #[arg(long)]
        once: bool,
        #[arg(long)]
        json: bool,
    },
    Install {
        #[arg(long)]
        recovery_probe: bool,
    },
    Status,
    Uninstall,
}

#[derive(Subcommand)]
pub(super) enum RuntimeAction {
    Status {
        #[arg(long)]
        json: bool,
    },
    Pause {
        #[arg(long, default_value = "all")]
        component: String,
        #[arg(long)]
        json: bool,
    },
    Resume {
        #[arg(long, default_value = "all")]
        component: String,
        #[arg(long)]
        json: bool,
    },
    Install {
        #[arg(long)]
        component: String,
    },
    Upgrade {
        #[arg(long)]
        component: String,
    },
    Rollback {
        #[arg(long)]
        component: String,
    },
    Uninstall {
        #[arg(long)]
        component: String,
    },
}

#[derive(Subcommand)]
pub(super) enum CaptureAction {
    Run {
        #[arg(long)]
        once: bool,
        #[arg(long)]
        dry_run: bool,
        #[arg(long)]
        date: Option<String>,
        #[arg(long)]
        transcript: Option<PathBuf>,
    },
    Status,
    Install,
    Uninstall,
}

#[derive(Subcommand)]
pub(super) enum BrokerAction {
    /// Deprecated compatibility command: remove any legacy service and run one bounded sync.
    Run {
        #[arg(long, default_value_t = 1)]
        interval_seconds: u64,
    },
    /// Deprecated compatibility command: remove the legacy service; never install one.
    Install {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Uninstall {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Start {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Stop {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Status {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Re-queue dead-letter events, or one selected event, for processing.
    Retry {
        #[arg(long)]
        event_id: Option<String>,
        #[arg(long, default_value_t = false)]
        all: bool,
    },
    /// Rotate the legacy local token; on-demand mode does not restart a service.
    RotateToken {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Submit one metadata-only VS Code workspace observation to the local broker.
    /// The JSON payload is read from stdin so no broker token is exposed to the
    /// extension process or its command line.
    #[command(name = "editor-observe")]
    EditorObserve {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Read the correlation status for a previously submitted VS Code observation.
    #[command(name = "editor-observation-status")]
    EditorObservationStatus {
        #[arg(long)]
        observation_id: String,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum RepairAction {
    /// Rebuild today's canonical interval projection without deleting raw history.
    Day {
        #[arg(long, default_value = "today")]
        date: String,
        #[arg(long)]
        timezone: Option<String>,
        #[arg(long, default_value_t = false)]
        dry_run: bool,
        #[arg(long, default_value_t = false)]
        apply: bool,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum AgentAction {
    /// Deprecated compatibility command: remove any legacy service and run one bounded sync.
    Run {
        #[arg(long, default_value_t = 5)]
        interval_seconds: u64,
    },
    /// Deprecated compatibility command: remove the legacy service; never install one.
    Install {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Uninstall {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Start {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Stop {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    Status {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum AiSourcesAction {
    /// Show each tool, whether it is read, and the local dry-run edit totals.
    List {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Stop reading this tool's local logs.
    Disable {
        agent: String,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Read this tool's local logs again, starting from now (the gap is not backfilled).
    Enable {
        agent: String,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum AiAction {
    /// Queue one metadata-only conversation anchor (a user prompt or a file read)
    /// from an agent hook: a zero-length, non-write AI heartbeat on the project
    /// root. It carries no duration of its own and never the prompt or file path.
    Anchor,
    /// Commit metadata records before returning per-ID/hash durable acknowledgements.
    ProducerBatch {
        #[arg(long, default_value_t = true)]
        json: bool,
    },
    /// Normalize provider stdin transiently and durably accept metadata markers.
    ActivityHook {
        #[arg(long)]
        adapter: String,
        #[arg(long)]
        surface: String,
        /// Stable producer observation identity for replay of metadata spools.
        #[arg(long)]
        observation_id: Option<String>,
        /// Original producer observation time, preserved through durable replay.
        #[arg(long)]
        observed_at: Option<chrono::DateTime<Utc>>,
        /// Refuse replay into a different account/origin scope.
        #[arg(long)]
        scope_id: Option<String>,
        /// Emit the provider's neutral hook response after durable acceptance.
        #[arg(long, default_value_t = false)]
        hook_output: bool,
    },
    /// Install metadata activity hooks without installing a background service.
    ActivitySetup {
        #[arg(long)]
        adapter: String,
        #[arg(long, default_value_t = false)]
        yes: bool,
        #[arg(long, default_value_t = false)]
        uninstall: bool,
        #[arg(long)]
        contract: Option<String>,
    },
    /// Report transcript discovery state for each supported agent, without reading or
    /// sending anything.
    Status {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// List the local AI tools whose logs AtoAxis reads, or turn one off or back on.
    /// Every tool is on by default; turning one off stops reading its logs entirely.
    Sources {
        #[command(subcommand)]
        action: AiSourcesAction,
    },
    /// Print the local topology identity used by remote/container collector setup.
    /// The output contains only opaque IDs; local paths and repository URLs stay
    /// local to the collector and are never included in this snapshot.
    Topology {
        #[arg(long)]
        root: Option<PathBuf>,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Print the shared editor/input/AI-evidence capability inventory. Editor
    /// names never promote a generic document change to an AI attribution.
    Capabilities {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Configure one registry-supported adapter (or detected adapters with
    /// `--all`) after explicit consent. This command never infers authorship
    /// and never overwrites an agent-owned configuration file.
    Setup {
        /// Adapter id (for example `claude-code`, `codex`, `kilo-code`, or `kimi-code-cli`).
        agent: Option<String>,
        /// Configure every supported adapter selected by the registry path.
        #[arg(long, default_value_t = false)]
        all: bool,
        /// Explicitly consent to the first local setup write.
        #[arg(long, default_value_t = false)]
        yes: bool,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Remove the CLI-owned adapter registration/consent records and legacy service
    /// registration. Agent configuration files are preserved.
    Uninstall {
        agent: Option<String>,
        #[arg(long, default_value_t = false)]
        all: bool,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Print a metadata-only integration health snapshot.  This command never
    /// attributes a heartbeat and omits transcript paths, prompts and source data.
    Doctor {
        #[arg(long, default_value_t = false)]
        json: bool,
        /// Upload the sanitized snapshot to the authenticated diagnostics endpoint.
        #[arg(long, default_value_t = false)]
        upload: bool,
    },
    /// Ingest one privacy-safe AI file-mutation event from stdin as JSON. This is the
    /// universal adapter surface for MCP/tool bridges (for example ChatGPT -> Tan) and
    /// agents that do not expose a transcript format AtoAxis can parse itself.
    Emit {
        /// Print a machine-readable delivery outcome.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Capture a metadata-only workspace fingerprint immediately before an AI shell
    /// or MCP tool runs. The snapshot is persisted in local SQLite for crash-safe retry.
    ToolBefore {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Compare the current workspace against a matching ToolBefore snapshot and emit
    /// inferred AI file events for the actual changes caused during that tool call.
    ToolAfter {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Remove a pending shell/tool snapshot after a failed or cancelled call.
    /// This never emits an edit; it only releases durable pending state.
    ToolAbort {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Record metadata-only session start/resume state for adapters that expose
    /// lifecycle hooks. This never stores prompts or model responses.
    SessionStart {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Close metadata-only session state at the adapter-reported end time.
    SessionEnd {
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Parse new events from each agent's local transcript since the last sync and
    /// send one AI-attributed heartbeat per event. There is no editor buffer to
    /// correlate against here (this reads transcripts directly, not via an IDE
    /// extension) — plan.md 8.2 requires attribution to keep working "when an agent
    /// edits files outside VS Code," which is exactly this path.
    Sync {
        /// Only sync this agent (see `wakaclock ai sources list`); default is every
        /// agent whose logs are turned on.
        #[arg(long)]
        agent: Option<String>,
        /// Parse and print what would be sent without contacting the server or
        /// advancing any cursor/delivery state.
        #[arg(long, default_value_t = false)]
        dry_run: bool,
        /// Ignore the saved parser cursor and replay the discovered transcript from
        /// byte zero. Already-delivered event IDs are still filtered, so this safely
        /// recovers from a cursor that advanced before delivery completed.
        #[arg(long, default_value_t = false)]
        from_start: bool,
        /// Parse one exact transcript file instead of whichever active session was
        /// modified most recently. Requires `--agent`; useful when multiple Codex
        /// sessions are writing concurrently.
        #[arg(long)]
        transcript: Option<PathBuf>,
    },
    /// Audit and optionally repair provider/model identity from local
    /// transcripts. Dry-run is the default and never writes local or remote
    /// state; `--apply` sends only metadata corrections for events that have
    /// a complete, trusted tuple.
    #[command(name = "repair", visible_alias = "repair-identity")]
    Repair {
        /// Restrict the report to one supported transcript adapter.
        #[arg(long)]
        agent: Option<String>,
        /// Scan one exact transcript instead of discovered sources. Requires
        /// `--agent` so the parser cannot be guessed from the file contents.
        #[arg(long)]
        transcript: Option<PathBuf>,
        /// Inclusive lower bound as RFC3339 or YYYY-MM-DD (UTC).
        #[arg(long)]
        from: Option<String>,
        /// Exclusive upper bound as RFC3339 or YYYY-MM-DD (UTC). A date-only
        /// value includes that whole calendar day.
        #[arg(long)]
        to: Option<String>,
        /// Append identity revisions on the server for matched events. The
        /// server copies measured values from the canonical row unchanged.
        #[arg(long, default_value_t = false)]
        apply: bool,
        /// Explicitly select the read-only mode (the default).
        #[arg(long, default_value_t = false)]
        dry_run: bool,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Reparse local agent transcripts and create a metadata-only historical line
    /// measurement preview. Applying corrections requires confirmation in Trust Center.
    #[command(name = "repair-measurements")]
    RepairMeasurements {
        /// First inclusive calendar date (YYYY-MM-DD).
        #[arg(long)]
        from: String,
        /// Last inclusive calendar date (YYYY-MM-DD).
        #[arg(long)]
        to: String,
        /// IANA timezone used to resolve the selected calendar dates.
        #[arg(long, default_value = "UTC")]
        timezone: String,
        /// Restrict the scan to one supported transcript adapter.
        #[arg(long)]
        agent: Option<String>,
        /// Reparse one exact transcript instead of discovered sources. Requires `--agent`.
        #[arg(long)]
        transcript: Option<PathBuf>,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub(super) enum ConfigAction {
    /// Save an API key generated from the AtoAxis dashboard into ~/.wakaclock/config.toml
    SetKey {
        /// Deprecated positional form. Prefer `--stdin` so the secret never appears
        /// in shell history or process listings.
        key: Option<String>,
        #[arg(long, default_value_t = false)]
        stdin: bool,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Save the API origin used by the CLI and event-triggered hooks.
    SetServerUrl {
        url: String,
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Remove the saved API key (heartbeats fall back to the unauthenticated user_id)
    ClearKey,
}
