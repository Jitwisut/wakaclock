//! Local AI Activity Broker contract and durable inbox.
//!
//! The broker is deliberately split into a transport-neutral core and a CLI-owned
//! runtime.  This module owns the versioned metadata-only event, validation and the
//! SQLite inbox so HTTP producers and the CLI fallback cannot disagree about identity,
//! attribution or retry state.

use crate::{
    ai::{
        event::{is_safe_event_id, opaque_file_event_id},
        is_internal_marker, normalize_agent_id, normalize_identity_model,
        normalize_identity_provider, normalize_identity_reason, normalize_identity_reference,
        normalize_identity_source, normalize_identity_status, normalize_model_id,
        normalize_provider_id, AiConfidence, AiEventSource, REASON_CONFLICTING_EVIDENCE,
        REASON_INTERNAL_MARKER,
    },
    error::AppError,
    heartbeat::{resolve_attribution, ActorType, AttributionInput},
};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub mod producer_boundary;
pub mod producer_context;

pub const BROKER_SCHEMA_VERSION: u8 = 1;
pub const MAX_EVENT_BYTES: usize = 64 * 1024;
pub const MAX_BATCH_EVENTS: usize = 500;
pub const MAX_BATCH_BYTES: usize = 2 * 1024 * 1024;
pub const BROKER_LEASE_SECONDS: i64 = 60;
pub const BROKER_MAX_ATTEMPTS: i64 = 20;
pub const BROKER_PAYLOAD_RETENTION_SECONDS: i64 = 7 * 24 * 60 * 60;
pub const BROKER_ID_RETENTION_SECONDS: i64 = 30 * 24 * 60 * 60;
pub const EDITOR_OBSERVATION_SCHEMA_VERSION: u8 = 1;
pub const EDITOR_CORRELATION_WINDOW_SECONDS: i64 = 15;
pub const EDITOR_WAIT_SECONDS: i64 = 3;
pub const MAX_EDITOR_OBSERVATION_BYTES: usize = 16 * 1024;
/// Version for the metadata-only editor sidecar. Legacy rows omitted this field and
/// remain readable as v1; new rows carry a stream identity and sequence.
pub const AI_SIDECAR_SCHEMA_VERSION: u8 = 2;
const AI_SIDECAR_STREAM_KEY: &str = "ai-events";

/// SQLite broker rows keep the public `event_id` unchanged, but the same opaque
/// tool id may be reused after an agent starts a new session.  Namespace the local
/// storage key with that session scope so one session cannot turn the other into a
/// duplicate or conflict.  A missing session keeps the legacy key for backwards
/// compatibility with rows written before session metadata existed.
pub fn scoped_storage_event_id(event_id: &str, session_id: Option<&str>) -> String {
    match session_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(session_id) => format!("{event_id}|session:{session_id}"),
        None => event_id.to_string(),
    }
}

fn matches_scoped_transcript_retry(
    conn: &Connection,
    event: &BrokerEventV1,
    storage_event_id: &str,
    scope_id: Option<&str>,
    stored_hash: &str,
    previous: Option<&BrokerEventV1>,
) -> Result<bool, AppError> {
    let Some(scope_id) = scope_id else {
        return Ok(false);
    };
    if !matches!(event.agent.as_str(), "antigravity" | "claude-code")
        || event.source != AiEventSource::Transcript
        || event.event_type != BrokerEventType::FileChange
        || event
            .session_id
            .as_deref()
            .is_none_or(|id| id.trim().is_empty())
    {
        return Ok(false);
    }

    let stored: Option<(Option<f64>, bool)> = conn
        .query_row(
            "SELECT json_extract(normalized_payload_json, '$.active_seconds'), normalized_payload_json IS NULL AND status='processed'
             FROM broker_events WHERE event_id = ?1 AND scope_id = ?2",
            params![storage_event_id, scope_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((stored_active_seconds, pruned)) = stored else {
        return Ok(false);
    };

    // A retry after the activity cursor advances can carry a different derived
    // duration. Keep the accepted row and require its hash to match every other field.
    let mut replay = event.clone();
    replay.active_seconds = if pruned {
        // A processed receipt keeps its full hash after payload expiry. Try
        // the original adjacent cursor delta only as a candidate for that hash.
        // Never store the candidate or infer equality from timestamps.
        let Some(prior) = previous.filter(|p| {
            event.agent == "claude-code"
                && p.agent == event.agent
                && p.session_id == event.session_id
                && p.source == AiEventSource::Transcript
        }) else {
            return Ok(false);
        };
        let gap = event.occurred_at.timestamp_millis() as f64 / 1000.0
            - prior.occurred_at.timestamp_millis() as f64 / 1000.0;
        if !(0.0..=crate::heartbeat::MAX_ACTIVITY_GAP_SECONDS).contains(&gap) {
            return Ok(false);
        }
        Some(gap)
    } else {
        stored_active_seconds
    };
    Ok(replay.payload_hash()? == stored_hash)
}

/// Pick the SQLite key for an incoming event while keeping the public event id
/// stable. The first event for a session keeps the legacy key; if that key is
/// already occupied by another/unknown session, the new row is namespaced. This
/// preserves old direct lookups and lets a reused id coexist with historical rows.
fn storage_event_id_for_ingest(
    conn: &Connection,
    event: &BrokerEventV1,
) -> Result<String, AppError> {
    let Some(session_id) = event
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(event.event_id.clone());
    };
    let scoped = scoped_storage_event_id(&event.event_id, Some(session_id));
    let exact_payload: Option<Option<String>> = conn
        .query_row(
            "SELECT normalized_payload_json FROM broker_events WHERE event_id = ?1",
            params![event.event_id],
            |row| {
                let payload: Option<String> = row.get(0)?;
                Ok(payload.and_then(|json| {
                    serde_json::from_str::<BrokerEventV1>(&json)
                        .ok()
                        .and_then(|existing| existing.session_id)
                }))
            },
        )
        .optional()?;
    if let Some(existing_session) = exact_payload {
        if existing_session.as_deref() == Some(session_id) {
            return Ok(event.event_id.clone());
        }
        return Ok(scoped);
    }
    let scoped_exists: bool = conn
        .query_row(
            "SELECT 1 FROM broker_events WHERE event_id = ?1",
            params![scoped],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    Ok(if scoped_exists {
        scoped
    } else {
        event.event_id.clone()
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BrokerEventType {
    FileChange,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BrokerChangeKind {
    Create,
    Modify,
    Rename,
    Delete,
}

impl BrokerChangeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Modify => "modify",
            Self::Rename => "rename",
            Self::Delete => "delete",
        }
    }

    /// planai2.md Phase 2 (p2.2): map a producer's *operation* name — the tool it
    /// used, not necessarily a change-kind noun — onto one of the four canonical
    /// change kinds. Covers the full generic-ingress vocabulary the plan lists
    /// (write, apply patch, create, move, rename, delete, replace, multi-edit,
    /// shell mutation) plus the adjective spellings `WorkspaceChangeKind::as_str`
    /// emits. Spaces and hyphens are normalised to `_`. `None` for an operation
    /// this broker does not model — the caller decides whether that is an error.
    pub fn from_tool_operation(operation: &str) -> Option<Self> {
        let normalized = operation
            .trim()
            .to_ascii_lowercase()
            .replace([' ', '-'], "_");
        match normalized.as_str() {
            "create" | "created" | "add" | "added" | "new_file" | "new" => Some(Self::Create),
            "delete" | "deleted" | "remove" | "removed" | "rm" | "unlink" => Some(Self::Delete),
            "move" | "moved" | "rename" | "renamed" | "mv" => Some(Self::Rename),
            "write" | "wrote" | "modify" | "modified" | "update" | "updated" | "edit"
            | "edited" | "replace" | "replaced" | "str_replace" | "multi_edit" | "multiedit"
            | "apply_patch" | "applypatch" | "patch" | "patched" | "shell_mutation" | "shell"
            | "exec" | "run" => Some(Self::Modify),
            _ => None,
        }
    }
}

/// planai2.md Phase 1 (decision p1.0 / D3): `BrokerEventV1.transport` stays a free
/// `Option<String>` on the wire so no existing producer breaks, but the Phase 2
/// producer-priority ordering needs a typed, ranked view of it. `priority()` is
/// lower = stronger evidence, matching planai2.md §2 "Producer priority":
/// native hook > structured MCP > completed transcript tool call > before/after
/// snapshot > filesystem/session inference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum TransportKind {
    NativePlugin,
    Mcp,
    Transcript,
    ToolSnapshot,
    Filesystem,
    Editor,
    Cli,
    Other,
}

impl TransportKind {
    /// Map the free-text `transport` string a producer sent. Unknown / absent ⇒
    /// `Other` (weakest), never a panic.
    pub fn classify(transport: Option<&str>) -> Self {
        match transport.unwrap_or("").trim().to_ascii_lowercase().as_str() {
            "native_plugin" | "native-plugin" | "plugin" | "agent_hook" | "hook" => {
                Self::NativePlugin
            }
            "mcp" | "mcp_bridge" | "tool_bridge" => Self::Mcp,
            "transcript" | "session_log" | "jsonl" => Self::Transcript,
            "tool_snapshot" | "snapshot" | "before_after" | "git_sweep" | "shell_hook" => {
                Self::ToolSnapshot
            }
            "filesystem"
            | "fs"
            | "notify"
            | "fs_observer"
            | "filesystem_observer"
            | "filesystem-observer" => Self::Filesystem,
            // A process observer only says that an agent executable was present;
            // it is not file-edit evidence and must never outrank a real edit
            // producer. Keep it at the weakest bucket until paired with another
            // signal by the correlation engine.
            "process_observer" | "process-observer" => Self::Other,
            "editor" | "vscode" | "ide" | "ide_telemetry" | "sidecar" => Self::Editor,
            "cli" | "wakaclock-cli" | "manual" => Self::Cli,
            _ => Self::Other,
        }
    }

    /// Lower = stronger evidence.
    pub fn priority(self) -> u8 {
        match self {
            Self::NativePlugin => 0,
            Self::Mcp => 1,
            Self::Transcript => 2,
            Self::ToolSnapshot => 3,
            Self::Filesystem => 4,
            Self::Editor => 4,
            Self::Cli => 5,
            Self::Other => 6,
        }
    }
}

/// Every top-level key `BrokerEventV1` accepts. The single source of truth for the
/// quarantine allow-list (kept in sync with the struct by
/// `allow_list_matches_the_struct_fields` in tests).
pub const ALLOWED_EVENT_FIELDS: &[&str] = &[
    "schema_version",
    "producer_version",
    "event_type",
    "event_id",
    "occurred_at",
    "entity",
    "project_root",
    "change_kind",
    "previous_entity",
    "agent",
    "provider",
    "model",
    "session_id",
    "turn_id",
    "identity_message_id",
    "identity_status",
    "identity_reason",
    "identity_source",
    "source",
    "confidence",
    "actor_type",
    "actor_confidence",
    "lines_added",
    "lines_deleted",
    "content_fingerprint",
    "authorship_fingerprint",
    "authorship_proof_version",
    "active_seconds",
    "transport",
    "tool",
    "tool_event_id",
    "editor",
    "producer_surface",
];

/// Field names that carry model or user content and must never reach the broker.
/// Presence of any of these in a rejected payload is reported as a distinct,
/// louder diagnostic than a plain typo'd key.
pub const FORBIDDEN_EVENT_FIELDS: &[&str] = &[
    "prompt",
    "prompts",
    "response",
    "responses",
    "completion",
    "message",
    "messages",
    "patch",
    "diff",
    "content",
    "text",
    "body",
    "source_code",
    "code",
    "clipboard",
    "terminal",
    "stdout",
    "stderr",
    "output",
    "args",
    "argv",
    "arguments",
    "command",
    "cmd",
    "env",
    "environment",
    "secret",
    "token",
    "api_key",
];

/// planai2.md Phase 1 (decision p1.0 / D2): a metadata-only diagnostic for a
/// payload that failed the strict `BrokerEventV1` parse. It reports **field names
/// only** — never a field value — so a leaked prompt, patch or secret cannot ride
/// out inside an error string.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuarantineDiagnostic {
    /// Top-level keys present in the payload that are not in the envelope allow-list.
    pub unknown_fields: Vec<String>,
    /// The subset of `unknown_fields` whose name matches known content-bearing data.
    pub forbidden_fields: Vec<String>,
    /// A human-readable summary, guaranteed to contain no field values.
    pub message: String,
}

impl QuarantineDiagnostic {
    pub fn inspect(raw: &[u8]) -> Self {
        let mut unknown = Vec::new();
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_slice::<serde_json::Value>(raw)
        {
            for key in map.keys() {
                if !ALLOWED_EVENT_FIELDS.contains(&key.as_str()) {
                    unknown.push(key.clone());
                }
            }
        }
        unknown.sort();
        unknown.dedup();
        let forbidden: Vec<String> = unknown
            .iter()
            .filter(|key| FORBIDDEN_EVENT_FIELDS.contains(&key.to_ascii_lowercase().as_str()))
            .cloned()
            .collect();
        let message = if !forbidden.is_empty() {
            format!(
                "broker event carries content-bearing field(s) that must never be sent: {}",
                forbidden.join(", ")
            )
        } else if !unknown.is_empty() {
            format!(
                "broker event has field(s) outside the metadata contract: {}",
                unknown.join(", ")
            )
        } else {
            "broker event failed strict metadata validation".to_string()
        };
        Self {
            unknown_fields: unknown,
            forbidden_fields: forbidden,
            message,
        }
    }

    pub fn carries_forbidden_content(&self) -> bool {
        !self.forbidden_fields.is_empty()
    }
}

/// Stable metadata-only ingress envelope.  The `deny_unknown_fields` contract is
/// intentional: prompts, responses, patch bodies and tool arguments must not become
/// an accidental part of the local or uploaded activity record.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct BrokerEventV1 {
    pub schema_version: u8,
    /// Version of the metadata-only producer contract used by the adapter.
    /// `None` is retained for pre-producer-v1 events so old transcript/CLI
    /// payloads remain readable; new native producers set this to `1`.
    #[serde(default)]
    pub producer_version: Option<u8>,
    pub event_type: BrokerEventType,
    pub event_id: String,
    pub occurred_at: DateTime<Utc>,
    pub entity: String,
    #[serde(default)]
    pub project_root: Option<String>,
    pub change_kind: BrokerChangeKind,
    #[serde(default)]
    pub previous_entity: Option<String>,
    pub agent: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    /// Optional turn/message grouping reference. It is metadata-only and is used
    /// to keep model evidence attached to the turn that produced the edit.
    #[serde(default)]
    pub turn_id: Option<String>,
    /// Message identifier that directly authored the tool call, when the
    /// producer can expose one. It is separate from `tool_event_id` because a
    /// message may contain several tool calls.
    #[serde(default)]
    pub identity_message_id: Option<String>,
    /// Adapter-side identity decision. `conflict` is preserved through the
    /// broker so the API cannot collapse contradictory transcript evidence into
    /// a latest-wins model label.
    #[serde(default)]
    pub identity_status: Option<String>,
    #[serde(default)]
    pub identity_reason: Option<String>,
    #[serde(default)]
    pub identity_source: Option<String>,
    pub source: AiEventSource,
    pub confidence: AiConfidence,
    #[serde(default)]
    pub actor_type: Option<ActorType>,
    #[serde(default)]
    pub actor_confidence: Option<f32>,
    #[serde(default)]
    pub lines_added: Option<u32>,
    #[serde(default)]
    pub lines_deleted: Option<u32>,
    /// Optional metadata-only content identity. Producers may omit it when they
    /// only have a diff; if both sides provide one, correlation requires equality.
    #[serde(default)]
    pub content_fingerprint: Option<String>,
    /// Post-tool content identity for Heartbeats display only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorship_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorship_proof_version: Option<u8>,
    #[serde(default)]
    pub active_seconds: Option<f64>,
    #[serde(default)]
    pub transport: Option<String>,
    #[serde(default)]
    pub tool: Option<String>,
    #[serde(default)]
    pub tool_event_id: Option<String>,
    /// Editor the producer declared itself as running inside (e.g. `vscode`), captured
    /// at hook-fire time from `WAKACLOCK_EDITOR`/`TERM_PROGRAM`. This is self-declaration
    /// carried as data across the queue boundary, not a later OS/focus guess — `None`
    /// means the producer had no editor context to declare (a headless agent host).
    #[serde(default)]
    pub editor: Option<String>,
    /// Native producer surface used only as the final editor fallback. The broker
    /// never treats this field as proof that a separate editor is open.
    #[serde(default)]
    pub producer_surface: Option<String>,
}

/// planai2.md Phase 2 (p2.1): producer priority. When several broker events are
/// believed to describe the **same** logical file change — the caller establishes
/// that from normalized entity + change kind within a bounded window — this decides
/// which one's evidence is canonical. Strongest first:
///
/// 1. transport class — native hook/plugin > structured MCP > completed transcript
///    tool call > before/after snapshot > filesystem / session inference
///    (`TransportKind::priority`)
/// 2. event source — `AgentHook` > `Mcp` > `Transcript` > `IdeTelemetry`
/// 3. self-asserted confidence — `Verified` > `Correlated` > `Inferred` > `Unknown`
/// 4. most recent `occurred_at`
///
/// It only *chooses among* evidence that was already captured — it never invents.
fn evidence_rank(event: &BrokerEventV1) -> (u8, u8, u8, i64) {
    evidence_rank_key(
        event.transport.as_deref(),
        &event.source,
        &event.confidence,
        event.occurred_at,
    )
}

/// The producer-priority rank key (planai2.md p2.1) computed from the four axes
/// directly, so a downstream layer (p6.3 dedup / canonical activity) ranks
/// evidence **the same way** instead of re-deriving the ladder. Lower tuple =
/// stronger evidence.
pub fn evidence_rank_key(
    transport: Option<&str>,
    source: &AiEventSource,
    confidence: &AiConfidence,
    occurred_at: DateTime<Utc>,
) -> (u8, u8, u8, i64) {
    let source_rank = match source {
        AiEventSource::AgentHook => 0,
        AiEventSource::Mcp => 1,
        AiEventSource::Transcript => 2,
        AiEventSource::IdeTelemetry => 3,
    };
    let confidence_rank = match confidence {
        AiConfidence::Verified => 0,
        AiConfidence::Correlated => 1,
        AiConfidence::Inferred => 2,
        AiConfidence::Unknown => 3,
    };
    (
        TransportKind::classify(transport).priority(),
        source_rank,
        confidence_rank,
        // Negated so a *newer* event compares as smaller (= stronger) on the final tie.
        -occurred_at.timestamp_millis(),
    )
}

/// True when `candidate`'s evidence is strictly stronger than `incumbent`'s, i.e.
/// it should supersede it for the same logical change.
pub fn evidence_supersedes(candidate: &BrokerEventV1, incumbent: &BrokerEventV1) -> bool {
    evidence_rank(candidate) < evidence_rank(incumbent)
}

/// The single strongest event among ones describing the same change, or `None` for
/// an empty slice.
pub fn strongest_evidence(events: &[BrokerEventV1]) -> Option<&BrokerEventV1> {
    events
        .iter()
        .min_by(|a, b| evidence_rank(a).cmp(&evidence_rank(b)))
}

impl BrokerEventV1 {
    /// The ranked producer class of this event's `transport` string (p1.0 / D3).
    pub fn transport_kind(&self) -> TransportKind {
        TransportKind::classify(self.transport.as_deref())
    }

    /// Validate and fill canonical fields before the event reaches the inbox.
    pub fn normalize(mut self) -> Result<Self, AppError> {
        if self.schema_version != BROKER_SCHEMA_VERSION {
            return Err(AppError::Validation(format!(
                "unsupported broker schema_version: {}",
                self.schema_version
            )));
        }
        if let Some(version) = self.producer_version {
            if version != crate::ai::producer::PRODUCER_CONTRACT_VERSION {
                return Err(AppError::Validation(format!(
                    "unsupported producer_version: {version}"
                )));
            }
        }
        if !matches!(self.event_type, BrokerEventType::FileChange) {
            return Err(AppError::Validation(
                "unsupported broker event_type".to_string(),
            ));
        }
        self.event_id = clean_required("event_id", self.event_id)?;
        self.agent = normalize_agent_id(&clean_required("agent", self.agent)?);
        // Normalize sentinels such as `Model not reported` and `<synthetic>` to
        // missing before the producer-level validation.  A marker is an absence
        // of evidence, not a malformed event and must not become a model label.
        let provider_marker = self.provider.as_deref().is_some_and(is_internal_marker);
        let model_marker = self.model.as_deref().is_some_and(is_internal_marker);
        self.provider = self
            .provider
            .as_deref()
            .and_then(|value| normalize_identity_provider(Some(value)))
            .map(|value| normalize_provider_id(&value))
            .transpose()
            .map_err(|error| AppError::Validation(error.to_string()))?;
        self.model = self
            .model
            .as_deref()
            .and_then(|value| normalize_identity_model(Some(value)))
            .map(|value| normalize_model_id(&value))
            .transpose()
            .map_err(|error| AppError::Validation(error.to_string()))?;
        self.identity_status = normalize_identity_status(self.identity_status.as_deref());
        self.identity_reason = normalize_identity_reason(self.identity_reason.as_deref());
        self.identity_source = normalize_identity_source(self.identity_source.as_deref());
        self.session_id = normalize_identity_reference(self.session_id.as_deref());
        self.turn_id = normalize_identity_reference(self.turn_id.as_deref());
        self.identity_message_id =
            normalize_identity_reference(self.identity_message_id.as_deref());
        self.tool_event_id = normalize_identity_reference(self.tool_event_id.as_deref());
        self.authorship_fingerprint = if self.agent == "claude-code"
            && self.source == AiEventSource::AgentHook
            && self.confidence == AiConfidence::Verified
            && self.tool_event_id.is_some()
        {
            self.authorship_fingerprint
                .as_deref()
                .and_then(|value| normalize_content_fingerprint(value).ok())
        } else {
            None
        };
        self.authorship_proof_version = self
            .authorship_proof_version
            .filter(|version| *version == 1 && self.authorship_fingerprint.is_some());
        self.producer_surface = self
            .producer_surface
            .as_deref()
            .map(normalize_producer_surface)
            .transpose()?;
        if self.identity_status.as_deref() == Some("conflict") {
            // A conflict is a first-class diagnostic state. Never let one side of
            // contradictory evidence survive normalization as the canonical tuple.
            self.provider = None;
            self.model = None;
            self.identity_reason = Some(REASON_CONFLICTING_EVIDENCE.to_string());
        } else if provider_marker || model_marker {
            self.identity_status = Some("partial".to_string());
            self.identity_reason = Some(REASON_INTERNAL_MARKER.to_string());
        }
        self.entity = normalize_absolute_path("entity", &self.entity)?;
        // Legacy adapters occasionally used `session:relative/path` as their
        // event identity.  The identity crosses the broker boundary and must be
        // opaque even when the producer predates the shared SDK.  Preserve stable
        // retry semantics by deterministically hashing the supplied identity and
        // normalized entity instead of rejecting the otherwise valid event.
        if !is_safe_event_id(&self.event_id) {
            let raw_event_id = std::mem::take(&mut self.event_id);
            self.event_id =
                crate::ai::event::opaque_file_event_id("broker-v1", &raw_event_id, &self.entity);
        }
        self.project_root = self
            .project_root
            .as_deref()
            .map(|value| normalize_absolute_path("project_root", value))
            .transpose()?;
        if let Some(root) = self.project_root.as_deref() {
            if !Path::new(&self.entity).starts_with(root) {
                return Err(AppError::Validation(
                    "entity must be inside project_root".to_string(),
                ));
            }
        }
        self.previous_entity = self
            .previous_entity
            .as_deref()
            .map(|value| normalize_absolute_path("previous_entity", value))
            .transpose()?;
        if let (Some(root), Some(previous_entity)) = (
            self.project_root.as_deref(),
            self.previous_entity.as_deref(),
        ) {
            if !Path::new(previous_entity).starts_with(root) {
                return Err(AppError::Validation(
                    "previous_entity must be inside project_root".to_string(),
                ));
            }
        }
        if matches!(self.change_kind, BrokerChangeKind::Rename) && self.previous_entity.is_none() {
            return Err(AppError::Validation(
                "rename events require previous_entity".to_string(),
            ));
        }
        if !matches!(self.change_kind, BrokerChangeKind::Rename) && self.previous_entity.is_some() {
            return Err(AppError::Validation(
                "previous_entity is only valid for rename events".to_string(),
            ));
        }
        if let Some(seconds) = self.active_seconds {
            if !seconds.is_finite() || seconds < 0.0 {
                return Err(AppError::Validation(
                    "active_seconds must be finite and non-negative".to_string(),
                ));
            }
        }
        if self.occurred_at > Utc::now() + Duration::minutes(5) {
            return Err(AppError::Validation(
                "occurred_at cannot be more than five minutes in the future".to_string(),
            ));
        }

        // Keep Phase 1's resolver as the only attribution authority. Broker events are
        // AI evidence by construction, but explicit enum fields still have to agree with
        // the source/line metadata and legacy clients must not create a second truth.
        let resolution = resolve_attribution(AttributionInput {
            explicit_actor_type: self.actor_type,
            explicit_confidence: self.actor_confidence,
            legacy_is_ai_generated: Some(true),
            ai_agent: Some(&self.agent),
            ai_source: Some(self.source.as_str()),
            ai_confidence: Some(self.confidence.as_str()),
            ai_event_id: Some(&self.event_id),
            ai_lines_added: self.lines_added,
            ai_lines_deleted: self.lines_deleted,
            ..Default::default()
        })
        .map_err(AppError::Validation)?;
        self.actor_type = Some(resolution.actor_type);
        self.actor_confidence = Some(resolution.confidence);
        Ok(self)
    }

    pub fn serialized_len(&self) -> Result<usize, AppError> {
        Ok(serde_json::to_vec(self)?.len())
    }

    pub fn payload_hash(&self) -> Result<String, AppError> {
        let bytes = serde_json::to_vec(self)?;
        Ok(Uuid::new_v5(&Uuid::NAMESPACE_OID, &bytes).to_string())
    }

    pub fn heartbeat_id(&self) -> String {
        format!("broker:{}", self.event_id)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BrokerEventStatus {
    Pending,
    Processing,
    Processed,
    Retry,
    DeadLetter,
}

impl BrokerEventStatus {
    fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "pending" => Ok(Self::Pending),
            "processing" => Ok(Self::Processing),
            "processed" => Ok(Self::Processed),
            "retry" => Ok(Self::Retry),
            "dead_letter" => Ok(Self::DeadLetter),
            other => Err(AppError::Validation(format!(
                "invalid broker event status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrokerIngestOutcome {
    Accepted,
    Duplicate,
    Conflict,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrokerRecord {
    pub event_id: String,
    pub scope_id: Option<String>,
    pub event: BrokerEventV1,
    pub status: BrokerEventStatus,
    pub attempt_count: i64,
    pub editor_wait_until: Option<i64>,
    #[serde(skip)]
    pub codex_duplicate: bool,
}

/// Pair only confirmed apply_patch response items that expose the same native
/// session and call. The Desktop file-change item ID alone cannot prove a match.
/// Reconstruct the two producers' historical IDs instead of rewriting durable IDs.
fn codex_patch_counterpart_ids(event: &BrokerEventV1) -> Vec<String> {
    let (Some(session), Some(call)) = (event.session_id.as_deref(), event.tool_event_id.as_deref())
    else {
        return Vec::new();
    };
    if event.agent != "codex"
        || event.confidence != AiConfidence::Verified
        || !is_safe_event_id(session)
        || !is_safe_event_id(call)
        || call
            .strip_prefix(session)
            .is_some_and(|suffix| suffix.starts_with(':'))
        || event.identity_status.as_deref() == Some("conflict")
    {
        return Vec::new();
    }

    let hook = match event.source {
        AiEventSource::AgentHook
            if event.tool.as_deref() == Some("apply_patch")
                && event.transport_kind() == TransportKind::NativePlugin =>
        {
            true
        }
        AiEventSource::Transcript if event.event_id.starts_with("codex-v2:") => false,
        _ => return Vec::new(),
    };
    let relative_path = event
        .project_root
        .as_ref()
        .and_then(|root| Path::new(&event.entity).strip_prefix(root).ok()?.to_str());
    // Identity includes the occurrence among all requested edits, even when
    // a partial result confirms only some of them. Bound reconstruction to
    // the broker's maximum edit batch. Unsupported spellings fail closed.
    for occurrence in 0..MAX_BATCH_EVENTS {
        let hook_id = || {
            let mut material = format!("{session}|{call}|{}", event.entity);
            if occurrence != 0 {
                material.push_str(&format!("|{occurrence}"));
            }
            let digest = format!("{:x}", Sha256::digest(material.as_bytes()));
            format!("codex-{}", &digest[..40])
        };
        let transcript_ids = || {
            let operation = if occurrence == 0 {
                call.to_string()
            } else {
                format!("{call}:{occurrence}")
            };
            std::iter::once(event.entity.as_str())
                .chain(relative_path)
                .map(move |path| opaque_file_event_id("codex-v2", &operation, path))
        };
        if hook && event.event_id == hook_id() {
            return transcript_ids().collect();
        }
        if !hook && transcript_ids().any(|id| id == event.event_id) {
            return vec![hook_id()];
        }
    }
    Vec::new()
}

fn same_codex_patch_edit(left: &BrokerEventV1, right: &BrokerEventV1) -> bool {
    fn agrees(left: Option<&str>, right: Option<&str>) -> bool {
        !matches!((left, right), (Some(left), Some(right)) if left != right)
    }

    left.agent == right.agent
        && matches!(
            (&left.source, &right.source),
            (AiEventSource::AgentHook, AiEventSource::Transcript)
                | (AiEventSource::Transcript, AiEventSource::AgentHook)
        )
        && right.confidence == AiConfidence::Verified
        && right.identity_status.as_deref() != Some("conflict")
        && (right.source != AiEventSource::AgentHook
            || (right.tool.as_deref() == Some("apply_patch")
                && right.transport_kind() == TransportKind::NativePlugin))
        && left.session_id == right.session_id
        && left.tool_event_id == right.tool_event_id
        && left.entity == right.entity
        && left.change_kind == right.change_kind
        && left.previous_entity == right.previous_entity
        && left.lines_added == right.lines_added
        && left.lines_deleted == right.lines_deleted
        && agrees(left.provider.as_deref(), right.provider.as_deref())
        && agrees(left.model.as_deref(), right.model.as_deref())
        && agrees(
            left.content_fingerprint.as_deref(),
            right.content_fingerprint.as_deref(),
        )
}

#[derive(Debug, PartialEq, Eq)]
enum CodexPatchClaim {
    Deliver,
    Wait,
    Duplicate,
}

fn codex_patch_claim(
    conn: &Connection,
    event: &BrokerEventV1,
    storage_id: &str,
    scope: Option<&str>,
    status: BrokerEventStatus,
    now: i64,
) -> Result<CodexPatchClaim, AppError> {
    let candidate_ids = codex_patch_counterpart_ids(event);
    if candidate_ids.is_empty() {
        return Ok(CodexPatchClaim::Deliver);
    }
    let mut statement = conn.prepare_cached(
        "SELECT normalized_payload_json, status, lease_until
         FROM broker_events WHERE event_id = ?1 AND scope_id IS ?2
         AND normalized_payload_json IS NOT NULL AND status != 'dead_letter'",
    )?;
    let mut result = None;
    for id in candidate_ids {
        let scoped_id = scoped_storage_event_id(&id, event.session_id.as_deref());
        let storage_ids = match scope {
            Some(scope) => vec![format!("{scoped_id}|owner:{scope}")],
            None => vec![id, scoped_id],
        };
        for candidate_id in storage_ids {
            let candidate = statement
                .query_row(params![candidate_id, scope], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                })
                .optional()?;
            let Some((payload, candidate_status, lease_until)) = candidate else {
                continue;
            };
            let candidate: BrokerEventV1 = serde_json::from_str(&payload)?;
            if !same_codex_patch_edit(event, &candidate) {
                continue;
            }
            if result.is_some() {
                // More than one stored observation claims the same other-producer
                // identity. Preserve them instead of guessing which edit won.
                return Ok(CodexPatchClaim::Deliver);
            }
            result = Some(match BrokerEventStatus::parse(&candidate_status)? {
                BrokerEventStatus::Processed => CodexPatchClaim::Duplicate,
                BrokerEventStatus::Processing
                    if lease_until.is_some_and(|lease| lease > now)
                        || status != BrokerEventStatus::Processing
                        || candidate_id.as_str() < storage_id =>
                {
                    // Recover an expired claim under the first producer's
                    // ID. Its last send may have reached the server.
                    CodexPatchClaim::Wait
                }
                BrokerEventStatus::Retry
                    if status == BrokerEventStatus::Pending
                        || (status == BrokerEventStatus::Retry
                            && candidate_id.as_str() < storage_id) =>
                {
                    CodexPatchClaim::Wait
                }
                _ => CodexPatchClaim::Deliver,
            });
        }
    }
    Ok(result.unwrap_or(CodexPatchClaim::Deliver))
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct BrokerStoreStats {
    pub pending: u64,
    pub processing: u64,
    pub processed: u64,
    pub retry: u64,
    pub dead_letter: u64,
    pub last_received_at: Option<i64>,
    pub last_processed_at: Option<i64>,
    pub last_delivery_at: Option<i64>,
    pub last_error_code: Option<String>,
    pub last_error_message: Option<String>,
}

/// Durable identity allocated for one sidecar event. The sequence is reserved in the
/// same SQLite database as the broker inbox, so a retry or broker restart cannot reset
/// the stream or assign a second sequence to the same event ID.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerSidecarCursor {
    pub stream_id: String,
    pub sequence: i64,
    pub already_written: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokerDiscovery {
    pub endpoint: String,
    pub pid: u32,
    pub schema_version: u8,
    pub started_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokerEventAck {
    pub event_id: String,
    pub status: String,
    pub actor_type: ActorType,
    pub actor_confidence: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokerBatchAck {
    pub accepted: usize,
    pub duplicate: usize,
    pub results: Vec<BrokerEventAck>,
}

/// Metadata emitted by the VS Code extension when its workspace watcher sees a
/// real file mutation. The payload intentionally contains no source, diff or
/// command output; the broker uses it only to annotate an already-proven AI event.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EditorObservationV1 {
    pub schema_version: u8,
    pub observation_id: String,
    pub editor: String,
    pub entity: String,
    pub workspace_root: String,
    pub occurred_at: DateTime<Utc>,
    pub change_kind: BrokerChangeKind,
    #[serde(default)]
    pub previous_entity: Option<String>,
    #[serde(default)]
    pub lines_added: Option<u32>,
    #[serde(default)]
    pub lines_deleted: Option<u32>,
    #[serde(default)]
    pub content_fingerprint: Option<String>,
}

impl EditorObservationV1 {
    pub fn normalize(mut self) -> Result<Self, AppError> {
        if self.schema_version != EDITOR_OBSERVATION_SCHEMA_VERSION {
            return Err(AppError::Validation(format!(
                "unsupported editor observation schema_version: {}",
                self.schema_version
            )));
        }
        self.observation_id = clean_required("observation_id", self.observation_id)?;
        if !is_safe_event_id(&self.observation_id) {
            return Err(AppError::Validation(
                "observation_id contains unsupported characters".to_string(),
            ));
        }
        self.editor = normalize_editor_id(&self.editor)?;
        self.entity = normalize_absolute_path("entity", &self.entity)?;
        self.workspace_root = normalize_absolute_path("workspace_root", &self.workspace_root)?;
        if !Path::new(&self.entity).starts_with(&self.workspace_root) {
            return Err(AppError::Validation(
                "entity must be inside workspace_root".to_string(),
            ));
        }
        self.previous_entity = self
            .previous_entity
            .as_deref()
            .map(|value| normalize_absolute_path("previous_entity", value))
            .transpose()?;
        if matches!(self.change_kind, BrokerChangeKind::Rename) {
            let Some(previous_entity) = self.previous_entity.as_deref() else {
                return Err(AppError::Validation(
                    "rename observations require previous_entity".to_string(),
                ));
            };
            if !Path::new(previous_entity).starts_with(&self.workspace_root) {
                return Err(AppError::Validation(
                    "previous_entity must be inside workspace_root".to_string(),
                ));
            }
        } else if self.previous_entity.is_some() {
            return Err(AppError::Validation(
                "previous_entity is only valid for rename observations".to_string(),
            ));
        }
        self.content_fingerprint = self
            .content_fingerprint
            .as_deref()
            .map(normalize_content_fingerprint)
            .transpose()?;
        if self.occurred_at > Utc::now() + Duration::minutes(5) {
            return Err(AppError::Validation(
                "occurred_at cannot be more than five minutes in the future".to_string(),
            ));
        }
        Ok(self)
    }
}

fn normalize_editor_id(value: &str) -> Result<String, AppError> {
    let normalized = value.trim().to_ascii_lowercase().replace([' ', '_'], "-");
    if normalized != "vscode" {
        return Err(AppError::Validation(
            "editor observation editor must be vscode".to_string(),
        ));
    }
    Ok(normalized)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct EditorObservationAck {
    pub observation_id: String,
    pub status: String,
    #[serde(default)]
    pub matched_event_id: Option<String>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditorObservationIngestOutcome {
    Accepted,
    Duplicate,
    Matched,
}

/// Small HTTP client shared by CLI producers and external integrations. Discovery is
/// file-based so a dynamic port can be used without a global port reservation.
#[derive(Clone)]
pub struct BrokerClient {
    endpoint: String,
    token: String,
    client: reqwest::Client,
}

/// planai2.md Phase 2 (p2.2): the broker token must never be logged. A manual
/// `Debug` that redacts it makes that guarantee explicit — `{:?}` on a
/// `BrokerClient` (or anything containing one) cannot print the token.
impl std::fmt::Debug for BrokerClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BrokerClient")
            .field("endpoint", &self.endpoint)
            .field("token", &"<redacted>")
            .finish()
    }
}

impl BrokerClient {
    pub fn new(endpoint: String, token: String) -> Result<Self, AppError> {
        let parsed = reqwest::Url::parse(&endpoint)
            .map_err(|error| AppError::Validation(format!("invalid broker endpoint: {error}")))?;
        if parsed.scheme() != "http"
            || !matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1"))
        {
            return Err(AppError::Validation(
                "broker endpoint must be an HTTP loopback URL".to_string(),
            ));
        }
        if token.trim().is_empty() {
            return Err(AppError::Auth("broker token is empty".to_string()));
        }
        Ok(Self {
            endpoint: endpoint.trim_end_matches('/').to_string(),
            token,
            client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_millis(750))
                .build()?,
        })
    }

    pub fn discover() -> Result<Option<Self>, AppError> {
        let discovery_path = broker_discovery_path();
        let token_path = broker_token_path();
        let Ok(discovery_json) = fs::read_to_string(&discovery_path) else {
            return Ok(None);
        };
        let Ok(discovery) = serde_json::from_str::<BrokerDiscovery>(&discovery_json) else {
            return Ok(None);
        };
        if discovery.schema_version != BROKER_SCHEMA_VERSION {
            return Ok(None);
        }
        let Ok(token) = fs::read_to_string(token_path) else {
            return Ok(None);
        };
        Ok(Some(Self::new(
            discovery.endpoint,
            token.trim().to_string(),
        )?))
    }

    pub async fn ingest(&self, event: &BrokerEventV1) -> Result<BrokerEventAck, AppError> {
        let event = event.clone().normalize()?;
        if event.serialized_len()? > MAX_EVENT_BYTES {
            return Err(AppError::Validation(format!(
                "broker event exceeds {} bytes",
                MAX_EVENT_BYTES
            )));
        }
        self.post("/v1/events", &event).await
    }

    pub async fn ingest_batch(&self, events: &[BrokerEventV1]) -> Result<BrokerBatchAck, AppError> {
        if events.is_empty() {
            return Ok(BrokerBatchAck {
                accepted: 0,
                duplicate: 0,
                results: Vec::new(),
            });
        }
        if events.len() > MAX_BATCH_EVENTS {
            return Err(AppError::Validation(format!(
                "broker batch exceeds {} events",
                MAX_BATCH_EVENTS
            )));
        }
        let mut normalized = Vec::with_capacity(events.len());
        for event in events {
            let event = event.clone().normalize()?;
            if event.serialized_len()? > MAX_EVENT_BYTES {
                return Err(AppError::Validation(format!(
                    "broker event exceeds {} bytes",
                    MAX_EVENT_BYTES
                )));
            }
            normalized.push(event);
        }
        let size = serde_json::to_vec(&normalized)?.len();
        if size > MAX_BATCH_BYTES {
            return Err(AppError::Validation(format!(
                "broker batch exceeds {} bytes",
                MAX_BATCH_BYTES
            )));
        }
        self.post("/v1/events/batch", &normalized).await
    }

    pub async fn submit_editor_observation(
        &self,
        observation: &EditorObservationV1,
    ) -> Result<EditorObservationAck, AppError> {
        let observation = observation.clone().normalize()?;
        if serde_json::to_vec(&observation)?.len() > MAX_EDITOR_OBSERVATION_BYTES {
            return Err(AppError::Validation(
                "editor observation is too large".to_string(),
            ));
        }
        self.post("/v1/editor-observations", &observation).await
    }

    pub async fn editor_observation_status(
        &self,
        observation_id: &str,
    ) -> Result<EditorObservationAck, AppError> {
        if !is_safe_event_id(observation_id) {
            return Err(AppError::Validation(
                "observation_id contains unsupported characters".to_string(),
            ));
        }
        self.get(&format!("/v1/editor-observations/{observation_id}"))
            .await
    }

    async fn post<T, R>(&self, path: &str, payload: &T) -> Result<R, AppError>
    where
        T: Serialize + ?Sized,
        R: for<'de> Deserialize<'de>,
    {
        let response = self
            .client
            .post(format!("{}{}", self.endpoint, path))
            .bearer_auth(&self.token)
            .json(payload)
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            let message = if body.trim().is_empty() {
                status
                    .canonical_reason()
                    .unwrap_or("broker request failed")
                    .to_string()
            } else {
                body.chars().take(2_048).collect()
            };
            return Err(AppError::HttpStatus {
                status: status.as_u16(),
                message,
            });
        }
        Ok(response.json::<R>().await?)
    }

    async fn get<R>(&self, path: &str) -> Result<R, AppError>
    where
        R: for<'de> Deserialize<'de>,
    {
        let response = self
            .client
            .get(format!("{}{}", self.endpoint, path))
            .bearer_auth(&self.token)
            .send()
            .await?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            let message = if body.trim().is_empty() {
                status
                    .canonical_reason()
                    .unwrap_or("broker request failed")
                    .to_string()
            } else {
                body.chars().take(2_048).collect()
            };
            return Err(AppError::HttpStatus {
                status: status.as_u16(),
                message,
            });
        }
        Ok(response.json::<R>().await?)
    }
}

pub fn broker_runtime_dir() -> PathBuf {
    dirs::home_dir()
        .expect("could not resolve home directory")
        .join(".wakaclock")
}

pub fn broker_discovery_path() -> PathBuf {
    broker_runtime_dir().join("broker.json")
}

pub fn broker_token_path() -> PathBuf {
    broker_runtime_dir().join("broker.token")
}

/// SQLite inbox used by the HTTP runtime and the service-unavailable CLI fallback.
pub struct BrokerStore {
    conn: Connection,
}

impl BrokerStore {
    pub fn open() -> Result<Self, AppError> {
        Self::open_at(&broker_db_path())
    }

    pub fn open_at(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))?;
        conn.execute_batch(
            "
            PRAGMA auto_vacuum = INCREMENTAL;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = FULL;
            CREATE TABLE IF NOT EXISTS broker_events (
                event_id TEXT PRIMARY KEY NOT NULL,
                schema_version INTEGER NOT NULL,
                normalized_payload_json TEXT,
                payload_hash TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN
                    ('pending', 'processing', 'processed', 'retry', 'dead_letter')),
                received_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                attempt_count INTEGER NOT NULL DEFAULT 0,
                next_attempt_at INTEGER NOT NULL DEFAULT 0,
                lease_until INTEGER,
                editor_wait_until INTEGER,
                processed_at INTEGER,
                last_error_code TEXT,
                last_error_message TEXT
            );
            CREATE INDEX IF NOT EXISTS broker_events_ready_idx
                ON broker_events(status, next_attempt_at, lease_until, received_at);
            CREATE INDEX IF NOT EXISTS broker_events_retention_idx
                ON broker_events(status, updated_at);
            CREATE TABLE IF NOT EXISTS broker_sidecar_state (
                stream_key TEXT PRIMARY KEY NOT NULL,
                stream_id TEXT NOT NULL,
                next_sequence INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS broker_sidecar_events (
                event_id TEXT PRIMARY KEY NOT NULL,
                stream_key TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                written_at INTEGER
            );
            CREATE UNIQUE INDEX IF NOT EXISTS broker_sidecar_events_sequence_idx
                ON broker_sidecar_events(stream_key, sequence);
            ",
        )?;
        // `event_json` was the pre-release name used by the first local broker
        // builds. Rename it in place so an upgrade never loses the durable inbox.
        let columns = conn
            .prepare("PRAGMA table_info(broker_events)")?
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        if columns.iter().any(|column| column == "event_json")
            && !columns
                .iter()
                .any(|column| column == "normalized_payload_json")
        {
            conn.execute(
                "ALTER TABLE broker_events RENAME COLUMN event_json TO normalized_payload_json",
                [],
            )?;
        }
        if !columns.iter().any(|column| column == "editor_wait_until") {
            conn.execute(
                "ALTER TABLE broker_events ADD COLUMN editor_wait_until INTEGER",
                [],
            )?;
        }
        if !columns.iter().any(|column| column == "scope_id") {
            conn.execute("ALTER TABLE broker_events ADD COLUMN scope_id TEXT", [])?;
        }
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS broker_editor_observations (
                observation_id TEXT PRIMARY KEY NOT NULL,
                editor TEXT NOT NULL,
                entity TEXT NOT NULL,
                workspace_root TEXT NOT NULL,
                occurred_at INTEGER NOT NULL,
                change_kind TEXT NOT NULL,
                previous_entity TEXT,
                lines_added INTEGER,
                lines_deleted INTEGER,
                content_fingerprint TEXT,
                received_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('pending', 'matched', 'expired')),
                matched_event_id TEXT,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS broker_editor_observations_match_idx
                ON broker_editor_observations(status, expires_at, occurred_at, entity);
            ",
        )?;
        let observation_columns: Vec<String> = conn
            .prepare("PRAGMA table_info(broker_editor_observations)")?
            .query_map([], |row| row.get(1))?
            .collect::<Result<_, _>>()?;
        if !observation_columns.iter().any(|name| name == "scope_id") {
            conn.execute(
                "ALTER TABLE broker_editor_observations ADD COLUMN scope_id TEXT",
                [],
            )?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        producer_boundary::initialize(&conn)?;
        producer_context::initialize(&conn)?;
        Ok(Self { conn })
    }

    /// Reserve the stable sidecar sequence for an event ID. The mapping is durable
    /// before the JSONL append, so a crash between those two operations leaves a gap
    /// that a retry can safely fill with the same `(stream_id, sequence)` pair.
    pub fn reserve_sidecar_cursor(
        &mut self,
        event_id: &str,
    ) -> Result<BrokerSidecarCursor, AppError> {
        self.reserve_sidecar_cursor_scoped(event_id, None)
    }

    /// Session-scoped variant used by the broker process.  Keep the public event id
    /// in the sidecar payload, but use a composite local key so a reused tool id in a
    /// different session receives its own sequence and is never hidden as a retry.
    pub fn reserve_sidecar_cursor_scoped(
        &mut self,
        event_id: &str,
        session_id: Option<&str>,
    ) -> Result<BrokerSidecarCursor, AppError> {
        if event_id.trim().is_empty() {
            return Err(AppError::Validation(
                "sidecar event_id cannot be empty".to_string(),
            ));
        }
        let storage_event_id = scoped_storage_event_id(event_id, session_id);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT OR IGNORE INTO broker_sidecar_state
             (stream_key, stream_id, next_sequence)
             VALUES (?1, ?2, 1)",
            params![AI_SIDECAR_STREAM_KEY, Uuid::new_v4().to_string()],
        )?;

        if let Some((stream_id, sequence, written_at)) = tx
            .query_row(
                "SELECT s.stream_id, e.sequence, e.written_at
                 FROM broker_sidecar_events AS e
                 JOIN broker_sidecar_state AS s ON s.stream_key = e.stream_key
                 WHERE e.stream_key = ?1 AND e.event_id = ?2",
                params![AI_SIDECAR_STREAM_KEY, storage_event_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                },
            )
            .optional()?
        {
            tx.commit()?;
            return Ok(BrokerSidecarCursor {
                stream_id,
                sequence,
                already_written: written_at.is_some(),
            });
        }

        let (stream_id, next_sequence): (String, i64) = tx.query_row(
            "SELECT stream_id, next_sequence
             FROM broker_sidecar_state WHERE stream_key = ?1",
            params![AI_SIDECAR_STREAM_KEY],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let sequence = next_sequence;
        let next = sequence
            .checked_add(1)
            .ok_or_else(|| AppError::Validation("AI sidecar sequence exhausted".to_string()))?;
        tx.execute(
            "INSERT INTO broker_sidecar_events
             (event_id, stream_key, sequence, written_at)
             VALUES (?1, ?2, ?3, NULL)",
            params![storage_event_id, AI_SIDECAR_STREAM_KEY, sequence],
        )?;
        tx.execute(
            "UPDATE broker_sidecar_state SET next_sequence = ?2 WHERE stream_key = ?1",
            params![AI_SIDECAR_STREAM_KEY, next],
        )?;
        tx.commit()?;
        Ok(BrokerSidecarCursor {
            stream_id,
            sequence,
            already_written: false,
        })
    }

    /// Mark the JSONL append complete. This is deliberately separate from reservation
    /// so a process crash before the append leaves the same sequence available for the
    /// next retry instead of allocating a second identity.
    pub fn mark_sidecar_written(&self, event_id: &str) -> Result<(), AppError> {
        self.mark_sidecar_written_scoped(event_id, None)
    }

    /// Mark a session-scoped sidecar append complete.
    pub fn mark_sidecar_written_scoped(
        &self,
        event_id: &str,
        session_id: Option<&str>,
    ) -> Result<(), AppError> {
        let storage_event_id = scoped_storage_event_id(event_id, session_id);
        self.conn.execute(
            "UPDATE broker_sidecar_events SET written_at = ?3
             WHERE stream_key = ?1 AND event_id = ?2 AND written_at IS NULL",
            params![
                AI_SIDECAR_STREAM_KEY,
                storage_event_id,
                Utc::now().timestamp()
            ],
        )?;
        Ok(())
    }

    pub fn ingest(&self, event: &BrokerEventV1) -> Result<BrokerIngestOutcome, AppError> {
        self.ingest_normalized(&event.clone().normalize()?)
    }

    pub fn ingest_normalized(
        &self,
        event: &BrokerEventV1,
    ) -> Result<BrokerIngestOutcome, AppError> {
        let size = event.serialized_len()?;
        if size > MAX_EVENT_BYTES {
            return Err(AppError::Validation(format!(
                "broker event exceeds {} bytes",
                MAX_EVENT_BYTES
            )));
        }
        let json = serde_json::to_string(&event)?;
        let hash = event.payload_hash()?;
        let now = Utc::now().timestamp();
        let storage_event_id = storage_event_id_for_ingest(&self.conn, event)?;
        let inserted = self.conn.execute(
            "INSERT INTO broker_events
             (event_id, schema_version, normalized_payload_json, payload_hash, status, received_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5)
             ON CONFLICT(event_id) DO NOTHING",
            params![storage_event_id, event.schema_version, json, hash, now],
        )?;
        if inserted > 0 {
            let _ = self.match_editor_observation_for_event(&storage_event_id, event)?;
            return Ok(BrokerIngestOutcome::Accepted);
        }

        let existing_hash: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_hash FROM broker_events WHERE event_id = ?1",
                params![storage_event_id],
                |row| row.get(0),
            )
            .optional()?;
        match existing_hash {
            Some(existing_hash) if existing_hash == hash => {
                let _ = self.match_editor_observation_for_event(&storage_event_id, event)?;
                Ok(BrokerIngestOutcome::Duplicate)
            }
            Some(_) => Ok(BrokerIngestOutcome::Conflict),
            None => Err(AppError::Conflict(
                "broker event disappeared during concurrent ingestion".to_string(),
            )),
        }
    }

    /// Ingest a batch in one transaction. Existing identical IDs are reported as
    /// duplicates; one conflicting ID aborts the entire batch so a single malformed
    /// producer retry cannot partially represent a multi-file tool call.
    pub fn ingest_batch(
        &mut self,
        events: &[BrokerEventV1],
    ) -> Result<Vec<BrokerIngestOutcome>, AppError> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        if events.len() > MAX_BATCH_EVENTS {
            return Err(AppError::Validation(format!(
                "broker batch exceeds {} events",
                MAX_BATCH_EVENTS
            )));
        }
        let mut normalized = Vec::with_capacity(events.len());
        for event in events {
            let event = event.clone().normalize()?;
            if event.serialized_len()? > MAX_EVENT_BYTES {
                return Err(AppError::Validation(format!(
                    "broker event exceeds {} bytes",
                    MAX_EVENT_BYTES
                )));
            }
            normalized.push(event);
        }
        self.ingest_normalized_batch(&normalized)
    }

    pub fn ingest_normalized_batch(
        &mut self,
        normalized: &[BrokerEventV1],
    ) -> Result<Vec<BrokerIngestOutcome>, AppError> {
        self.ingest_normalized_batch_scoped(normalized, None)
    }

    /// Scope is fixed at durable acceptance, never inferred from later configuration.
    pub fn ingest_normalized_batch_scoped(
        &mut self,
        normalized: &[BrokerEventV1],
        scope_id: Option<&str>,
    ) -> Result<Vec<BrokerIngestOutcome>, AppError> {
        if scope_id.is_some_and(|id| id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err(AppError::Validation("broker_scope_invalid".into()));
        }
        if normalized.is_empty() {
            return Ok(Vec::new());
        }
        if normalized.len() > MAX_BATCH_EVENTS {
            return Err(AppError::Validation(format!(
                "broker batch exceeds {} events",
                MAX_BATCH_EVENTS
            )));
        }
        for event in normalized {
            if event.schema_version != BROKER_SCHEMA_VERSION {
                return Err(AppError::Validation(
                    "broker batch contains an unsupported schema version".to_string(),
                ));
            }
            if event.serialized_len()? > MAX_EVENT_BYTES {
                return Err(AppError::Validation(format!(
                    "broker event exceeds {} bytes",
                    MAX_EVENT_BYTES
                )));
            }
        }
        if serde_json::to_vec(normalized)?.len() > MAX_BATCH_BYTES {
            return Err(AppError::Validation(format!(
                "broker batch exceeds {} bytes",
                MAX_BATCH_BYTES
            )));
        }

        // Serialize claim transactions so two broker workers cannot both observe the
        // same ready row before either one changes its lease. The process itself is
        // still safe to restart because the lease remains recoverable after expiry.
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut existing = Vec::with_capacity(normalized.len());
        let mut hashes = Vec::with_capacity(normalized.len());
        let mut storage_ids = Vec::with_capacity(normalized.len());
        let mut seen_hashes = HashMap::with_capacity(normalized.len());
        // `storage_event_id_for_ingest` can only inspect rows already committed
        // before this transaction. Keep the session scope chosen for events in
        // this batch as well, otherwise two new sessions reusing the same opaque
        // tool id would both tentatively select the legacy key before insertion.
        let mut storage_sessions: HashMap<String, Option<String>> =
            HashMap::with_capacity(normalized.len());
        for (index, event) in normalized.iter().enumerate() {
            let hash = event.payload_hash()?;
            let mut storage_event_id = storage_event_id_for_ingest(&tx, event)?;
            if let Some(scope) = scope_id {
                storage_event_id = format!(
                    "{}|owner:{scope}",
                    scoped_storage_event_id(&event.event_id, event.session_id.as_deref())
                );
            }
            if let Some(previous_session) = storage_sessions.get(&storage_event_id) {
                if previous_session.as_deref() != event.session_id.as_deref()
                    && event.session_id.is_some()
                {
                    // A public id has already been assigned to another session
                    // in this transaction. Namespace this event while keeping
                    // the wire-level event id unchanged.
                    storage_event_id =
                        scoped_storage_event_id(&event.event_id, event.session_id.as_deref());
                }
            }
            storage_sessions
                .entry(storage_event_id.clone())
                .or_insert_with(|| event.session_id.clone());
            if let Some(previous_hash) = seen_hashes.get(&storage_event_id) {
                if previous_hash != &hash {
                    return Err(AppError::Conflict(format!(
                        "broker batch contains conflicting payloads for event_id: {}",
                        event.event_id
                    )));
                }
                hashes.push(hash);
                storage_ids.push(storage_event_id);
                existing.push(BrokerIngestOutcome::Duplicate);
                continue;
            }
            seen_hashes.insert(storage_event_id.clone(), hash.clone());
            hashes.push(hash.clone());
            storage_ids.push(storage_event_id.clone());

            let payload_hash: Option<String> = tx
                .query_row(
                    "SELECT payload_hash FROM broker_events WHERE event_id = ?1",
                    params![storage_event_id],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(payload_hash) = payload_hash {
                if payload_hash != hash
                    && !matches_scoped_transcript_retry(
                        &tx,
                        event,
                        &storage_event_id,
                        scope_id,
                        &payload_hash,
                        index.checked_sub(1).map(|i| &normalized[i]),
                    )?
                {
                    return Err(AppError::Conflict(format!(
                        "broker event_id already exists with a different payload: {}",
                        event.event_id
                    )));
                }
                existing.push(BrokerIngestOutcome::Duplicate);
            } else {
                existing.push(BrokerIngestOutcome::Accepted);
            }
        }

        let now = Utc::now().timestamp();
        for (((event, outcome), hash), storage_event_id) in normalized
            .iter()
            .zip(existing.iter())
            .zip(hashes.iter())
            .zip(storage_ids.iter())
        {
            if *outcome != BrokerIngestOutcome::Accepted {
                continue;
            }
            let json = serde_json::to_string(event)?;
            tx.execute(
                "INSERT INTO broker_events
                 (event_id, schema_version, normalized_payload_json, payload_hash, status, received_at, updated_at, scope_id)
                 VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?5, ?6)",
                params![storage_event_id, event.schema_version, json, hash, now, scope_id],
            )?;
        }
        tx.commit()?;
        for ((event, outcome), storage_event_id) in normalized
            .iter()
            .zip(existing.iter())
            .zip(storage_ids.iter())
        {
            if *outcome == BrokerIngestOutcome::Accepted
                || *outcome == BrokerIngestOutcome::Duplicate
            {
                let _ = self.match_editor_observation_for_event(storage_event_id, event)?;
            }
        }
        Ok(existing)
    }

    /// Persist one VS Code observation and immediately correlate it with any
    /// unprocessed AI event already in the inbox. The returned status is safe for
    /// the extension to poll and contains only identifiers/timestamps.
    pub fn ingest_editor_observation(
        &self,
        observation: &EditorObservationV1,
    ) -> Result<(EditorObservationIngestOutcome, EditorObservationAck), AppError> {
        self.ingest_editor_observation_scoped(observation, None)
    }

    pub fn ingest_editor_observation_scoped(
        &self,
        observation: &EditorObservationV1,
        scope_id: Option<&str>,
    ) -> Result<(EditorObservationIngestOutcome, EditorObservationAck), AppError> {
        if scope_id.is_some_and(|id| id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Err(AppError::Validation("editor owner scope invalid".into()));
        }
        let observation = observation.clone().normalize()?;
        if serde_json::to_vec(&observation)?.len() > MAX_EDITOR_OBSERVATION_BYTES {
            return Err(AppError::Validation(
                "editor observation is too large".to_string(),
            ));
        }
        let now = Utc::now().timestamp();
        let expires_at = observation
            .occurred_at
            .timestamp()
            .saturating_add(EDITOR_CORRELATION_WINDOW_SECONDS);
        let existing = self.load_editor_observation(&observation.observation_id)?;
        if let Some(existing) = existing {
            if existing.scope_id.as_deref() != scope_id {
                return Err(AppError::Conflict("editor ownership differs".into()));
            }
            if existing.observation != observation {
                return Err(AppError::Conflict(
                    "editor observation_id already exists with a different payload".to_string(),
                ));
            }
            let _ = self.match_pending_observation(&observation.observation_id, now)?;
            let ack = self
                .editor_observation_status(&observation.observation_id)?
                .ok_or_else(|| AppError::Conflict("editor observation disappeared".to_string()))?;
            let outcome = if ack.status == "matched" {
                EditorObservationIngestOutcome::Matched
            } else {
                EditorObservationIngestOutcome::Duplicate
            };
            return Ok((outcome, ack));
        }

        self.conn.execute(
            "INSERT INTO broker_editor_observations
             (observation_id, editor, entity, workspace_root, occurred_at, change_kind,
              previous_entity, lines_added, lines_deleted, content_fingerprint,
              received_at, expires_at, status, matched_event_id, updated_at, scope_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', NULL, ?11, ?13)",
            params![
                observation.observation_id,
                observation.editor,
                observation.entity,
                observation.workspace_root,
                observation.occurred_at.timestamp_millis(),
                observation.change_kind.as_str(),
                observation.previous_entity,
                observation.lines_added,
                observation.lines_deleted,
                observation.content_fingerprint,
                now,
                expires_at,
                scope_id,
            ],
        )?;

        let _ = self.match_pending_observation(&observation.observation_id, now)?;
        let ack = self
            .editor_observation_status(&observation.observation_id)?
            .ok_or_else(|| AppError::Conflict("editor observation disappeared".to_string()))?;
        let outcome = if ack.status == "matched" {
            EditorObservationIngestOutcome::Matched
        } else {
            EditorObservationIngestOutcome::Accepted
        };
        Ok((outcome, ack))
    }

    pub fn editor_observation_status_scoped(
        &self,
        observation_id: &str,
        scopes: &[String],
    ) -> Result<Option<EditorObservationAck>, AppError> {
        if !self
            .load_editor_observation(observation_id)?
            .and_then(|value| value.scope_id)
            .is_some_and(|scope| scopes.contains(&scope))
        {
            return Ok(None);
        }
        self.editor_observation_status(observation_id)
    }

    pub fn editor_observation_status(
        &self,
        observation_id: &str,
    ) -> Result<Option<EditorObservationAck>, AppError> {
        let now = Utc::now().timestamp();
        let Some(stored) = self.load_editor_observation(observation_id)? else {
            return Ok(None);
        };
        if stored.status == "pending" && stored.expires_at <= now {
            self.conn.execute(
                "UPDATE broker_editor_observations SET status = 'expired', updated_at = ?2
                 WHERE observation_id = ?1 AND status = 'pending'",
                params![observation_id, now],
            )?;
            return Ok(Some(EditorObservationAck {
                observation_id: observation_id.to_string(),
                status: "expired".to_string(),
                matched_event_id: None,
                expires_at: stored.expires_at,
            }));
        }
        let matched_event_id = stored.matched_event_id.as_deref().and_then(|storage_id| {
            self.conn
                .query_row(
                    "SELECT normalized_payload_json FROM broker_events WHERE event_id = ?1",
                    params![storage_id],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()
                .ok()
                .flatten()
                .flatten()
                .and_then(|json| serde_json::from_str::<BrokerEventV1>(&json).ok())
                .map(|event| event.event_id)
                .or_else(|| storage_id.split("|session:").next().map(str::to_string))
        });
        Ok(Some(EditorObservationAck {
            observation_id: observation_id.to_string(),
            status: stored.status,
            matched_event_id,
            expires_at: stored.expires_at,
        }))
    }

    /// Match a claimed AI event against pending editor observations. A match is
    /// durable before the caller sends the heartbeat, so a restart cannot make a
    /// later retry lose the editor label.
    pub fn match_editor_observation_for_event(
        &self,
        storage_event_id: &str,
        event: &BrokerEventV1,
    ) -> Result<Option<String>, AppError> {
        if event
            .editor
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        {
            return Ok(event.editor.clone());
        }
        if let Some(existing) = self
            .conn
            .query_row(
                "SELECT editor FROM broker_editor_observations
                 WHERE matched_event_id = ?1 AND status = 'matched' LIMIT 1",
                params![storage_event_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(Some(existing));
        }
        let now = Utc::now().timestamp();
        let event_scope: Option<String> = self.conn.query_row(
            "SELECT scope_id FROM broker_events WHERE event_id=?1",
            params![storage_event_id],
            |row| row.get(0),
        )?;
        let candidates = self.pending_observations(now)?;
        let matches: Vec<&StoredEditorObservation> = candidates
            .iter()
            .filter(|candidate| {
                candidate.scope_id == event_scope
                    && observation_matches_event(&candidate.observation, event)
            })
            .collect();
        if matches.len() != 1 {
            return Ok(None);
        }
        let observation = matches[0];
        self.link_editor_observation(&observation.observation.observation_id, storage_event_id)?;
        Ok(Some(observation.observation.editor.clone()))
    }

    pub fn defer_for_editor(
        &self,
        storage_event_id: &str,
        attempt_count: i64,
        wait_until: i64,
    ) -> Result<bool, AppError> {
        let now = Utc::now().timestamp();
        let changed = self.conn.execute(
            "UPDATE broker_events SET status = 'pending', attempt_count = CASE
                 WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
                 next_attempt_at = ?3, editor_wait_until = ?3,
                 lease_until = NULL, updated_at = ?4
             WHERE event_id = ?1 AND status = 'processing' AND attempt_count = ?2",
            params![storage_event_id, attempt_count, wait_until, now],
        )?;
        Ok(changed > 0)
    }

    fn match_pending_observation(
        &self,
        observation_id: &str,
        now: i64,
    ) -> Result<Option<String>, AppError> {
        let Some(stored) = self.load_editor_observation(observation_id)? else {
            return Ok(None);
        };
        if stored.status != "pending" || stored.expires_at <= now {
            if stored.status == "pending" && stored.expires_at <= now {
                self.conn.execute(
                    "UPDATE broker_editor_observations SET status = 'expired', updated_at = ?2
                     WHERE observation_id = ?1 AND status = 'pending'",
                    params![observation_id, now],
                )?;
            }
            return Ok(None);
        }
        let mut statement = self.conn.prepare(
            "SELECT event_id, normalized_payload_json FROM broker_events
             WHERE normalized_payload_json IS NOT NULL
               AND scope_id IS ?1 AND status IN ('pending', 'retry', 'processing')",
        )?;
        let mut matches = Vec::new();
        for row in statement.query_map(params![stored.scope_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })? {
            let (storage_event_id, json) = row?;
            let Ok(event) = serde_json::from_str::<BrokerEventV1>(&json) else {
                continue;
            };
            if observation_matches_event(&stored.observation, &event) {
                matches.push((storage_event_id, event));
            }
        }
        drop(statement);
        if matches.len() != 1 {
            return Ok(None);
        }
        let (storage_event_id, _) = matches.remove(0);
        self.link_editor_observation(observation_id, &storage_event_id)?;
        Ok(Some(storage_event_id))
    }

    fn load_editor_observation(
        &self,
        observation_id: &str,
    ) -> Result<Option<StoredEditorObservation>, AppError> {
        self.conn
            .query_row(
                "SELECT observation_id, editor, entity, workspace_root, occurred_at,
                        change_kind, previous_entity, lines_added, lines_deleted,
                        content_fingerprint, expires_at, status, matched_event_id, scope_id
                 FROM broker_editor_observations WHERE observation_id = ?1",
                params![observation_id],
                |row| {
                    let change_kind = parse_change_kind(&row.get::<_, String>(5)?)?;
                    Ok(StoredEditorObservation {
                        scope_id: row.get(13)?,
                        observation: EditorObservationV1 {
                            schema_version: EDITOR_OBSERVATION_SCHEMA_VERSION,
                            observation_id: row.get(0)?,
                            editor: row.get(1)?,
                            entity: row.get(2)?,
                            workspace_root: row.get(3)?,
                            occurred_at: DateTime::from_timestamp_millis(row.get(4)?)
                                .ok_or_else(|| rusqlite::Error::InvalidQuery)?,
                            change_kind,
                            previous_entity: row.get(6)?,
                            lines_added: row.get(7)?,
                            lines_deleted: row.get(8)?,
                            content_fingerprint: row.get(9)?,
                        },
                        expires_at: row.get(10)?,
                        status: row.get(11)?,
                        matched_event_id: row.get(12)?,
                    })
                },
            )
            .optional()
            .map_err(AppError::from)
    }

    fn pending_observations(&self, now: i64) -> Result<Vec<StoredEditorObservation>, AppError> {
        let mut statement = self.conn.prepare(
            "SELECT observation_id FROM broker_editor_observations
             WHERE status = 'pending' AND expires_at > ?1",
        )?;
        let ids = statement
            .query_map(params![now], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(statement);
        ids.into_iter()
            .map(|id| {
                self.load_editor_observation(&id)?
                    .ok_or_else(|| AppError::Conflict("editor observation disappeared".to_string()))
            })
            .collect()
    }

    fn link_editor_observation(
        &self,
        observation_id: &str,
        storage_event_id: &str,
    ) -> Result<(), AppError> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE broker_editor_observations SET status = 'matched', matched_event_id = ?2,
             updated_at = ?3 WHERE observation_id = ?1 AND status = 'pending'",
            params![observation_id, storage_event_id, now],
        )?;
        self.conn.execute(
            "UPDATE broker_events SET next_attempt_at = 0, editor_wait_until = NULL,
             updated_at = ?2 WHERE event_id = ?1 AND status IN ('pending', 'retry')",
            params![storage_event_id, now],
        )?;
        Ok(())
    }

    /// Claim a bounded batch. Expired processing leases are recoverable after a crash.
    pub fn claim_ready(&mut self, limit: usize) -> Result<Vec<BrokerRecord>, AppError> {
        self.claim_ready_scoped(limit, None)
    }

    /// Legacy callers see legacy rows only. Authenticated workers supply verified
    /// scopes; unbound historical rows stay parked rather than changing owners.
    pub fn claim_ready_scoped(
        &mut self,
        limit: usize,
        scopes: Option<&[String]>,
    ) -> Result<Vec<BrokerRecord>, AppError> {
        let scope_json = scopes.map(serde_json::to_string).transpose()?;
        let now = Utc::now().timestamp();
        let limit = limit.clamp(1, MAX_BATCH_EVENTS);
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut statement = tx.prepare(
            "SELECT event_id, normalized_payload_json, status, attempt_count,
                    editor_wait_until, scope_id
             FROM broker_events
             WHERE normalized_payload_json IS NOT NULL
             AND ((?3 IS NULL AND scope_id IS NULL) OR scope_id IN (SELECT value FROM json_each(?3))) AND (
                   (status IN ('pending', 'retry') AND next_attempt_at <= ?1)
                OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?1)
             )
             ORDER BY received_at ASC LIMIT ?2",
        )?;
        type ClaimedRow = (String, String, String, i64, Option<i64>, Option<String>);
        let rows: Vec<ClaimedRow> = statement
            .query_map(params![now, limit as i64, scope_json], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })?
            .collect::<Result<_, _>>()?;
        drop(statement);

        let mut records = Vec::with_capacity(rows.len());
        for (
            event_id,
            normalized_payload_json,
            status,
            attempt_count,
            editor_wait_until,
            scope_id,
        ) in rows
        {
            let event: BrokerEventV1 = serde_json::from_str(&normalized_payload_json)?;
            let status = BrokerEventStatus::parse(&status)?;
            let codex_claim =
                codex_patch_claim(&tx, &event, &event_id, scope_id.as_deref(), status, now)?;
            if codex_claim == CodexPatchClaim::Wait {
                continue;
            }
            let next_attempt = attempt_count + 1;
            let changed = tx.execute(
                "UPDATE broker_events SET status = 'processing', attempt_count = ?2,
                 lease_until = ?3, updated_at = ?4 WHERE event_id = ?1 AND (
                    (status IN ('pending', 'retry') AND next_attempt_at <= ?5)
                    OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until <= ?5)
                 )",
                params![event_id, next_attempt, now + BROKER_LEASE_SECONDS, now, now],
            )?;
            if changed == 0 {
                continue;
            }
            records.push(BrokerRecord {
                event_id,
                scope_id,
                event,
                status,
                attempt_count: next_attempt,
                editor_wait_until,
                codex_duplicate: codex_claim == CodexPatchClaim::Duplicate,
            });
        }
        tx.commit()?;
        Ok(records)
    }

    pub fn mark_processed(&self, event_id: &str) -> Result<(), AppError> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE broker_events SET status = 'processed', processed_at = ?2,
             updated_at = ?2, lease_until = NULL, editor_wait_until = NULL,
             last_error_code = NULL,
             last_error_message = NULL WHERE event_id = ?1",
            params![event_id, now],
        )?;
        Ok(())
    }

    /// Mark only the lease generation that actually processed the event. If a
    /// previous worker wakes up after its lease expired, it must not overwrite the
    /// state written by the worker that reclaimed the row.
    pub fn mark_processed_for_attempt(
        &self,
        event_id: &str,
        attempt_count: i64,
    ) -> Result<bool, AppError> {
        let now = Utc::now().timestamp();
        let changed = self.conn.execute(
            "UPDATE broker_events SET status = 'processed', processed_at = ?3,
             updated_at = ?3, lease_until = NULL, editor_wait_until = NULL,
             last_error_code = NULL,
             last_error_message = NULL WHERE event_id = ?1 AND status = 'processing'
             AND attempt_count = ?2",
            params![event_id, attempt_count, now],
        )?;
        Ok(changed > 0)
    }

    pub fn mark_retry(
        &self,
        event_id: &str,
        attempt_count: i64,
        code: &str,
        message: &str,
    ) -> Result<BrokerEventStatus, AppError> {
        let now = Utc::now().timestamp();
        let terminal = attempt_count >= BROKER_MAX_ATTEMPTS;
        let status = if terminal { "dead_letter" } else { "retry" };
        let backoff = retry_backoff_seconds(attempt_count);
        self.conn.execute(
            "UPDATE broker_events SET status = ?2, updated_at = ?3,
             next_attempt_at = ?4, lease_until = NULL,
             last_error_code = ?5, last_error_message = ?6 WHERE event_id = ?1",
            params![
                event_id,
                status,
                now,
                now + backoff,
                code,
                sanitize_error_message(message),
            ],
        )?;
        BrokerEventStatus::parse(status)
    }

    /// Lease-aware retry variant. `None` means another worker already reclaimed
    /// the event, so the stale worker must not change its status.
    pub fn mark_retry_for_attempt(
        &self,
        event_id: &str,
        attempt_count: i64,
        code: &str,
        message: &str,
    ) -> Result<Option<BrokerEventStatus>, AppError> {
        let now = Utc::now().timestamp();
        let terminal = attempt_count >= BROKER_MAX_ATTEMPTS;
        let status = if terminal { "dead_letter" } else { "retry" };
        let backoff = retry_backoff_seconds(attempt_count);
        let changed = self.conn.execute(
            "UPDATE broker_events SET status = ?2, updated_at = ?3,
             next_attempt_at = ?4, lease_until = NULL,
             last_error_code = ?5, last_error_message = ?6 WHERE event_id = ?1
             AND status = 'processing' AND attempt_count = ?7",
            params![
                event_id,
                status,
                now,
                now + backoff,
                code,
                sanitize_error_message(message),
                attempt_count,
            ],
        )?;
        if changed == 0 {
            Ok(None)
        } else {
            Ok(Some(BrokerEventStatus::parse(status)?))
        }
    }

    pub fn retry_dead_letters(&self, event_id: Option<&str>) -> Result<usize, AppError> {
        let now = Utc::now().timestamp();
        let changed = if let Some(event_id) = event_id {
            self.conn.execute(
                "UPDATE broker_events SET status = 'pending', attempt_count = 0,
                 next_attempt_at = 0, lease_until = NULL, updated_at = ?2
                 WHERE event_id = ?1 AND status = 'dead_letter'",
                params![event_id, now],
            )?
        } else {
            self.conn.execute(
                "UPDATE broker_events SET status = 'pending', attempt_count = 0,
                 next_attempt_at = 0, lease_until = NULL, updated_at = ?1
                 WHERE status = 'dead_letter'",
                params![now],
            )?
        };
        Ok(changed)
    }

    pub fn stats(&self) -> Result<BrokerStoreStats, AppError> {
        let mut stats = BrokerStoreStats::default();
        let mut statement = self
            .conn
            .prepare("SELECT status, COUNT(*) FROM broker_events GROUP BY status")?;
        for row in statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?))
        })? {
            let (status, count) = row?;
            match status.as_str() {
                "pending" => stats.pending = count,
                "processing" => stats.processing = count,
                "processed" => stats.processed = count,
                "retry" => stats.retry = count,
                "dead_letter" => stats.dead_letter = count,
                _ => {}
            }
        }
        stats.last_received_at =
            self.conn
                .query_row("SELECT MAX(received_at) FROM broker_events", [], |row| {
                    row.get(0)
                })?;
        stats.last_processed_at =
            self.conn
                .query_row("SELECT MAX(processed_at) FROM broker_events", [], |row| {
                    row.get(0)
                })?;
        // A broker event only becomes `processed` after its heartbeat was sent or
        // durably placed in the outbound queue, so this is the delivery watermark.
        stats.last_delivery_at = stats.last_processed_at;
        let last_error: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT last_error_code, last_error_message FROM broker_events
                 WHERE last_error_code IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((code, message)) = last_error {
            stats.last_error_code = Some(code);
            stats.last_error_message = Some(sanitize_error_message(&message));
        }
        Ok(stats)
    }

    /// Pending data outside verified ownership remains parked, never assigned by PID/path.
    pub fn handoff_health(&self, scopes: &[String]) -> Result<(u64, u64, u64), AppError> {
        let mut statement=self.conn.prepare("SELECT scope_id, status, count(*) FROM broker_events WHERE status IN ('pending','retry','processing','dead_letter') GROUP BY scope_id,status")?;
        let mut pending = 0;
        let mut dead = 0;
        let mut unconfirmed = 0;
        for row in statement.query_map([], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, u64>(2)?,
            ))
        })? {
            let (scope, status, count) = row?;
            match scope {
                None => unconfirmed += count,
                Some(scope) if scopes.contains(&scope) => {
                    if status == "dead_letter" {
                        dead += count;
                    } else {
                        pending += count;
                    }
                }
                _ => {}
            }
        }
        Ok((pending, dead, unconfirmed))
    }

    /// Only processed data expires automatically; unresolved dead letters retain
    /// their payload until an explicit recovery disposition is recorded.
    pub fn compact(&self) -> Result<(), AppError> {
        let now = Utc::now().timestamp();
        self.conn.execute(
            "UPDATE broker_events SET normalized_payload_json = NULL
             WHERE status = 'processed' AND updated_at < ?1 AND normalized_payload_json IS NOT NULL",
            params![now - BROKER_PAYLOAD_RETENTION_SECONDS],
        )?;
        self.conn.execute(
            "DELETE FROM broker_events WHERE updated_at < ?1
             AND status = 'processed'",
            params![now - BROKER_ID_RETENTION_SECONDS],
        )?;
        Ok(())
    }

    pub fn db_path() -> PathBuf {
        broker_db_path()
    }
}

struct StoredEditorObservation {
    scope_id: Option<String>,
    observation: EditorObservationV1,
    expires_at: i64,
    status: String,
    matched_event_id: Option<String>,
}

fn parse_change_kind(value: &str) -> Result<BrokerChangeKind, rusqlite::Error> {
    match value {
        "create" => Ok(BrokerChangeKind::Create),
        "modify" => Ok(BrokerChangeKind::Modify),
        "rename" => Ok(BrokerChangeKind::Rename),
        "delete" => Ok(BrokerChangeKind::Delete),
        _ => Err(rusqlite::Error::InvalidQuery),
    }
}

fn observation_matches_event(observation: &EditorObservationV1, event: &BrokerEventV1) -> bool {
    if event
        .editor
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
    {
        return false;
    }
    if observation.entity != event.entity
        || !Path::new(&event.entity).starts_with(&observation.workspace_root)
    {
        return false;
    }
    if event
        .project_root
        .as_deref()
        .is_some_and(|root| root != observation.workspace_root)
    {
        return false;
    }
    if observation.change_kind != event.change_kind {
        return false;
    }
    if observation.previous_entity.as_deref() != event.previous_entity.as_deref() {
        return false;
    }
    if let (Some(observed), Some(ai)) = (observation.lines_added, event.lines_added) {
        if observed != ai {
            return false;
        }
    }
    if let (Some(observed), Some(ai)) = (observation.lines_deleted, event.lines_deleted) {
        if observed != ai {
            return false;
        }
    }
    if let (Some(observed), Some(ai)) = (
        observation.content_fingerprint.as_deref(),
        event.content_fingerprint.as_deref(),
    ) {
        if observed != ai {
            return false;
        }
    }
    let event_ms = event.occurred_at.timestamp_millis();
    let observation_ms = observation.occurred_at.timestamp_millis();
    (event_ms - observation_ms).abs() <= EDITOR_CORRELATION_WINDOW_SECONDS * 1_000
}

fn clean_required(name: &str, value: String) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!("{name} must not be empty")));
    }
    Ok(trimmed.to_string())
}

fn normalize_producer_surface(value: &str) -> Result<String, AppError> {
    let normalized = value.trim().to_ascii_lowercase().replace([' ', '_'], "-");
    if normalized.is_empty()
        || normalized.len() > 64
        || !normalized
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.')
    {
        return Err(AppError::Validation(
            "producer_surface must be a short metadata label".to_string(),
        ));
    }
    Ok(normalized)
}

fn normalize_content_fingerprint(value: &str) -> Result<String, AppError> {
    let value = value.trim();
    let valid = value.len() == "sha256:".len() + 64
        && value.starts_with("sha256:")
        && value["sha256:".len()..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        return Err(AppError::Validation(
            "content_fingerprint must be a sha256 hex fingerprint".to_string(),
        ));
    }
    Ok(value.to_ascii_lowercase())
}

fn normalize_absolute_path(name: &str, value: &str) -> Result<String, AppError> {
    let value = value.trim();
    let path = Path::new(value);
    if value.is_empty() || !path.is_absolute() {
        return Err(AppError::Validation(format!(
            "{name} must be an absolute path"
        )));
    }
    Ok(crate::ai::path::to_comparable_string(path))
}

fn retry_backoff_seconds(attempt_count: i64) -> i64 {
    match attempt_count {
        0 | 1 => 5,
        2 => 15,
        3 => 60,
        4 => 300,
        5 => 900,
        6 => 1_800,
        _ => 3_600,
    }
}

fn truncate_error(message: &str) -> String {
    message.chars().take(2_048).collect()
}

fn sanitize_error_message(message: &str) -> String {
    let lower = message.to_ascii_lowercase();
    if message.contains('/')
        || message.contains('\\')
        || [
            "prompt",
            "response",
            "patch",
            "content",
            "source text",
            "command arguments",
        ]
        .iter()
        .any(|secret| lower.contains(secret))
    {
        return "broker processing failed; inspect broker logs for a sanitized error code"
            .to_string();
    }
    truncate_error(message)
}

fn broker_db_path() -> PathBuf {
    broker_runtime_dir().join("broker.db")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    fn codex_patch_pair(occurrence: usize) -> (BrokerEventV1, BrokerEventV1) {
        // These fixtures mirror the installed shell hook and CodexParser's
        // native custom_tool_call_output path, using the same file and call.
        let mut material = "codex-session|call-patch|/repo/src/lib.rs".to_string();
        let mut operation = "call-patch".to_string();
        if occurrence != 0 {
            material.push_str(&format!("|{occurrence}"));
            operation.push_str(&format!(":{occurrence}"));
        }
        let digest = format!("{:x}", Sha256::digest(material.as_bytes()));
        let mut hook = sample_event(&format!("codex-{}", &digest[..40]));
        hook.agent = "codex".into();
        hook.entity = "/repo/src/lib.rs".into();
        hook.project_root = Some("/repo".into());
        hook.session_id = Some("codex-session".into());
        hook.tool_event_id = Some("call-patch".into());
        hook.source = AiEventSource::AgentHook;
        hook.confidence = AiConfidence::Verified;
        hook.transport = Some("native_plugin".into());
        hook.tool = Some("apply_patch".into());
        let mut transcript = hook.clone();
        transcript.event_id = opaque_file_event_id("codex-v2", &operation, "src/lib.rs");
        transcript.source = AiEventSource::Transcript;
        transcript.transport = None;
        transcript.tool = None;
        (hook, transcript)
    }

    #[test]
    fn codex_patch_claim_deduplicates_both_arrival_orders_and_preserves_occurrences() {
        for hook_first in [true, false] {
            let mut first_worker = BrokerStore::open_at(Path::new(":memory:")).unwrap();
            let (hook, transcript) = codex_patch_pair(0);
            let (later_hook, later_transcript) = codex_patch_pair(1);
            let (first, second) = if hook_first {
                (hook, transcript)
            } else {
                (transcript, hook)
            };
            let (later_first, later_second) = if hook_first {
                (later_hook, later_transcript)
            } else {
                (later_transcript, later_hook)
            };
            let scope = "a".repeat(64);
            let scopes = [scope.clone()];
            first_worker
                .ingest_normalized_batch_scoped(&[first, later_first], Some(&scope))
                .unwrap();
            let first_batch = first_worker.claim_ready_scoped(2, Some(&scopes)).unwrap();
            assert_eq!(first_batch.len(), 2);
            assert!(first_batch.iter().all(|record| !record.codex_duplicate));
            first_worker
                .ingest_normalized_batch_scoped(&[second.clone(), later_second], Some(&scope))
                .unwrap();
            assert!(first_worker
                .claim_ready_scoped(2, Some(&scopes))
                .unwrap()
                .is_empty());
            for record in first_batch {
                assert!(first_worker
                    .mark_processed_for_attempt(&record.event_id, record.attempt_count)
                    .unwrap());
            }
            let duplicate_batch = first_worker.claim_ready_scoped(2, Some(&scopes)).unwrap();
            assert_eq!(duplicate_batch.len(), 2);
            assert!(duplicate_batch.iter().all(|record| record.codex_duplicate));

            // The same event ID with a different payload still conflicts.
            let mut conflicting_retry = second;
            conflicting_retry.lines_added = Some(99);
            assert!(matches!(
                first_worker.ingest_normalized_batch_scoped(&[conflicting_retry], Some(&scope)),
                Err(AppError::Conflict(_))
            ));
        }
    }

    #[test]
    fn codex_patch_claim_requires_matching_edit_evidence_and_owner_scope() {
        let (hook, transcript) = codex_patch_pair(0);
        let mut wrong_session = transcript.clone();
        wrong_session.session_id = Some("some-other-session".into());
        let mut missing_call = transcript.clone();
        missing_call.tool_event_id = None;
        let mut mismatch = transcript.clone();
        mismatch.lines_added = Some(99);
        let mut desktop_item = transcript.clone();
        desktop_item.tool_event_id = Some("codex-session:item-id".into());
        desktop_item.event_id =
            opaque_file_event_id("codex-v2", "codex-session:item-id", "src/lib.rs");
        let (_, other_occurrence) = codex_patch_pair(1);
        let scope = "a".repeat(64);
        let other_scope = "b".repeat(64);
        for (candidate, candidate_scope) in [
            (wrong_session, &scope),
            (missing_call, &scope),
            (mismatch, &scope),
            (desktop_item, &scope),
            (other_occurrence, &scope),
            (transcript, &other_scope),
        ] {
            let mut store = BrokerStore::open_at(Path::new(":memory:")).unwrap();
            store
                .ingest_normalized_batch_scoped(std::slice::from_ref(&hook), Some(&scope))
                .unwrap();
            let first = store
                .claim_ready_scoped(1, Some(std::slice::from_ref(&scope)))
                .unwrap()
                .remove(0);
            store.mark_processed(&first.event_id).unwrap();
            store
                .ingest_normalized_batch_scoped(&[candidate], Some(candidate_scope))
                .unwrap();
            let claimed = store
                .claim_ready_scoped(1, Some(std::slice::from_ref(candidate_scope)))
                .unwrap();
            assert_eq!(claimed.len(), 1);
            assert!(!claimed[0].codex_duplicate);
        }
    }

    #[test]
    fn codex_patch_claim_falls_back_after_the_first_observation_dead_letters() {
        let mut store = BrokerStore::open_at(Path::new(":memory:")).unwrap();
        let (hook, transcript) = codex_patch_pair(0);
        store.ingest_batch(&[hook]).unwrap();
        let first = store.claim_ready(1).unwrap().remove(0);
        store.ingest_batch(&[transcript]).unwrap();
        assert!(store.claim_ready(1).unwrap().is_empty());
        store
            .conn
            .execute(
                "UPDATE broker_events SET lease_until = 0 WHERE event_id = ?1",
                [&first.event_id],
            )
            .unwrap();
        let recovered = store.claim_ready(2).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].event_id, first.event_id);
        assert_eq!(
            store
                .mark_retry_for_attempt(
                    &first.event_id,
                    recovered[0].attempt_count,
                    "delivery",
                    "retry"
                )
                .unwrap(),
            Some(BrokerEventStatus::Retry)
        );
        assert!(store.claim_ready(1).unwrap().is_empty());
        store
            .conn
            .execute(
                "UPDATE broker_events SET status = 'dead_letter' WHERE event_id = ?1",
                [&first.event_id],
            )
            .unwrap();
        let recovered = store.claim_ready(1).unwrap();
        assert_eq!(recovered.len(), 1);
        assert!(!recovered[0].codex_duplicate);
    }

    fn sample_event(id: &str) -> BrokerEventV1 {
        BrokerEventV1 {
            schema_version: BROKER_SCHEMA_VERSION,
            producer_version: Some(crate::ai::producer::PRODUCER_CONTRACT_VERSION),
            event_type: BrokerEventType::FileChange,
            event_id: id.to_string(),
            occurred_at: Utc::now(),
            entity: "/workspace/src/lib.rs".to_string(),
            project_root: Some("/workspace".to_string()),
            change_kind: BrokerChangeKind::Modify,
            previous_entity: None,
            agent: "Codex CLI".to_string(),
            provider: Some("openai".to_string()),
            model: None,
            session_id: Some("session-1".to_string()),
            turn_id: None,
            identity_message_id: None,
            identity_status: None,
            identity_reason: None,
            identity_source: None,
            source: AiEventSource::AgentHook,
            confidence: AiConfidence::Verified,
            actor_type: None,
            actor_confidence: None,
            lines_added: Some(2),
            lines_deleted: Some(1),
            content_fingerprint: None,
            authorship_fingerprint: None,
            authorship_proof_version: None,
            active_seconds: Some(1.0),
            transport: Some("shell_hook".to_string()),
            tool: Some("apply_patch".to_string()),
            tool_event_id: Some("tool-1".to_string()),
            editor: None,
            producer_surface: None,
        }
    }

    fn temp_db(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("wakaclock-broker-{name}-{nonce}.db"))
    }

    fn sample_observation(id: &str, occurred_at: DateTime<Utc>) -> EditorObservationV1 {
        EditorObservationV1 {
            schema_version: EDITOR_OBSERVATION_SCHEMA_VERSION,
            observation_id: id.to_string(),
            editor: "vscode".to_string(),
            entity: "/workspace/src/lib.rs".to_string(),
            workspace_root: "/workspace".to_string(),
            occurred_at,
            change_kind: BrokerChangeKind::Modify,
            previous_entity: None,
            lines_added: Some(2),
            lines_deleted: Some(1),
            content_fingerprint: None,
        }
    }

    #[test]
    fn compaction_preserves_unresolved_dead_letter_payload_for_recovery() {
        let path = temp_db("dead-letter-retention");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let event = sample_event("old-dead-letter").normalize().unwrap();
        store
            .ingest_normalized_batch(std::slice::from_ref(&event))
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE broker_events SET status='dead_letter', updated_at=?1",
                params![Utc::now().timestamp() - 90 * 86400],
            )
            .unwrap();
        store.compact().unwrap();
        assert_eq!(store.stats().unwrap().dead_letter, 1);
        assert_eq!(store.retry_dead_letters(None).unwrap(), 1);
        let rows = store.claim_ready(1).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            serde_json::to_value(&rows[0].event).unwrap(),
            serde_json::to_value(&event).unwrap()
        );
        let _ = fs::remove_file(path);
    }

    #[test]
    fn normalizes_paths_agent_and_verified_actor() {
        let event = sample_event("event-1").normalize().unwrap();
        assert_eq!(event.agent, "codex");
        assert_eq!(event.actor_type, Some(ActorType::AiVerified));
        assert_eq!(event.actor_confidence, Some(1.0));
        assert!(event.entity.starts_with('/'));
    }

    #[test]
    fn legacy_path_bearing_event_ids_are_rewritten_to_opaque_ids() {
        let event = sample_event("session-1:src/lib.rs:1").normalize().unwrap();
        assert!(event.event_id.starts_with("broker-v1:"));
        assert!(!event.event_id.contains("src/lib.rs"));
    }

    #[test]
    fn free_form_event_ids_are_rewritten_before_persistence() {
        let event = sample_event("prompt: run this secret command")
            .normalize()
            .unwrap();
        assert!(is_safe_event_id(&event.event_id));
        assert!(!event.event_id.contains("secret"));
    }

    #[test]
    fn normalizes_provider_and_model_without_changing_client_identity() {
        let mut event = sample_event("provider-model");
        event.agent = "Kilo Code".to_string();
        event.provider = Some("DeepSeek API".to_string());
        event.model = Some("deepseek-v4-pro".to_string());
        let event = event.normalize().unwrap();
        assert_eq!(event.agent, "kilo-code");
        assert_eq!(event.provider.as_deref(), Some("deepseek"));
        assert_eq!(event.model.as_deref(), Some("deepseek-v4-pro"));
    }

    #[test]
    fn broker_drops_internal_model_markers_and_keeps_the_reason() {
        let mut event = sample_event("internal-model-marker");
        event.model = Some("<synthetic>".to_string());

        let event = event.normalize().unwrap();

        assert_eq!(event.model, None);
        assert_eq!(event.identity_status.as_deref(), Some("partial"));
        assert_eq!(
            event.identity_reason.as_deref(),
            Some(REASON_INTERNAL_MARKER)
        );
    }

    #[test]
    fn full_envelope_round_trips_through_json() {
        // planai2.md p1.1: every field the plan's target evidence JSON names must
        // survive a serialize → deserialize round trip unchanged.
        let event = sample_event("round-trip");
        assert_eq!(
            event.producer_version,
            Some(crate::ai::producer::PRODUCER_CONTRACT_VERSION)
        );
        let json = serde_json::to_string(&event).unwrap();
        let back: BrokerEventV1 = serde_json::from_str(&json).unwrap();
        assert_eq!(event, back);
        // The plan's named fields are all present on the wire.
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        for key in [
            "schema_version",
            "producer_version",
            "event_type",
            "event_id",
            "occurred_at",
            "entity",
            "project_root",
            "change_kind",
            "agent",
            "provider",
            "model",
            "session_id",
            "tool_event_id",
            "source",
            "transport",
            "confidence",
            "lines_added",
            "lines_deleted",
        ] {
            assert!(value.get(key).is_some(), "missing envelope key {key}");
        }
    }

    #[test]
    fn a_minimal_old_shape_envelope_still_parses() {
        // An older producer that predates the optional fields sends only the
        // required ones; `#[serde(default)]` must fill the rest.
        let value = serde_json::json!({
            "schema_version": 1,
            "event_type": "file_change",
            "event_id": "old-shape",
            "occurred_at": Utc::now(),
            "entity": "/workspace/src/lib.rs",
            "change_kind": "modify",
            "agent": "codex",
            "source": "agent_hook",
            "confidence": "verified"
        });
        let event: BrokerEventV1 = serde_json::from_value(value).unwrap();
        assert_eq!(event.project_root, None);
        assert_eq!(event.producer_version, None);
        assert_eq!(event.transport, None);
        assert_eq!(event.tool_event_id, None);
        assert_eq!(event.lines_added, None);
        assert!(event.normalize().is_ok());
    }

    #[test]
    fn a_wrong_schema_version_is_rejected_by_normalize() {
        let mut event = sample_event("bad-version");
        event.schema_version = BROKER_SCHEMA_VERSION + 1;
        assert!(event.normalize().is_err());
    }

    #[test]
    fn an_unknown_producer_contract_version_is_rejected() {
        let mut event = sample_event("bad-producer-version");
        event.producer_version = Some(crate::ai::producer::PRODUCER_CONTRACT_VERSION + 1);
        let error = event
            .normalize()
            .expect_err("unknown producer version must fail");
        assert!(error.to_string().contains("producer_version"));
    }

    #[test]
    fn transport_kind_ranks_producers_by_evidence_strength() {
        assert_eq!(
            TransportKind::classify(Some("native_plugin")),
            TransportKind::NativePlugin
        );
        assert_eq!(TransportKind::classify(Some("MCP")), TransportKind::Mcp);
        assert_eq!(
            TransportKind::classify(Some("fs_observer")),
            TransportKind::Filesystem
        );
        assert_eq!(
            TransportKind::classify(Some("filesystem_observer")),
            TransportKind::Filesystem
        );
        assert_eq!(
            TransportKind::classify(Some("ide_telemetry")),
            TransportKind::Editor
        );
        assert_eq!(
            TransportKind::classify(Some("process_observer")),
            TransportKind::Other
        );
        assert_eq!(
            TransportKind::classify(Some("shell_hook")),
            TransportKind::ToolSnapshot
        );
        assert_eq!(TransportKind::classify(None), TransportKind::Other);
        assert_eq!(
            TransportKind::classify(Some("something-new")),
            TransportKind::Other
        );
        // A native hook outranks (lower priority number than) a filesystem event.
        assert!(TransportKind::NativePlugin.priority() < TransportKind::Filesystem.priority());
        assert!(TransportKind::Mcp.priority() < TransportKind::Transcript.priority());
        assert_eq!(
            sample_event("t").transport_kind(),
            TransportKind::ToolSnapshot // sample uses "shell_hook", now ranked with tool snapshots
        );
    }

    fn evidence(
        id: &str,
        transport: &str,
        source: AiEventSource,
        confidence: AiConfidence,
        at: DateTime<Utc>,
    ) -> BrokerEventV1 {
        BrokerEventV1 {
            transport: Some(transport.to_string()),
            source,
            confidence,
            occurred_at: at,
            ..sample_event(id)
        }
    }

    #[test]
    fn strongest_evidence_follows_the_producer_priority_order() {
        // planai2.md p2.1: native hook > MCP > transcript > snapshot > filesystem.
        let now = Utc::now();
        let hook = evidence(
            "hook",
            "native_plugin",
            AiEventSource::AgentHook,
            AiConfidence::Verified,
            now,
        );
        let mcp = evidence(
            "mcp",
            "mcp",
            AiEventSource::Mcp,
            AiConfidence::Verified,
            now,
        );
        let transcript = evidence(
            "transcript",
            "transcript",
            AiEventSource::Transcript,
            AiConfidence::Verified,
            now,
        );
        let snapshot = evidence(
            "snap",
            "tool_snapshot",
            AiEventSource::Transcript,
            AiConfidence::Inferred,
            now,
        );
        let fs = evidence(
            "fs",
            "filesystem",
            AiEventSource::IdeTelemetry,
            AiConfidence::Unknown,
            now,
        );

        // Any mix — the highest-priority producer always wins.
        assert_eq!(
            strongest_evidence(&[
                fs.clone(),
                transcript.clone(),
                hook.clone(),
                snapshot.clone()
            ])
            .unwrap()
            .event_id,
            "hook"
        );
        assert_eq!(
            strongest_evidence(&[
                fs.clone(),
                snapshot.clone(),
                transcript.clone(),
                mcp.clone()
            ])
            .unwrap()
            .event_id,
            "mcp"
        );
        assert_eq!(
            strongest_evidence(&[fs.clone(), snapshot.clone()])
                .unwrap()
                .event_id,
            "snap"
        );
        assert_eq!(strongest_evidence(&[]), None);

        // Supersession is the pairwise form of the same rule.
        assert!(evidence_supersedes(&hook, &transcript));
        assert!(evidence_supersedes(&transcript, &fs));
        assert!(!evidence_supersedes(&fs, &hook));
    }

    #[test]
    fn from_tool_operation_covers_the_full_ingress_vocabulary() {
        use BrokerChangeKind::*;
        let cases = [
            ("write", Modify),
            ("apply patch", Modify),
            ("apply_patch", Modify),
            ("replace", Modify),
            ("multi-edit", Modify),
            ("multi_edit", Modify),
            ("shell mutation", Modify),
            ("str_replace", Modify),
            ("modified", Modify),
            ("create", Create),
            ("created", Create),
            ("add", Create),
            ("move", Rename),
            ("rename", Rename),
            ("renamed", Rename),
            ("delete", Delete),
            ("removed", Delete),
        ];
        for (operation, expected) in cases {
            assert_eq!(
                BrokerChangeKind::from_tool_operation(operation),
                Some(expected),
                "operation {operation:?}"
            );
        }
        assert_eq!(BrokerChangeKind::from_tool_operation("teleport"), None);
    }

    #[test]
    fn broker_client_debug_redacts_the_token() {
        let client = BrokerClient::new(
            "http://127.0.0.1:9/".to_string(),
            "super-secret-broker-token".to_string(),
        )
        .unwrap();
        let rendered = format!("{client:?}");
        assert!(rendered.contains("<redacted>"));
        assert!(
            !rendered.contains("super-secret-broker-token"),
            "Debug leaked the broker token: {rendered}"
        );
    }

    #[test]
    fn evidence_ties_break_toward_the_more_recent_event() {
        let older = evidence(
            "old",
            "native_plugin",
            AiEventSource::AgentHook,
            AiConfidence::Verified,
            Utc::now() - Duration::seconds(30),
        );
        let newer = evidence(
            "new",
            "native_plugin",
            AiEventSource::AgentHook,
            AiConfidence::Verified,
            Utc::now(),
        );
        assert_eq!(
            strongest_evidence(&[older.clone(), newer.clone()])
                .unwrap()
                .event_id,
            "new"
        );
        assert!(evidence_supersedes(&newer, &older));
    }

    #[test]
    fn scoped_inbox_survives_restart_without_cross_account_claims() {
        let path = temp_db("scoped-inbox");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let event = sample_event("scope-fixture");
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(std::slice::from_ref(&event), Some(&a))
                .unwrap(),
            vec![BrokerIngestOutcome::Accepted]
        );
        drop(store);
        let mut store = BrokerStore::open_at(&path).unwrap();
        assert!(store
            .claim_ready_scoped(100, Some(std::slice::from_ref(&b)))
            .unwrap()
            .is_empty());
        assert!(store.claim_ready(100).unwrap().is_empty());
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(std::slice::from_ref(&event), Some(&a))
                .unwrap(),
            vec![BrokerIngestOutcome::Duplicate]
        );
        let mut conflict = event.clone();
        conflict.lines_added = Some(99);
        assert!(store
            .ingest_normalized_batch_scoped(&[conflict], Some(&a))
            .is_err());
        assert_eq!(
            store
                .claim_ready_scoped(100, Some(std::slice::from_ref(&a)))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(&[event], Some(&b))
                .unwrap(),
            vec![BrokerIngestOutcome::Accepted]
        );
        assert_eq!(store.claim_ready_scoped(100, Some(&[b])).unwrap().len(), 1);
    }

    #[test]
    fn allow_list_matches_the_struct_fields() {
        // If a field is added to BrokerEventV1, ALLOWED_EVENT_FIELDS must gain it
        // too or the quarantine diagnostic will wrongly flag it as unknown.
        let mut event = sample_event("x");
        event.authorship_fingerprint = Some(format!("sha256:{}", "a".repeat(64)));
        event.authorship_proof_version = Some(1);
        let value = serde_json::to_value(event).unwrap();
        let keys: std::collections::BTreeSet<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let allowed: std::collections::BTreeSet<&str> =
            ALLOWED_EVENT_FIELDS.iter().copied().collect();
        assert_eq!(
            keys, allowed,
            "ALLOWED_EVENT_FIELDS is out of sync with BrokerEventV1"
        );
    }

    #[test]
    fn editor_evidence_cannot_be_read_or_matched_across_owner_scopes() {
        let path = temp_db("editor-owner-scope");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let at = Utc::now();
        let observation = sample_observation("private-observation", at);
        store
            .ingest_editor_observation_scoped(&observation, Some(&a))
            .unwrap();
        let mut event = sample_event("foreign-same-file");
        event.occurred_at = at;
        store
            .ingest_normalized_batch_scoped(&[event.clone()], Some(&b))
            .unwrap();
        let claimed = store
            .claim_ready_scoped(1, Some(std::slice::from_ref(&b)))
            .unwrap();
        assert!(store
            .match_editor_observation_for_event(&claimed[0].event_id, &event)
            .unwrap()
            .is_none());
        assert!(store
            .editor_observation_status_scoped("private-observation", std::slice::from_ref(&b))
            .unwrap()
            .is_none());
        assert_eq!(
            store
                .editor_observation_status_scoped("private-observation", std::slice::from_ref(&a))
                .unwrap()
                .unwrap()
                .status,
            "pending"
        );
        event.event_id = "owned-same-file".into();
        store
            .ingest_normalized_batch_scoped(&[event], Some(&a))
            .unwrap();
        assert_eq!(
            store
                .editor_observation_status_scoped("private-observation", &[a])
                .unwrap()
                .unwrap()
                .status,
            "matched"
        );
    }

    #[test]
    fn editor_observation_first_matches_one_pending_ai_event() {
        let path = temp_db("editor-observation-first");
        let occurred_at = Utc::now();
        let store = BrokerStore::open_at(&path).unwrap();
        let observation = sample_observation("observation-first", occurred_at);
        let (_, pending) = store.ingest_editor_observation(&observation).unwrap();
        assert_eq!(pending.status, "pending");

        let mut event = sample_event("ai-after-observation");
        event.occurred_at = occurred_at;
        assert_eq!(store.ingest(&event).unwrap(), BrokerIngestOutcome::Accepted);

        let status = store
            .editor_observation_status("observation-first")
            .unwrap()
            .unwrap();
        assert_eq!(status.status, "matched");
        assert_eq!(
            status.matched_event_id.as_deref(),
            Some("ai-after-observation")
        );
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn ai_event_first_waits_without_incrementing_retry_and_is_woken_by_observation() {
        let path = temp_db("ai-event-first");
        let occurred_at = Utc::now();
        let mut store = BrokerStore::open_at(&path).unwrap();
        let mut event = sample_event("ai-before-observation");
        event.occurred_at = occurred_at;
        assert_eq!(store.ingest(&event).unwrap(), BrokerIngestOutcome::Accepted);

        let mut claimed = store.claim_ready(1).unwrap();
        assert_eq!(claimed.len(), 1);
        let attempt_count = claimed.remove(0).attempt_count;
        let wait_until = Utc::now().timestamp() + EDITOR_WAIT_SECONDS;
        assert!(store
            .defer_for_editor("ai-before-observation", attempt_count, wait_until)
            .unwrap());

        let observation = sample_observation("observation-after", occurred_at);
        let (_, status) = store.ingest_editor_observation(&observation).unwrap();
        assert_eq!(status.status, "matched");

        let mut reopened = BrokerStore::open_at(&path).unwrap();
        let claimed_again = reopened.claim_ready(1).unwrap();
        assert_eq!(claimed_again.len(), 1);
        assert_eq!(claimed_again[0].attempt_count, attempt_count);
        assert_eq!(claimed_again[0].editor_wait_until, None);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn editor_observation_requires_exact_workspace_and_rejects_ambiguous_candidates() {
        let path = temp_db("editor-observation-ambiguity");
        let occurred_at = Utc::now();
        let store = BrokerStore::open_at(&path).unwrap();

        let mut wrong_workspace = sample_observation("wrong-workspace", occurred_at);
        wrong_workspace.workspace_root = "/other-workspace".to_string();
        wrong_workspace.entity = "/other-workspace/src/lib.rs".to_string();
        store.ingest_editor_observation(&wrong_workspace).unwrap();
        let mut mismatched_event = sample_event("workspace-mismatch");
        mismatched_event.entity = "/workspace/src/lib.rs".to_string();
        mismatched_event.project_root = Some("/workspace".to_string());
        mismatched_event.occurred_at = occurred_at;
        assert_eq!(
            store.ingest(&mismatched_event).unwrap(),
            BrokerIngestOutcome::Accepted
        );
        assert_eq!(
            store
                .editor_observation_status("wrong-workspace")
                .unwrap()
                .unwrap()
                .status,
            "pending"
        );

        let mut first = sample_observation("ambiguous-one", occurred_at);
        first.entity = "/workspace/src/ambiguous.rs".to_string();
        let mut second = first.clone();
        second.observation_id = "ambiguous-two".to_string();
        store.ingest_editor_observation(&first).unwrap();
        store.ingest_editor_observation(&second).unwrap();
        let mut ambiguous_event = sample_event("ambiguous-event");
        ambiguous_event.entity = "/workspace/src/ambiguous.rs".to_string();
        ambiguous_event.occurred_at = occurred_at;
        assert_eq!(
            store.ingest(&ambiguous_event).unwrap(),
            BrokerIngestOutcome::Accepted
        );
        for id in ["ambiguous-one", "ambiguous-two"] {
            assert_eq!(
                store.editor_observation_status(id).unwrap().unwrap().status,
                "pending"
            );
        }
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn editor_correlation_compares_fingerprint_when_both_sides_provide_one() {
        let path = temp_db("editor-observation-fingerprint");
        let occurred_at = Utc::now();
        let fingerprint = format!("sha256:{}", "a".repeat(64));
        let store = BrokerStore::open_at(&path).unwrap();
        let mut observation = sample_observation("fingerprint-observation", occurred_at);
        observation.content_fingerprint = Some(fingerprint.clone());
        store.ingest_editor_observation(&observation).unwrap();

        let mut event = sample_event("fingerprint-event");
        event.occurred_at = occurred_at;
        event.content_fingerprint = Some(format!("sha256:{}", "b".repeat(64)));
        assert_eq!(store.ingest(&event).unwrap(), BrokerIngestOutcome::Accepted);
        assert_eq!(
            store
                .editor_observation_status("fingerprint-observation")
                .unwrap()
                .unwrap()
                .status,
            "pending"
        );

        let raw_event: String = store
            .conn
            .query_row(
                "SELECT normalized_payload_json FROM broker_events WHERE event_id = 'fingerprint-event'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!raw_event.contains("unified_diff"));
        assert!(!raw_event.contains("source code"));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn quarantine_diagnostic_names_a_prompt_field_but_never_its_value() {
        // planai2.md p1.2: a payload smuggling a prompt is quarantined, and the
        // diagnostic contains the field NAME but none of the prompt TEXT.
        let secret = "how do I exfiltrate the database";
        let raw = serde_json::json!({
            "schema_version": 1,
            "event_type": "file_change",
            "event_id": "e",
            "occurred_at": "2026-08-31T00:00:00Z",
            "entity": "/w/x.rs",
            "change_kind": "modify",
            "agent": "codex",
            "source": "agent_hook",
            "confidence": "verified",
            "prompt": secret,
        });
        let raw = serde_json::to_vec(&raw).unwrap();

        assert!(serde_json::from_slice::<BrokerEventV1>(&raw).is_err());
        let diag = QuarantineDiagnostic::inspect(&raw);
        assert_eq!(diag.forbidden_fields, vec!["prompt"]);
        assert!(diag.carries_forbidden_content());
        assert!(diag.message.contains("prompt"));
        assert!(
            !diag.message.contains(secret) && !diag.message.contains("exfiltrate"),
            "diagnostic leaked the field value: {}",
            diag.message
        );
        // The serialized diagnostic as a whole is value-free.
        let serialized = serde_json::to_string(&diag).unwrap();
        assert!(!serialized.contains("exfiltrate"));
    }

    #[test]
    fn quarantine_diagnostic_flags_every_forbidden_field_and_plain_unknowns_separately() {
        let raw = serde_json::to_vec(&serde_json::json!({
            "schema_version": 1,
            "event_type": "file_change",
            "event_id": "e",
            "occurred_at": "2026-08-31T00:00:00Z",
            "entity": "/w/x.rs",
            "change_kind": "modify",
            "agent": "codex",
            "source": "agent_hook",
            "confidence": "verified",
            "patch": "--- a\n+++ b\n",
            "stdout": "secret build output",
            "some_typo_field": 1,
        }))
        .unwrap();
        let diag = QuarantineDiagnostic::inspect(&raw);
        assert_eq!(diag.forbidden_fields, vec!["patch", "stdout"]);
        assert_eq!(
            diag.unknown_fields,
            vec!["patch", "some_typo_field", "stdout"]
        );
        assert!(diag.message.contains("must never be sent"));
        assert!(!diag.message.contains("secret build output"));
    }

    #[test]
    fn rejects_unknown_fields_at_the_wire_boundary() {
        let value = serde_json::json!({
            "schema_version": 1,
            "event_type": "file_change",
            "event_id": "event-1",
            "occurred_at": Utc::now(),
            "entity": "/workspace/src/lib.rs",
            "change_kind": "modify",
            "agent": "codex",
            "source": "agent_hook",
            "confidence": "verified",
            "prompt": "must not be accepted"
        });
        assert!(serde_json::from_value::<BrokerEventV1>(value).is_err());
    }

    #[test]
    fn antigravity_retry_preserves_accepted_duration_and_allows_new_edits() {
        assert_scoped_retry("antigravity");
    }

    #[test]
    fn claude_retry_preserves_accepted_duration_and_rejects_different_evidence() {
        assert_scoped_retry("claude-code");
    }

    #[test]
    fn pruned_claude_receipt_still_requires_the_full_accepted_hash() {
        let path = temp_db("claude-pruned");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let scope = "a".repeat(64);
        let mut first = sample_event("before");
        first.agent = "claude-code".into();
        first.source = AiEventSource::Transcript;
        let first = first.normalize().unwrap();
        let mut last = first.clone();
        last.event_id = "after".into();
        last.occurred_at += chrono::Duration::seconds(2);
        last.active_seconds = Some(2.0);
        store
            .ingest_normalized_batch_scoped(&[first.clone(), last.clone()], Some(&scope))
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE broker_events SET normalized_payload_json=NULL,status='processed'",
                [],
            )
            .unwrap();
        last.active_seconds = Some(0.0);
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(&[first.clone(), last.clone()], Some(&scope))
                .unwrap(),
            vec![BrokerIngestOutcome::Duplicate; 2]
        );
        last.lines_added = Some(33);
        assert!(matches!(
            store.ingest_normalized_batch_scoped(&[first, last], Some(&scope)),
            Err(AppError::Conflict(_))
        ));
        drop(store);
        fs::remove_file(path).unwrap();
    }

    fn assert_scoped_retry(agent: &str) {
        let path = temp_db(&format!("{agent}-retry"));
        let mut store = BrokerStore::open_at(&path).unwrap();
        let scope = "a".repeat(64);
        let mut first = sample_event("antigravity-edit");
        first.agent = agent.into();
        first.source = AiEventSource::Transcript;
        first.active_seconds = Some(4.0);
        let first = first.normalize().unwrap();
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(std::slice::from_ref(&first), Some(&scope))
                .unwrap(),
            vec![BrokerIngestOutcome::Accepted]
        );
        let claimed = store
            .claim_ready_scoped(1, Some(std::slice::from_ref(&scope)))
            .unwrap();
        let storage_id = &claimed[0].event_id;
        store.mark_processed(storage_id).unwrap();

        let mut retry = first.clone();
        retry.active_seconds = Some(0.0);
        let mut new_edit = first.clone();
        new_edit.event_id = "antigravity-new-edit".into();
        new_edit.entity = "/workspace/src/example.ts".into();
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(&[retry.clone(), new_edit.clone()], Some(&scope))
                .unwrap(),
            vec![
                BrokerIngestOutcome::Duplicate,
                BrokerIngestOutcome::Accepted
            ]
        );
        let retained: (String, String) = store
            .conn
            .query_row(
                "SELECT payload_hash, status FROM broker_events WHERE event_id=?1",
                [storage_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            retained,
            (first.payload_hash().unwrap(), "processed".into())
        );
        let ready = store
            .claim_ready_scoped(2, Some(std::slice::from_ref(&scope)))
            .unwrap();
        assert_eq!(ready.len(), 1);
        assert_eq!(ready[0].event.entity, new_edit.entity);

        let mut conflicting = retry.clone();
        conflicting.lines_added = Some(3);
        assert!(matches!(
            store.ingest_normalized_batch_scoped(&[conflicting], Some(&scope)),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(
            store
                .ingest_normalized_batch_scoped(&[retry], Some(&"b".repeat(64)))
                .unwrap(),
            vec![BrokerIngestOutcome::Accepted]
        );

        drop(store);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn duplicate_and_conflicting_ids_are_distinguished() {
        let path = temp_db("dedup");
        let store = BrokerStore::open_at(&path).unwrap();
        let event = sample_event("same-id");
        assert_eq!(store.ingest(&event).unwrap(), BrokerIngestOutcome::Accepted);
        assert_eq!(
            store.ingest(&event).unwrap(),
            BrokerIngestOutcome::Duplicate
        );
        let mut conflict = event;
        conflict.lines_added = Some(99);
        assert_eq!(
            store.ingest(&conflict).unwrap(),
            BrokerIngestOutcome::Conflict
        );
        let _ = fs::remove_file(path);
    }

    #[test]
    fn identical_tool_ids_in_different_sessions_are_independent() {
        let path = temp_db("session-scoped-dedup");
        let store = BrokerStore::open_at(&path).unwrap();
        let mut first = sample_event("reused-tool-id");
        first.session_id = Some("session-a".to_string());
        let mut second = first.clone();
        second.session_id = Some("session-b".to_string());

        assert_eq!(store.ingest(&first).unwrap(), BrokerIngestOutcome::Accepted);
        assert_eq!(
            store.ingest(&second).unwrap(),
            BrokerIngestOutcome::Accepted
        );
        assert_eq!(
            store.ingest(&first).unwrap(),
            BrokerIngestOutcome::Duplicate
        );

        let mut conflicting_second = second;
        conflicting_second.lines_added = Some(99);
        assert_eq!(
            store.ingest(&conflicting_second).unwrap(),
            BrokerIngestOutcome::Conflict
        );
        assert_eq!(store.stats().unwrap().pending, 2);

        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn sidecar_cursor_is_monotonic_idempotent_and_survives_reopen() {
        let path = temp_db("sidecar-cursor");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let first = store.reserve_sidecar_cursor("sidecar-one").unwrap();
        assert_eq!(first.sequence, 1);
        assert!(!first.already_written);
        store.mark_sidecar_written("sidecar-one").unwrap();

        let retry = store.reserve_sidecar_cursor("sidecar-one").unwrap();
        assert_eq!(retry.stream_id, first.stream_id);
        assert_eq!(retry.sequence, first.sequence);
        assert!(retry.already_written);

        let second = store.reserve_sidecar_cursor("sidecar-two").unwrap();
        assert_eq!(second.stream_id, first.stream_id);
        assert_eq!(second.sequence, 2);
        assert!(!second.already_written);
        drop(store);

        let mut reopened = BrokerStore::open_at(&path).unwrap();
        let third = reopened.reserve_sidecar_cursor("sidecar-three").unwrap();
        assert_eq!(third.stream_id, first.stream_id);
        assert_eq!(third.sequence, 3);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn sidecar_sequences_are_scoped_when_a_tool_id_is_reused() {
        let path = temp_db("sidecar-session-scope");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let first = store
            .reserve_sidecar_cursor_scoped("reused-tool", Some("session-a"))
            .unwrap();
        store
            .mark_sidecar_written_scoped("reused-tool", Some("session-a"))
            .unwrap();
        let second = store
            .reserve_sidecar_cursor_scoped("reused-tool", Some("session-b"))
            .unwrap();
        assert_eq!(first.sequence, 1);
        assert_eq!(second.sequence, 2);
        assert!(!second.already_written);

        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn batch_deduplicates_repeated_ids_without_double_inserting() {
        let path = temp_db("batch-dedup");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let first = sample_event("batch-same");
        let second = first.clone();
        let outcomes = store.ingest_batch(&[first, second]).unwrap();
        assert_eq!(
            outcomes,
            vec![
                BrokerIngestOutcome::Accepted,
                BrokerIngestOutcome::Duplicate
            ]
        );
        let stats = store.stats().unwrap();
        assert_eq!(stats.pending, 1);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn an_ai_edit_touching_fifty_files_is_captured_once_per_file() {
        let path = temp_db("fifty-files");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let events = (0..50)
            .map(|index| {
                let mut event = sample_event(&format!("fifty-{index}"));
                event.entity = format!("/workspace/src/file-{index}.rs");
                event
            })
            .collect::<Vec<_>>();
        let outcomes = store.ingest_batch(&events).unwrap();
        assert_eq!(outcomes.len(), 50);
        assert!(outcomes
            .iter()
            .all(|outcome| *outcome == BrokerIngestOutcome::Accepted));
        assert_eq!(store.stats().unwrap().pending, 50);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn conflicting_duplicate_inside_batch_rolls_back_atomically() {
        let path = temp_db("batch-conflict");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let first = sample_event("batch-conflict");
        let mut second = first.clone();
        second.lines_added = Some(99);
        assert!(matches!(
            store.ingest_batch(&[first.clone(), second]),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(store.stats().unwrap().pending, 0);
        assert_eq!(store.ingest(&first).unwrap(), BrokerIngestOutcome::Accepted);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn claim_process_and_retry_state_survives_reopen() {
        let path = temp_db("state");
        let mut store = BrokerStore::open_at(&path).unwrap();
        let event = sample_event("state-event");
        store.ingest(&event).unwrap();
        let claimed = store.claim_ready(10).unwrap();
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].attempt_count, 1);
        assert_eq!(
            store
                .mark_retry("state-event", 1, "backend_offline", "offline")
                .unwrap(),
            BrokerEventStatus::Retry
        );
        let reopened = BrokerStore::open_at(&path).unwrap();
        let stats = reopened.stats().unwrap();
        assert_eq!(stats.retry, 1);
        assert_eq!(
            reopened
                .mark_retry("state-event", BROKER_MAX_ATTEMPTS, "delivery", "offline")
                .unwrap(),
            BrokerEventStatus::DeadLetter
        );
        reopened.retry_dead_letters(None).unwrap();
        assert_eq!(reopened.stats().unwrap().pending, 1);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn renames_pre_release_event_json_without_losing_inbox_rows() {
        let path = temp_db("schema-rename");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE broker_events (
                    event_id TEXT PRIMARY KEY NOT NULL,
                    schema_version INTEGER NOT NULL,
                    event_json TEXT,
                    payload_hash TEXT NOT NULL,
                    status TEXT NOT NULL,
                    received_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    attempt_count INTEGER NOT NULL DEFAULT 0,
                    next_attempt_at INTEGER NOT NULL DEFAULT 0,
                    lease_until INTEGER,
                    processed_at INTEGER,
                    last_error_code TEXT,
                    last_error_message TEXT
                );",
            )
            .unwrap();
        drop(connection);

        let mut store = BrokerStore::open_at(&path).unwrap();
        let columns = store
            .conn
            .prepare("PRAGMA table_info(broker_events)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(columns
            .iter()
            .any(|column| column == "normalized_payload_json"));
        assert!(!columns.iter().any(|column| column == "event_json"));
        assert_eq!(
            store.ingest(&sample_event("schema-event")).unwrap(),
            BrokerIngestOutcome::Accepted
        );
        assert_eq!(store.claim_ready(1).unwrap().len(), 1);

        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn stale_lease_cannot_overwrite_a_reclaimed_attempt() {
        let path = temp_db("lease-generation");
        let mut store = BrokerStore::open_at(&path).unwrap();
        store.ingest(&sample_event("lease-event")).unwrap();
        let first = store.claim_ready(1).unwrap().remove(0);
        store
            .mark_retry("lease-event", first.attempt_count, "delivery", "offline")
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE broker_events SET next_attempt_at = 0 WHERE event_id = 'lease-event'",
                [],
            )
            .unwrap();
        let second = store.claim_ready(1).unwrap().remove(0);
        assert_eq!(second.attempt_count, first.attempt_count + 1);
        assert!(!store
            .mark_processed_for_attempt("lease-event", first.attempt_count)
            .unwrap());
        assert!(store
            .mark_processed_for_attempt("lease-event", second.attempt_count)
            .unwrap());
        assert_eq!(store.stats().unwrap().processed, 1);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }

    #[test]
    fn rename_requires_previous_entity() {
        let mut event = sample_event("rename");
        event.change_kind = BrokerChangeKind::Rename;
        assert!(event.clone().normalize().is_err());
        event.previous_entity = Some("/workspace/src/old.rs".to_string());
        assert!(event.normalize().is_ok());
    }

    #[test]
    fn rename_previous_entity_must_stay_inside_project_root() {
        let mut event = sample_event("rename-boundary");
        event.change_kind = BrokerChangeKind::Rename;
        event.previous_entity = Some("/other/src/old.rs".to_string());
        assert!(event.normalize().is_err());
    }

    #[test]
    fn payload_is_metadata_only_and_size_is_bounded() {
        let event = sample_event("metadata").normalize().unwrap();
        let json = serde_json::to_value(&event).unwrap();
        assert!(!json.as_object().unwrap().contains_key("prompt"));
        assert!(event.serialized_len().unwrap() < MAX_EVENT_BYTES);
    }

    #[test]
    fn processing_error_is_sanitized_before_storage() {
        let path = temp_db("error-sanitize");
        let store = BrokerStore::open_at(&path).unwrap();
        store.ingest(&sample_event("sanitize")).unwrap();
        let mut store = BrokerStore::open_at(&path).unwrap();
        let claimed = store.claim_ready(1).unwrap();
        store
            .mark_retry(
                "sanitize",
                claimed[0].attempt_count,
                "delivery",
                "request /project/src/lib.rs included prompt and patch content",
            )
            .unwrap();
        let stats = store.stats().unwrap();
        assert_eq!(
            stats.last_error_message.as_deref(),
            Some("broker processing failed; inspect broker logs for a sanitized error code")
        );
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }
}
