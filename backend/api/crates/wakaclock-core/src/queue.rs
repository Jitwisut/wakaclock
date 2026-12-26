// crates/wakaclock-core/src/queue.rs

use crate::{
    ai::HandoffLedger,
    error::AppError,
    heartbeat::{union_activity_seconds, ActivitySegment, Heartbeat},
};
use chrono::{DateTime, TimeZone, Utc};
use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use uuid::Uuid;

pub struct Queue {
    conn: Connection,
}

/// One scope's delivery failure. `kind` and `http_status` are what user-facing
/// state is decided from; `detail` is a bounded local diagnostic only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryFailureRecord {
    pub kind: String,
    pub http_status: Option<u16>,
    pub message_code: String,
    pub detail: Option<String>,
    pub recorded_at: i64,
    pub last_attempt_at: i64,
    pub consecutive_failures: i64,
}

impl DeliveryFailureRecord {
    pub fn new(kind: &str, http_status: Option<u16>, message_code: &str) -> Self {
        Self {
            kind: kind.to_string(),
            http_status,
            message_code: message_code.to_string(),
            detail: None,
            recorded_at: 0,
            last_attempt_at: 0,
            consecutive_failures: 0,
        }
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

/// What a same-account rebind changed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RebindReport {
    pub rows_moved: usize,
    pub duplicates_dropped: usize,
}

/// Authenticated transport boundary that owns queued activity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueueScope {
    pub destination: String,
    pub owner: String,
}

/// Bounded, scope-aware queue counters used by the on-demand CLI status contract.
/// These are intentionally counts only; payloads and event identifiers never leave
/// the local queue database through this view.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct QueueStatus {
    pub pending: usize,
    pub eligible: usize,
    pub leased: usize,
    pub retry: usize,
    pub dead_letter: usize,
    pub line_metrics_pending: usize,
    pub oldest_pending_at: Option<i64>,
    pub last_successful_delivery_at: Option<i64>,
}

/// Privacy-safe snapshot of one authenticated local delivery queue. Queue and device
/// identities are opaque; this type never carries queued payloads or event IDs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeliveryQueueSnapshot {
    pub schema_version: u8,
    pub device_id: String,
    pub queue_id: String,
    pub sequence: u64,
    pub captured_at: DateTime<Utc>,
    pub read_status: QueueReadStatus,
    pub pending: Option<u32>,
    pub retry: Option<u32>,
    pub dead_letter: Option<u32>,
    pub oldest_pending_at: Option<DateTime<Utc>>,
    pub last_successful_delivery_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<DeliveryQueueDetails>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capture: Option<CaptureHealthSnapshot>,
}

/// An identical delivery state is uploaded at most once per this many seconds.
pub const SNAPSHOT_IDENTICAL_INTERVAL_SECONDS: i64 = 60;
/// A changed state whose upload is not yet confirmed is retried at most this often.
pub const SNAPSHOT_UNCONFIRMED_RETRY_SECONDS: i64 = 5;

/// A reserved status snapshot and the fingerprint of the state it describes.
#[derive(Debug, Clone, PartialEq)]
pub struct ReservedDeliverySnapshot {
    pub snapshot: DeliveryQueueSnapshot,
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProducerSpoolHealth {
    pub status: String,
    pub pending: Option<u32>,
    #[serde(default)]
    pub accepted: u32,
    #[serde(default)]
    pub failure_count: u32,
    #[serde(default)]
    pub paused_excluded: u32,
    #[serde(default)]
    pub last_scan_success_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}
impl ProducerSpoolHealth {
    pub fn validate(&self, now: DateTime<Utc>) -> bool {
        [
            "capture_failure",
            "pending",
            "observed",
            "unconfirmed",
            "unavailable",
        ]
        .contains(&self.status.as_str())
            && self.pending.is_none_or(|n| n <= 10_000_000)
            && self.accepted <= 10_000_000
            && self.failure_count <= 10_000_000
            && self.paused_excluded <= 10_000_000
            && self
                .last_scan_success_at
                .is_none_or(|at| at <= now + chrono::Duration::minutes(5))
            && self.error_code.as_deref().is_none_or(|code| {
                [
                    "producer_spool_symlink",
                    "producer_cursor_symlink",
                    "producer_spool_unreadable",
                    "producer_scope_proof_unavailable",
                    "producer_cursor_write_failed",
                    "producer_owner_unconfirmed",
                ]
                .contains(&code)
            })
    }
}
/// Metadata-only stage contract; absent fields remain unconfirmed for old clients.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PipelineStageHealth {
    pub adapter_id: String,
    pub execution_surface: String,
    pub stage: String,
    pub status: String,
    pub pending: Option<u32>,
    pub failure_count: u32,
    pub last_observed_at: Option<DateTime<Utc>>,
    pub oldest_pending_at: Option<DateTime<Utc>>,
    pub error_code: Option<String>,
    pub version: String,
}
impl PipelineStageHealth {
    pub fn assessment(&self, now: DateTime<Utc>) -> &'static str {
        let age = self
            .oldest_pending_at
            .map_or(0, |at| now.signed_duration_since(at).num_seconds());
        if self.failure_count > 0
            || matches!(
                self.status.as_str(),
                "auth_required" | "dead_letter" | "capture_failure"
            )
            || self.pending.is_some_and(|p| p > 0) && age > 1800
        {
            "critical"
        } else if self.pending.is_some_and(|p| p > 0) && age > 300 {
            "warning"
        } else if matches!(self.status.as_str(), "unavailable" | "paused_by_user") {
            "unavailable"
        } else if self.status == "stale"
            || self
                .last_observed_at
                .is_some_and(|at| now.signed_duration_since(at).num_seconds() > 300)
        {
            "stale"
        } else if self
            .last_observed_at
            .is_none_or(|at| at > now + chrono::Duration::minutes(5))
            || self.pending.is_none()
            || matches!(self.status.as_str(), "unresolved" | "unconfirmed")
        {
            "unknown"
        } else if self.pending.is_some_and(|p| p > 0) || self.status == "pending" {
            "pending"
        } else if self.status == "observed" {
            "complete"
        } else {
            "unknown"
        }
    }
    pub fn validate(&self, now: DateTime<Utc>) -> bool {
        (self.adapter_id == "all"
            || crate::ai::AdapterRegistry::builtin()
                .get(&self.adapter_id)
                .is_some())
            && ["cli", "ide", "desktop", "inline", "mcp", "unknown"]
                .contains(&self.execution_surface.as_str())
            && [
                "producer",
                "spool",
                "parser",
                "inbox",
                "journal",
                "cli_handoff",
                "context",
                "context_delivery",
                "tool_boundaries",
                "server_delivery",
            ]
            .contains(&self.stage.as_str())
            && [
                "observed",
                "pending",
                "unresolved",
                "unconfirmed",
                "unavailable",
                "paused_by_user",
                "stale",
                "auth_required",
                "dead_letter",
                "capture_failure",
            ]
            .contains(&self.status.as_str())
            && self.pending.is_none_or(|n| n <= 10_000_000)
            && self.failure_count <= 10_000_000
            && [self.last_observed_at, self.oldest_pending_at]
                .iter()
                .all(|at| at.is_none_or(|at| at <= now + chrono::Duration::minutes(5)))
            && self.error_code.as_deref().is_none_or(|code| {
                matches!(
                    code,
                    "context_binding_unresolved"
                        | "context_binding_changed"
                        | "repository_mapping_unresolved"
                        | "native_session_unavailable"
                        | "repository_context_ambiguous"
                        | "workspace_evidence_unavailable"
                        | "historical_context_unavailable"
                        | "repository_evidence_unavailable"
                        | "context_scope_unconfirmed"
                        | "context_configuration_missing"
                        | "context_identity_unconfirmed"
                        | "context_inbox_unavailable"
                        | "context_queue_unavailable"
                        | "context_queue_write_failure"
                        | "context_auth_required"
                        | "context_rate_limited"
                        | "context_backend_unavailable"
                        | "context_validation"
                        | "context_receipt_write_failure"
                        | "context_retry_write_failure"
                        | "producer_measurement_unavailable"
                        | "broker_handoff_failed"
                        | "producer_spool_symlink"
                        | "producer_cursor_symlink"
                        | "producer_spool_unreadable"
                        | "producer_scope_proof_unavailable"
                        | "producer_cursor_write_failed"
                        | "producer_owner_unconfirmed"
                )
            })
            && !self.version.is_empty()
            && self.version.len() <= 64
            && self
                .version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptureHealthSnapshot {
    pub schema_version: u8,
    pub captured_at: DateTime<Utc>,
    pub enabled: bool,
    pub status: String,
    pub last_scan_success_at: Option<DateTime<Utc>>,
    pub parser_errors: u32,
    pub pending: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_journal: Option<crate::editor_health::EditorJournalHealth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub producer_spool: Option<ProducerSpoolHealth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<Vec<PipelineStageHealth>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeliveryQueueDetails {
    pub eligible: u32,
    pub leased: u32,
    pub next_retry_at: Option<DateTime<Utc>>,
    pub oldest_event_at: Option<DateTime<Utc>>,
    pub accepted_total: u64,
    pub backlog_error: Option<DeliveryErrorSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeliveryErrorSummary {
    pub kind: String,
    pub http_status: Option<u16>,
    pub message_code: String,
    pub failed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueReadStatus {
    Available,
    Unavailable,
}

impl DeliveryQueueSnapshot {
    /// A failed local queue probe is represented explicitly. It is never converted to
    /// empty counts, which would falsely claim that no activity is waiting to upload.
    pub fn unavailable(device_id: String, queue_id: String, sequence: u64) -> Self {
        Self {
            schema_version: 1,
            device_id,
            queue_id,
            sequence,
            captured_at: Utc::now(),
            read_status: QueueReadStatus::Unavailable,
            pending: None,
            retry: None,
            dead_letter: None,
            oldest_pending_at: None,
            last_successful_delivery_at: None,
            details: None,
            capture: None,
        }
    }
}

const FLUSH_BATCH_SIZE: usize = 100;
const FLUSH_LEASE_SECONDS: i64 = 60;

fn opaque_queue_id(scope: &QueueScope) -> String {
    let mut hasher = Sha256::new();
    hasher.update(scope.destination.as_bytes());
    hasher.update([0]);
    hasher.update(scope.owner.as_bytes());
    format!("{:x}", hasher.finalize())
}

impl Queue {
    /// เปิด SQLite database ที่ ~/.wakaclock/queue.db
    pub fn open() -> Result<Self, AppError> {
        Self::open_at(&Self::db_path())
    }

    /// Open a queue at an explicit path. Production callers use [`Self::open`];
    /// the path form lets lifecycle tests exercise a disposable SQLite database
    /// without changing HOME or touching a user's queue.
    pub fn open_at(path: &std::path::Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(AppError::Io)?;
        }

        let conn = Connection::open(path).map_err(AppError::Queue)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(AppError::Queue)?;

        // สร้าง table ถ้ายังไม่มี
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = FULL;
            CREATE TABLE IF NOT EXISTS editor_handoff_receipts (
                destination TEXT NOT NULL, owner_scope TEXT NOT NULL,
                heartbeat_id TEXT NOT NULL, input_hash TEXT NOT NULL,
                accepted_at INTEGER NOT NULL,
                PRIMARY KEY(destination, owner_scope, heartbeat_id)
            );
            CREATE TABLE IF NOT EXISTS heartbeat_queue (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                heartbeat_id TEXT,
                payload     TEXT NOT NULL,        -- JSON ของ heartbeat
                created_at  INTEGER NOT NULL,     -- unix timestamp
                retry_count INTEGER DEFAULT 0,
                next_retry_at INTEGER DEFAULT 0,
                destination TEXT NOT NULL DEFAULT '',
                owner_scope TEXT NOT NULL DEFAULT '',
                session_id TEXT NOT NULL DEFAULT '',
                entity TEXT NOT NULL DEFAULT '',
                revision INTEGER NOT NULL DEFAULT 0,
                lease_owner TEXT,
                lease_until INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS heartbeat_dead_letter (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                heartbeat_id TEXT,
                payload TEXT NOT NULL,
                destination TEXT NOT NULL,
                owner_scope TEXT NOT NULL,
                reason TEXT NOT NULL,
                failed_at INTEGER NOT NULL
            );

            -- Metadata-only remote/container handoff state. The actual heartbeat
            -- payload stays in heartbeat_queue; this snapshot only protects the
            -- accepted receipt/dedup ledger across a runtime restart.
            CREATE TABLE IF NOT EXISTS topology_handoff_state (
                state_key   TEXT PRIMARY KEY,
                snapshot    BLOB NOT NULL,
                updated_at  INTEGER NOT NULL
            );

            -- Queue-delivery status is metadata only. A per-device ID survives
            -- process restarts; each opaque queue scope has its own ordered sequence
            -- and one-minute upload throttle shared by concurrent CLI/editor processes.
            CREATE TABLE IF NOT EXISTS delivery_device_state (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                device_id TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS delivery_queue_state (
                queue_id TEXT PRIMARY KEY,
                sequence INTEGER NOT NULL DEFAULT 0,
                last_attempt_at INTEGER NOT NULL DEFAULT 0,
                last_successful_delivery_at INTEGER
            );

            -- Full versioned measurement corrections retained when the configured
            -- server accepts time heartbeats but does not advertise the metric version.
            -- These rows contain the same local heartbeat metadata as the retry queue;
            -- they are posted as a higher revision after a compatible server is found.
            CREATE TABLE IF NOT EXISTS server_handoff_receipts (
                destination TEXT NOT NULL, owner_scope TEXT NOT NULL, heartbeat_id TEXT NOT NULL,
                revision INTEGER NOT NULL, accepted_at INTEGER NOT NULL,
                PRIMARY KEY(destination,owner_scope,heartbeat_id,revision));

            -- Only newly acknowledged identities enter the read-only verification
            -- queue. The original server_handoff_receipts always remain intact.
            CREATE TABLE IF NOT EXISTS heartbeat_readback_pending (
                destination TEXT NOT NULL, owner_scope TEXT NOT NULL, heartbeat_id TEXT NOT NULL,
                revision INTEGER NOT NULL, accepted_at INTEGER NOT NULL, due INTEGER NOT NULL,
                result TEXT NOT NULL DEFAULT 'waiting',
                PRIMARY KEY(destination,owner_scope,heartbeat_id,revision));
            CREATE INDEX IF NOT EXISTS heartbeat_readback_due
                ON heartbeat_readback_pending(destination,owner_scope,due);
            CREATE TRIGGER IF NOT EXISTS schedule_heartbeat_readback
                AFTER INSERT ON server_handoff_receipts BEGIN
                INSERT OR IGNORE INTO heartbeat_readback_pending
                    (destination,owner_scope,heartbeat_id,revision,accepted_at,due)
                    VALUES(NEW.destination,NEW.owner_scope,NEW.heartbeat_id,NEW.revision,
                        NEW.accepted_at,NEW.accepted_at);
            END;

            CREATE TABLE IF NOT EXISTS line_measurement_outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                destination TEXT NOT NULL,
                owner_scope TEXT NOT NULL,
                heartbeat_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                base_accepted INTEGER NOT NULL DEFAULT 0,
                UNIQUE(destination, owner_scope, heartbeat_id)
            );

            -- A later correction that differs from the retained one for the same
            -- heartbeat ID. Kept for inspection instead of aborting delivery.
            CREATE TABLE IF NOT EXISTS line_measurement_conflicts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                destination TEXT NOT NULL,
                owner_scope TEXT NOT NULL,
                heartbeat_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                detected_at INTEGER NOT NULL,
                UNIQUE(destination, owner_scope, heartbeat_id, payload)
            );

            -- Unsent activity is never expired implicitly. Delivery, explicit
            -- recovery, or a visible dead-letter transition owns deletion.

            -- Server-issued proof of which account a credential belongs to, per
            -- origin. `credential_scope` is the queue owner scope (a hash of the API
            -- key, never the key); `owner_id` is the opaque `queue_owner_id` the
            -- server returned for an authenticated request with that credential.
            CREATE TABLE IF NOT EXISTS credential_owner (
                destination      TEXT NOT NULL,
                credential_scope TEXT NOT NULL,
                owner_id         TEXT NOT NULL,
                verified_at      INTEGER NOT NULL,
                PRIMARY KEY (destination, credential_scope)
            );

            -- Why delivery last failed, per origin + queue owner. Scoped so a
            -- refusal for one account/server never describes another, and stored
            -- beside the rows it is about so both move in one transaction.
            CREATE TABLE IF NOT EXISTS delivery_state (
                destination          TEXT NOT NULL,
                owner_scope          TEXT NOT NULL,
                kind                 TEXT NOT NULL,
                http_status          INTEGER,
                message_code         TEXT NOT NULL,
                sanitized_detail     TEXT,
                recorded_at          INTEGER NOT NULL,
                last_attempt_at      INTEGER NOT NULL,
                consecutive_failures INTEGER NOT NULL,
                PRIMARY KEY (destination, owner_scope)
            );

            CREATE TABLE IF NOT EXISTS editor_handoff_last (
                destination TEXT NOT NULL,
                owner_scope TEXT NOT NULL,
                entity TEXT NOT NULL,
                payload TEXT NOT NULL,
                PRIMARY KEY (destination, owner_scope, entity)
            );

            -- Metadata-only record of every same-account queue rebind.
            CREATE TABLE IF NOT EXISTS queue_rebind_audit (
                id                 INTEGER PRIMARY KEY AUTOINCREMENT,
                destination        TEXT NOT NULL,
                from_scope         TEXT NOT NULL,
                to_scope           TEXT NOT NULL,
                owner_id           TEXT NOT NULL,
                rows_moved         INTEGER NOT NULL,
                duplicates_dropped INTEGER NOT NULL,
                rebound_at         INTEGER NOT NULL
            );
        ",
        )
        .map_err(AppError::Queue)?;

        // Older queue databases predate retry scheduling. Migrate them in place so an
        // upgrade never drops durable heartbeats or hammers a server that is offline.
        let has_retry_column: bool = conn
            .prepare("PRAGMA table_info(heartbeat_queue)")
            .map_err(AppError::Queue)?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(AppError::Queue)?
            .filter_map(Result::ok)
            .any(|name| name == "next_retry_at");
        if !has_retry_column {
            conn.execute(
                "ALTER TABLE heartbeat_queue ADD COLUMN next_retry_at INTEGER DEFAULT 0",
                [],
            )
            .map_err(AppError::Queue)?;
        }

        let has_heartbeat_id: bool = conn
            .prepare("PRAGMA table_info(heartbeat_queue)")
            .map_err(AppError::Queue)?
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(AppError::Queue)?
            .filter_map(Result::ok)
            .any(|name| name == "heartbeat_id");
        if !has_heartbeat_id {
            conn.execute(
                "ALTER TABLE heartbeat_queue ADD COLUMN heartbeat_id TEXT",
                [],
            )
            .map_err(AppError::Queue)?;
        }

        for (name, definition) in [
            ("destination", "TEXT NOT NULL DEFAULT ''"),
            ("owner_scope", "TEXT NOT NULL DEFAULT ''"),
            ("session_id", "TEXT NOT NULL DEFAULT ''"),
            ("entity", "TEXT NOT NULL DEFAULT ''"),
            ("revision", "INTEGER NOT NULL DEFAULT 0"),
            ("lease_owner", "TEXT"),
            ("lease_until", "INTEGER NOT NULL DEFAULT 0"),
            ("failure_kind", "TEXT"),
            ("failure_http_status", "INTEGER"),
            ("failure_code", "TEXT"),
            ("failed_at", "INTEGER"),
            ("retry_after_until", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let exists = conn
                .prepare("PRAGMA table_info(heartbeat_queue)")
                .map_err(AppError::Queue)?
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(AppError::Queue)?
                .filter_map(Result::ok)
                .any(|column| column == name);
            if !exists {
                conn.execute(
                    &format!("ALTER TABLE heartbeat_queue ADD COLUMN {name} {definition}"),
                    [],
                )
                .map_err(AppError::Queue)?;
            }
        }

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS delivery_recovery_state (
            destination TEXT NOT NULL, owner_scope TEXT NOT NULL,
            last_probe_at INTEGER NOT NULL DEFAULT 0,
            accepted_total INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(destination, owner_scope)
        );",
        )
        .map_err(AppError::Queue)?;

        // The snapshot throttle is per state: the fingerprint last reserved and the one
        // the server last accepted, so a changed queue is reported at once and a lost
        // upload does not hide it for a minute. Additive; older rows read as unsent.
        for (name, definition) in [
            ("attempted_fingerprint", "TEXT"),
            ("uploaded_fingerprint", "TEXT"),
            ("uploaded_sequence", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let exists = conn
                .prepare("PRAGMA table_info(delivery_queue_state)")
                .map_err(AppError::Queue)?
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(AppError::Queue)?
                .filter_map(Result::ok)
                .any(|column| column == name);
            if !exists {
                conn.execute(
                    &format!("ALTER TABLE delivery_queue_state ADD COLUMN {name} {definition}"),
                    [],
                )
                .map_err(AppError::Queue)?;
            }
        }

        // Backfill identities for rows written by pre-id clients. When the old payload
        // has no identity at all, derive one from the exact JSON bytes and persist it
        // into the payload too. That makes an interrupted flush/restart converge on one
        // queue row without pretending to rewrite the server's raw history.
        let legacy: Vec<(i64, String)> = {
            let mut statement = conn
                .prepare("SELECT id, payload FROM heartbeat_queue WHERE heartbeat_id IS NULL")
                .map_err(AppError::Queue)?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(AppError::Queue)?
                .filter_map(Result::ok)
                .collect();
            rows
        };
        for (id, payload) in legacy {
            let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&payload) else {
                continue;
            };
            let heartbeat_id = value
                .get("heartbeat_id")
                .and_then(|value| value.as_str())
                .filter(|value| !value.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    let namespace = Uuid::new_v5(&Uuid::NAMESPACE_OID, payload.as_bytes());
                    format!("legacy:{namespace}")
                });
            if let Some(object) = value.as_object_mut() {
                object.insert(
                    "heartbeat_id".to_string(),
                    serde_json::Value::String(heartbeat_id.clone()),
                );
            }
            let updated_payload = serde_json::to_string(&value).unwrap_or(payload);
            conn.execute(
                "UPDATE heartbeat_queue SET heartbeat_id = ?1, payload = ?2
                 WHERE id = ?3 AND heartbeat_id IS NULL",
                params![heartbeat_id, updated_payload, id],
            )
            .map_err(AppError::Queue)?;
        }

        let queued_payloads: Vec<(i64, String)> = {
            let mut statement = conn
                .prepare("SELECT id, payload FROM heartbeat_queue")
                .map_err(AppError::Queue)?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(AppError::Queue)?
                .filter_map(Result::ok)
                .collect();
            rows
        };
        for (id, payload) in queued_payloads {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&payload) else {
                continue;
            };
            let session_id = value
                .get("session_id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let entity = value
                .get("entity")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default();
            let revision = value
                .get("revision")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(0)
                .min(i64::MAX as u64) as i64;
            conn.execute(
                "UPDATE heartbeat_queue SET session_id = ?1, entity = ?2, revision = ?3
                 WHERE id = ?4",
                params![session_id, entity, revision, id],
            )
            .map_err(AppError::Queue)?;
        }

        // Retain one exact transport revision per owner and destination. A newer
        // correction is a separate row; dropping its base would make it an orphan.
        conn.execute(
            "DELETE FROM heartbeat_queue
             WHERE heartbeat_id IS NOT NULL
               AND id NOT IN (
                 SELECT MIN(id) FROM heartbeat_queue
                 WHERE heartbeat_id IS NOT NULL
                 GROUP BY destination, owner_scope, heartbeat_id, session_id, entity, revision
               )",
            [],
        )
        .map_err(AppError::Queue)?;
        conn.execute("DROP INDEX IF EXISTS heartbeat_queue_heartbeat_id_idx", [])
            .map_err(AppError::Queue)?;
        conn.execute(
            "DROP INDEX IF EXISTS heartbeat_queue_delivery_identity_idx",
            [],
        )
        .map_err(AppError::Queue)?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS heartbeat_queue_delivery_identity_idx
             ON heartbeat_queue(destination, owner_scope, heartbeat_id, session_id, entity, revision)
             WHERE heartbeat_id IS NOT NULL",
            [],
        )
        .map_err(AppError::Queue)?;

        Ok(Self { conn })
    }

    /// บันทึก heartbeat payload ลง queue
    pub fn push(&self, payload: &serde_json::Value) -> Result<(), AppError> {
        self.push_scoped(
            payload,
            &QueueScope {
                destination: String::new(),
                owner: String::new(),
            },
        )
    }

    pub fn push_scoped(
        &self,
        payload: &serde_json::Value,
        scope: &QueueScope,
    ) -> Result<(), AppError> {
        self.push_scoped_after(payload, scope, None)
    }

    /// Read-only receipt inspection. Does not create directories, migrate or drain.
    pub fn inspect_editor_receipts_at(
        path: &std::path::Path,
        scope: &QueueScope,
        ids: &[String],
    ) -> Result<Vec<serde_json::Value>, AppError> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(AppError::Queue)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(AppError::Queue)?;
        ids.iter().map(|id| {
            let receipt: Option<(String, i64)> = conn.query_row(
                "SELECT input_hash, accepted_at FROM editor_handoff_receipts WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3",
                params![scope.destination, scope.owner, id], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(AppError::Queue)?;
            Ok(match receipt {
                Some((hash, at)) => serde_json::json!({"heartbeat_id":id,"status":"accepted","input_hash":hash,"accepted_at":at}),
                None => serde_json::json!({"heartbeat_id":id,"status":"missing"}),
            })
        }).collect()
    }

    /// Read-only reconciliation for a retained journal after API-key rotation.
    /// Both origins and recorded numeric-owner proofs must match; no migration
    /// or identity inference is performed by this inspection operation.
    pub fn inspect_verified_editor_receipts_at(
        path: &std::path::Path,
        current: &QueueScope,
        requested_scope_id: &str,
        ids: &[String],
    ) -> Result<Vec<serde_json::Value>, AppError> {
        if crate::editor_health::scope_id(current) == requested_scope_id {
            return Self::inspect_editor_receipts_at(path, current, ids);
        }
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(AppError::Queue)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(AppError::Queue)?;
        let _snapshot = conn.unchecked_transaction().map_err(AppError::Queue)?;
        let scope = Self::resolve_verified_journal_scope(&conn, current, requested_scope_id)?;
        let inspect = |scope: &QueueScope| -> Result<Vec<serde_json::Value>, AppError> {
            ids.iter().map(|id| {
                let receipt: Option<(String, i64)> = conn.query_row("SELECT input_hash,accepted_at FROM editor_handoff_receipts WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3",params![scope.destination,scope.owner,id],|row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(AppError::Queue)?;
                Ok(match receipt { Some((hash,at)) => serde_json::json!({"heartbeat_id":id,"status":"accepted","input_hash":hash,"accepted_at":at}), None => serde_json::json!({"heartbeat_id":id,"status":"missing"}) })
            }).collect()
        };
        let mut old = inspect(&scope)?;
        let rebound = inspect(current)?;
        for (previous, current) in old.iter_mut().zip(rebound) {
            if previous["status"] == "accepted"
                && current["status"] == "accepted"
                && previous["input_hash"] != current["input_hash"]
            {
                return Err(AppError::Validation(
                    "journal_receipt_scope_conflict".into(),
                ));
            }
            if current["status"] == "accepted" {
                *previous = current;
            }
        }
        Ok(old)
    }

    fn resolve_verified_journal_scope(
        conn: &Connection,
        current: &QueueScope,
        requested_scope_id: &str,
    ) -> Result<QueueScope, AppError> {
        if crate::editor_health::scope_id(current) == requested_scope_id {
            return Ok(current.clone());
        }
        let mut statement = conn.prepare("SELECT old.credential_scope FROM credential_owner old JOIN credential_owner current ON old.destination=current.destination AND old.owner_id=current.owner_id WHERE current.destination=?1 AND current.credential_scope=?2 AND old.credential_scope!=?2").map_err(AppError::Queue)?;
        let owners = statement
            .query_map(params![current.destination, current.owner], |row| {
                row.get::<_, String>(0)
            })
            .map_err(AppError::Queue)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(AppError::Queue)?;
        let scope = owners
            .into_iter()
            .map(|owner| QueueScope {
                destination: current.destination.clone(),
                owner,
            })
            .find(|scope| crate::editor_health::scope_id(scope) == requested_scope_id)
            .ok_or_else(|| AppError::Validation("journal_scope_unconfirmed".into()))?;
        Ok(scope)
    }

    /// ACK boundary for editor journals. Receipt and queue insertion commit together.
    /// The receipt outlives delivery, so a lost stdout response cannot enqueue again.
    pub fn accept_editor_handoff(
        &self,
        payload: &serde_json::Value,
        scope: &QueueScope,
        input_hash: &str,
    ) -> Result<bool, AppError> {
        let id = payload
            .get("heartbeat_id")
            .and_then(serde_json::Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AppError::Validation("heartbeat_id_required".into()))?;
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        let existing: Option<String> = self.conn.query_row(
            "SELECT input_hash FROM editor_handoff_receipts WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3",
            params![scope.destination, scope.owner, id], |r| r.get(0),
        ).optional().map_err(AppError::Queue)?;
        if let Some(existing) = existing {
            if existing != input_hash {
                return Err(AppError::Validation("heartbeat_id_conflict".into()));
            }
            tx.commit().map_err(AppError::Queue)?;
            return Ok(false);
        }
        // Apply the existing heartbeat predicate at the durable ACK boundary.
        // Measured work is never coalesced; the previous accepted marker and the
        // receipt commit together, rather than relying on a volatile CLI cache.
        let heartbeat = serde_json::from_value::<Heartbeat>(payload.clone()).ok();
        let mut duplicate = false;
        if let Some(heartbeat) = &heartbeat {
            let previous: Option<String> = self.conn.query_row(
                "SELECT payload FROM editor_handoff_last WHERE destination=?1 AND owner_scope=?2 AND entity=?3",
                params![scope.destination, scope.owner, heartbeat.entity], |r| r.get(0),
            ).optional().map_err(AppError::Queue)?;
            duplicate = previous
                .and_then(|s| serde_json::from_str::<Heartbeat>(&s).ok())
                .is_some_and(|last| {
                    heartbeat.time >= last.time && heartbeat.is_duplicate_of(&last)
                });
            if !duplicate {
                self.conn
                    .execute(
                        "INSERT OR REPLACE INTO editor_handoff_last VALUES (?1,?2,?3,?4)",
                        params![
                            scope.destination,
                            scope.owner,
                            heartbeat.entity,
                            payload.to_string()
                        ],
                    )
                    .map_err(AppError::Queue)?;
            }
        }
        if !duplicate {
            self.push_scoped(payload, scope)?;
        }
        self.conn
            .execute(
                "INSERT INTO editor_handoff_receipts VALUES (?1,?2,?3,?4,strftime('%s','now'))",
                params![scope.destination, scope.owner, id, input_hash],
            )
            .map_err(AppError::Queue)?;
        tx.commit().map_err(AppError::Queue)?;
        Ok(!duplicate)
    }

    /// Capture commits its cursor in a different SQLite database. If the process
    /// dies after delivery but before marking the inbox, reconcile its immutable
    /// activity ID and wire revision under the same writer lock as enqueue.
    pub fn push_activity_unless_received(
        &self,
        payload: &serde_json::Value,
        scope: &QueueScope,
    ) -> Result<bool, AppError> {
        let id = payload["heartbeat_id"]
            .as_str()
            .filter(|id| id.starts_with("ai-activity:"))
            .ok_or_else(|| AppError::Validation("activity identity required".into()))?;
        let revision = payload["revision"].as_i64().unwrap_or(0);
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(AppError::Queue)?;
        let received: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM server_handoff_receipts
            WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3 AND revision=?4)",
                params![scope.destination, scope.owner, id, revision],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)?;
        if !received {
            self.push_scoped(payload, scope)?;
        }
        tx.commit().map_err(AppError::Queue)?;
        Ok(!received)
    }

    /// Queue a payload that is not eligible for delivery yet.
    ///
    /// A server that answers 429/503 with `Retry-After` is asking for that delay on
    /// the *first* attempt too, not only on a later flush; without this the row was
    /// immediately eligible and the next flush ignored the server's request.
    pub fn push_scoped_after(
        &self,
        payload: &serde_json::Value,
        scope: &QueueScope,
        retry_after_seconds: Option<u64>,
    ) -> Result<(), AppError> {
        let retry_delay = retry_after_seconds.unwrap_or(0).min(86_400) as i64;
        let json = serde_json::to_string(payload).map_err(AppError::Serde)?;
        let now = chrono::Utc::now().timestamp();
        let heartbeat_id = payload
            .get("heartbeat_id")
            .and_then(|value| value.as_str())
            .filter(|value| !value.trim().is_empty());
        let session_id = payload
            .get("session_id")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let entity = payload
            .get("entity")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let revision = payload
            .get("revision")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0)
            .min(i64::MAX as u64) as i64;
        if let Some(heartbeat_id) = heartbeat_id {
            let exists: bool = self
                .conn
                .query_row(
                    "SELECT EXISTS(
                         SELECT 1 FROM heartbeat_queue
                         WHERE destination = ?1 AND owner_scope = ?2
                           AND heartbeat_id = ?3 AND session_id = ?4
                           AND entity = ?5 AND revision = ?6
                     )",
                    params![
                        &scope.destination,
                        &scope.owner,
                        heartbeat_id,
                        session_id,
                        entity,
                        revision
                    ],
                    |row| row.get(0),
                )
                .map_err(AppError::Queue)?;
            if exists {
                return Ok(());
            }
        }

        self.conn
            .execute(
                "INSERT OR IGNORE INTO heartbeat_queue
                 (heartbeat_id, payload, created_at, destination, owner_scope,
                  session_id, entity, revision, next_retry_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                         strftime('%s', 'now') + ?9)",
                params![
                    heartbeat_id,
                    json,
                    now,
                    &scope.destination,
                    &scope.owner,
                    session_id,
                    entity,
                    revision,
                    retry_delay
                ],
            )
            .map_err(AppError::Queue)?;

        Ok(())
    }

    /// Persist the whole producer batch before acquiring its transport lease.
    /// The transaction also keeps another process from claiming half a batch.
    pub fn persist_and_claim_scoped(
        &self,
        payloads: &[serde_json::Value],
        scope: &QueueScope,
        owner: &str,
    ) -> Result<Vec<(i64, serde_json::Value)>, AppError> {
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        for payload in payloads {
            self.push_scoped(payload, scope)?;
            self.conn
                .execute(
                    "UPDATE heartbeat_queue SET lease_owner=?1,
                lease_until=strftime('%s','now')+?2
                WHERE destination=?3 AND owner_scope=?4 AND heartbeat_id=?5
                AND session_id=?6 AND entity=?7 AND revision=?8
                AND next_retry_at<=strftime('%s','now')
                AND (lease_owner IS NULL OR lease_until<=strftime('%s','now'))",
                    params![
                        owner,
                        FLUSH_LEASE_SECONDS,
                        scope.destination,
                        scope.owner,
                        payload
                            .get("heartbeat_id")
                            .and_then(serde_json::Value::as_str),
                        payload
                            .get("session_id")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(""),
                        payload
                            .get("entity")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(""),
                        payload
                            .get("revision")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(0)
                    ],
                )
                .map_err(AppError::Queue)?;
        }
        let rows = {
            let mut stmt = self
                .conn
                .prepare("SELECT id,payload FROM heartbeat_queue WHERE lease_owner=?1 ORDER BY id")
                .map_err(AppError::Queue)?;
            let raw = stmt
                .query_map([owner], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(AppError::Queue)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(AppError::Queue)?;
            raw.into_iter()
                .map(|(id, p)| Ok((id, serde_json::from_str(&p).map_err(AppError::Serde)?)))
                .collect::<Result<Vec<_>, AppError>>()?
        };
        tx.commit().map_err(AppError::Queue)?;
        Ok(rows)
    }

    pub fn contains_id(&self, id: i64) -> Result<bool, AppError> {
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM heartbeat_queue WHERE id=?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(AppError::Queue)
    }

    pub fn renew_claim(&self, owner: &str) -> Result<(), AppError> {
        self.conn
            .execute(
                "UPDATE heartbeat_queue SET lease_until=strftime('%s','now')+?2
            WHERE lease_owner=?1",
                params![owner, FLUSH_LEASE_SECONDS],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Preserve the pre-existing first-attempt schedule (immediately eligible,
    /// unless the server supplied Retry-After/auth deferral). Exponential retries
    /// start when a queued transport attempt fails.
    pub fn record_initial_failure(
        &self,
        id: i64,
        kind: &str,
        status: Option<u16>,
        code: &str,
        delay: Option<u64>,
    ) -> Result<(), AppError> {
        self.conn
            .execute(
                "UPDATE heartbeat_queue SET failure_kind=?2,failure_http_status=?3,failure_code=?4,
            failed_at=strftime('%s','now'),next_retry_at=strftime('%s','now')+?5,
            retry_after_until=CASE WHEN ?5>0 THEN strftime('%s','now')+?5 ELSE 0 END WHERE id=?1",
                params![id, kind, status, code, delay.unwrap_or(0).min(86400) as i64],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    pub fn record_row_failure(
        &self,
        id: i64,
        kind: &str,
        status: Option<u16>,
        code: &str,
        delay: Option<u64>,
    ) -> Result<(), AppError> {
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        self.mark_retry_after(id, delay)?;
        self.conn
            .execute(
                "UPDATE heartbeat_queue SET failure_kind=?2,failure_http_status=?3,
            failure_code=?4,failed_at=strftime('%s','now'),retry_after_until=?5 WHERE id=?1",
                params![
                    id,
                    kind,
                    status,
                    code,
                    delay
                        .map(|s| Utc::now().timestamp() + s.min(86400) as i64)
                        .unwrap_or(0)
                ],
            )
            .map_err(AppError::Queue)?;
        tx.commit().map_err(AppError::Queue)?;
        Ok(())
    }

    /// Only a confirmed heartbeat POST unlocks a bounded network recovery probe.
    /// Unknown legacy deferrals, auth, throttling and Retry-After stay untouched.
    pub fn prepare_recovery_scoped(&self, scope: &QueueScope) -> Result<bool, AppError> {
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        self.conn.execute("INSERT OR IGNORE INTO delivery_recovery_state(destination,owner_scope) VALUES (?1,?2)",params![scope.destination,scope.owner]).map_err(AppError::Queue)?;
        let changed=self.conn.execute("UPDATE delivery_recovery_state SET last_probe_at=strftime('%s','now')
            WHERE destination=?1 AND owner_scope=?2 AND last_probe_at<=strftime('%s','now')-60
            AND EXISTS(SELECT 1 FROM heartbeat_queue q JOIN delivery_queue_state s ON s.queue_id=?3
                WHERE q.destination=?1 AND q.owner_scope=?2 AND s.last_successful_delivery_at>=q.failed_at
                AND q.failure_kind IN ('network','server_error') AND (q.failure_http_status IS NULL OR q.failure_http_status>=500)
                AND q.retry_after_until<=strftime('%s','now') AND q.next_retry_at>strftime('%s','now')
                AND (q.lease_owner IS NULL OR q.lease_until<=strftime('%s','now')))",params![scope.destination,scope.owner,opaque_queue_id(scope)]).map_err(AppError::Queue)?;
        let promoted = if changed > 0 {
            self.conn.execute("UPDATE heartbeat_queue SET next_retry_at=strftime('%s','now') WHERE id IN (
                SELECT q.id FROM heartbeat_queue q JOIN delivery_queue_state s ON s.queue_id=?3
                WHERE q.destination=?1 AND q.owner_scope=?2 AND s.last_successful_delivery_at>=q.failed_at
                AND q.failure_kind IN ('network','server_error') AND (q.failure_http_status IS NULL OR q.failure_http_status>=500)
                AND q.retry_after_until<=strftime('%s','now') AND q.next_retry_at>strftime('%s','now')
                AND (q.lease_owner IS NULL OR q.lease_until<=strftime('%s','now')) ORDER BY q.created_at,q.id LIMIT 100)",params![scope.destination,scope.owner,opaque_queue_id(scope)]).map_err(AppError::Queue)?
        } else {
            0
        };
        tx.commit().map_err(AppError::Queue)?;
        Ok(promoted > 0)
    }

    pub fn record_accepted(
        &self,
        scope: &QueueScope,
        count: usize,
        recovery: bool,
    ) -> Result<(), AppError> {
        self.record_scope_delivery_success(scope)?;
        self.conn.execute("INSERT INTO delivery_recovery_state(destination,owner_scope,accepted_total) VALUES (?1,?2,?3)
            ON CONFLICT(destination,owner_scope) DO UPDATE SET accepted_total=accepted_total+excluded.accepted_total",
            params![scope.destination,scope.owner,count as i64]).map_err(AppError::Queue)?;
        if recovery {
            self.conn.execute("UPDATE heartbeat_queue SET next_retry_at=strftime('%s','now') WHERE destination=?1 AND owner_scope=?2
                AND failure_kind IN ('network','server_error') AND (failure_http_status IS NULL OR failure_http_status>=500)
                AND retry_after_until<=strftime('%s','now') AND (lease_owner IS NULL OR lease_until<=strftime('%s','now'))
                AND EXISTS(SELECT 1 FROM delivery_recovery_state WHERE destination=?1 AND owner_scope=?2
                    AND last_probe_at>0 AND last_probe_at>=strftime('%s','now')-60)",params![scope.destination,scope.owner]).map_err(AppError::Queue)?;
        }
        Ok(())
    }

    pub fn delivery_details_scoped(
        &self,
        scope: &QueueScope,
    ) -> Result<DeliveryQueueDetails, AppError> {
        let status = self.status_scoped(scope)?;
        let (next,event):(Option<i64>,Option<f64>)=self.conn.query_row("SELECT MIN(CASE WHEN next_retry_at>strftime('%s','now') THEN next_retry_at END),
            MIN(json_extract(payload,'$.time')) FROM heartbeat_queue WHERE destination=?1 AND owner_scope=?2",
            params![scope.destination,scope.owner],|r|Ok((r.get(0)?,r.get(1)?))).map_err(AppError::Queue)?;
        let accepted=self.conn.query_row("SELECT accepted_total FROM delivery_recovery_state WHERE destination=?1 AND owner_scope=?2",params![scope.destination,scope.owner],|r|r.get::<_,i64>(0)).optional().map_err(AppError::Queue)?.unwrap_or(0);
        let row_failure = self.conn.query_row("SELECT failure_kind,failure_http_status,failure_code,failed_at FROM heartbeat_queue
            WHERE destination=?1 AND owner_scope=?2 AND failure_kind IS NOT NULL ORDER BY failed_at DESC,id DESC LIMIT 1",
            params![scope.destination,scope.owner],|r|Ok(DeliveryErrorSummary { kind:r.get(0)?,http_status:r.get(1)?,message_code:r.get(2)?,failed_at:DateTime::from_timestamp(r.get(3)?,0).unwrap_or_else(Utc::now) }))
            .optional().map_err(AppError::Queue)?;
        let failure =
            row_failure.or(self
                .delivery_failure_for(scope)?
                .map(|f| DeliveryErrorSummary {
                    kind: f.kind,
                    http_status: f.http_status,
                    message_code: f.message_code,
                    failed_at: DateTime::from_timestamp(f.last_attempt_at, 0)
                        .unwrap_or_else(Utc::now),
                }));
        Ok(DeliveryQueueDetails {
            eligible: status.eligible.min(u32::MAX as usize) as u32,
            leased: status.leased.min(u32::MAX as usize) as u32,
            next_retry_at: next.and_then(|t| DateTime::from_timestamp(t, 0)),
            oldest_event_at: event.and_then(|t| DateTime::from_timestamp(t as i64, 0)),
            accepted_total: accepted.max(0) as u64,
            backlog_error: failure,
        })
    }

    /// ดึง heartbeats ทั้งหมดที่ค้างอยู่
    pub fn pop_all(&self) -> Result<Vec<(i64, serde_json::Value)>, AppError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, payload FROM heartbeat_queue
                 WHERE next_retry_at <= strftime('%s', 'now')
                 ORDER BY created_at ASC",
            )
            .map_err(AppError::Queue)?;

        let rows = stmt
            .query_map([], |row| {
                let id: i64 = row.get(0)?;
                let json: String = row.get(1)?;
                Ok((id, json))
            })
            .map_err(AppError::Queue)?;

        let mut result = vec![];
        for row in rows {
            let (id, json) = row.map_err(AppError::Queue)?;
            let value: serde_json::Value = serde_json::from_str(&json).map_err(AppError::Serde)?;
            result.push((id, value));
        }

        Ok(result)
    }

    /// Atomically lease one bounded delivery batch for this exact owner and origin.
    /// Expired leases are reclaimable after a crashed process.
    pub fn claim_batch_scoped(
        &self,
        scope: &QueueScope,
        lease_owner: &str,
    ) -> Result<Vec<(i64, serde_json::Value)>, AppError> {
        self.conn
            .execute(
                "UPDATE heartbeat_queue
                 SET lease_owner = ?1, lease_until = strftime('%s', 'now') + ?2
                 WHERE id IN (
                     SELECT id FROM heartbeat_queue
                     WHERE destination = ?3 AND owner_scope = ?4
                       AND next_retry_at <= strftime('%s', 'now')
                       AND (lease_owner IS NULL OR lease_until <= strftime('%s', 'now'))
                     ORDER BY created_at ASC, heartbeat_id ASC, revision ASC, id ASC
                     LIMIT ?5
                 )",
                params![
                    lease_owner,
                    FLUSH_LEASE_SECONDS,
                    &scope.destination,
                    &scope.owner,
                    FLUSH_BATCH_SIZE as i64
                ],
            )
            .map_err(AppError::Queue)?;

        let mut statement = self
            .conn
            .prepare(
                "SELECT id, payload FROM heartbeat_queue
                 WHERE lease_owner = ?1
                 ORDER BY created_at ASC, heartbeat_id ASC, revision ASC, id ASC",
            )
            .map_err(AppError::Queue)?;
        let claimed = statement
            .query_map(params![lease_owner], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(AppError::Queue)?
            .map(|row| {
                let (id, payload) = row.map_err(AppError::Queue)?;
                let value = serde_json::from_str(&payload).map_err(AppError::Serde)?;
                Ok((id, value))
            })
            .collect();
        claimed
    }

    pub fn release_claim(&self, lease_owner: &str) -> Result<(), AppError> {
        self.conn
            .execute(
                "UPDATE heartbeat_queue SET lease_owner = NULL, lease_until = 0
                 WHERE lease_owner = ?1",
                params![lease_owner],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Delay a failed row with bounded exponential backoff. The payload remains in
    /// SQLite and is eligible again after 60s, 120s, 240s ... up to one hour.
    pub fn mark_retry(&self, id: i64) -> Result<(), AppError> {
        self.mark_retry_after(id, None)
    }

    /// Retry with a server-provided `Retry-After` delay when present, otherwise
    /// use the bounded local exponential schedule.
    pub fn mark_retry_after(
        &self,
        id: i64,
        retry_after_seconds: Option<u64>,
    ) -> Result<(), AppError> {
        if let Some(delay) = retry_after_seconds {
            let delay = delay.min(86_400);
            self.conn
                .execute(
                    "UPDATE heartbeat_queue
                     SET retry_count = retry_count + 1,
                         next_retry_at = strftime('%s', 'now') + ?1,
                         lease_owner = NULL,
                         lease_until = 0
                     WHERE id = ?2",
                    params![delay as i64, id],
                )
                .map_err(AppError::Queue)?;
            return Ok(());
        }
        self.conn
            .execute(
                "UPDATE heartbeat_queue
                 SET retry_count = retry_count + 1,
                     next_retry_at = strftime('%s', 'now') +
                       CASE
                         WHEN retry_count < 1 THEN 60
                         WHEN retry_count < 2 THEN 120
                         WHEN retry_count < 3 THEN 240
                         WHEN retry_count < 4 THEN 480
                         WHEN retry_count < 5 THEN 960
                         WHEN retry_count < 6 THEN 1920
                         ELSE 3600
                       END,
                     lease_owner = NULL,
                     lease_until = 0
                 WHERE id = ?1",
                params![id],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    pub fn due_readbacks(&self, scope: &QueueScope) -> Result<Vec<(String, u32)>, AppError> {
        let mut query = self
            .conn
            .prepare(
                "SELECT heartbeat_id,revision FROM heartbeat_readback_pending
            WHERE destination=?1 AND owner_scope=?2 AND due<=strftime('%s','now')
            ORDER BY due,accepted_at LIMIT 100",
            )
            .map_err(AppError::Queue)?;
        let rows = query
            .query_map(params![scope.destination, scope.owner], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(AppError::Queue)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::Queue)
    }

    /// Identifiers returned by the server are never used as update keys.
    /// A missing result (including ingestion lag) is reason to check, not resend.
    pub fn record_readbacks(
        &self,
        scope: &QueueScope,
        requested: &[(String, u32)],
        body: &serde_json::Value,
    ) -> Result<(), AppError> {
        let rows = body["data"]["results"].as_array();
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        for (id, rev) in requested {
            let mut matches = rows.into_iter().flatten().filter(|row| {
                row["heartbeat_id"].as_str() == Some(id.as_str())
                    && row["requested_revision"].as_u64() == Some(u64::from(*rev))
            });
            let result = match (matches.next(), matches.next()) {
                (Some(row), None) => {
                    match (row["status"].as_str(), row["canonical_revision"].as_u64()) {
                        (Some("found"), Some(n)) if n == u64::from(*rev) => "found",
                        (Some("superseded"), Some(n)) if n > u64::from(*rev) => "superseded",
                        (Some("conflict"), _) => "conflict",
                        (Some("missing"), _) => "missing",
                        _ => "unavailable",
                    }
                }
                _ => "unavailable",
            };
            if matches!(result, "found" | "superseded") {
                tx.execute("DELETE FROM heartbeat_readback_pending WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3 AND revision=?4",
                    params![scope.destination,scope.owner,id,rev]).map_err(AppError::Queue)?;
            } else {
                tx.execute("UPDATE heartbeat_readback_pending SET result=?5,due=strftime('%s','now')+
                    CASE WHEN ?5='conflict' OR accepted_at<strftime('%s','now')-3600 THEN 3600 ELSE 60 END
                    WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3 AND revision=?4",
                    params![scope.destination,scope.owner,id,rev,result]).map_err(AppError::Queue)?;
            }
        }
        tx.commit().map_err(AppError::Queue)
    }

    pub fn readback_health(&self, scope: &QueueScope) -> Result<PipelineStageHealth, AppError> {
        let (pending,unresolved,oldest,unavailable):(u32,u32,Option<i64>,bool)=self.conn.query_row(
            "SELECT count(*),count(CASE WHEN result='conflict' OR
                (result='missing' AND accepted_at <= strftime('%s','now')-300)
                THEN 1 END),min(accepted_at),
            count(CASE WHEN result='unavailable' THEN 1 END)>0 FROM heartbeat_readback_pending WHERE destination=?1 AND owner_scope=?2",
            params![scope.destination,scope.owner],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(AppError::Queue)?;
        Ok(PipelineStageHealth {
            adapter_id: "all".into(),
            execution_surface: "unknown".into(),
            stage: "server_delivery".into(),
            status: if unresolved > 0 {
                "unresolved"
            } else if unavailable {
                "unavailable"
            } else if pending > 0 {
                "pending"
            } else {
                "observed"
            }
            .into(),
            pending: Some(pending),
            failure_count: unresolved,
            last_observed_at: Some(Utc::now()),
            oldest_pending_at: oldest.and_then(|t| DateTime::from_timestamp(t, 0)),
            error_code: None,
            version: env!("CARGO_PKG_VERSION").into(),
        })
    }

    pub fn inspect_server_receipts_at(
        path: &std::path::Path,
        scope: &QueueScope,
        records: &[(String, u32)],
    ) -> Result<Vec<serde_json::Value>, AppError> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(AppError::Queue)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(AppError::Queue)?;
        let table: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='server_handoff_receipts' AND type='table')",[],|r|r.get(0)).map_err(AppError::Queue)?;
        records.iter().map(|(id,revision)| {
            let accepted_at:Option<i64> = if table { conn.query_row("SELECT accepted_at FROM server_handoff_receipts WHERE destination=?1 AND owner_scope=?2 AND heartbeat_id=?3 AND revision=?4",params![scope.destination,scope.owner,id,revision],|r|r.get(0)).optional().map_err(AppError::Queue)? } else {None};
            Ok(serde_json::json!({"heartbeat_id":id,"revision":revision,"server_ack":if accepted_at.is_some(){"ingress_accepted"}else{"unconfirmed"},"accepted_at":accepted_at,"canonical_readback":"unconfirmed"}))
        }).collect()
    }

    /// An old-key receipt is readable only with recorded same-account and
    /// same-origin proof. Querying it never rebinds or mutates the queue.
    pub fn inspect_verified_server_receipts_at(
        path: &std::path::Path,
        current: &QueueScope,
        requested_scope_id: &str,
        records: &[(String, u32)],
    ) -> Result<Vec<serde_json::Value>, AppError> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(AppError::Queue)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))
            .map_err(AppError::Queue)?;
        let _snapshot = conn.unchecked_transaction().map_err(AppError::Queue)?;
        let scope = Self::resolve_verified_journal_scope(&conn, current, requested_scope_id)?;
        let table: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='server_handoff_receipts' AND type='table')",[],|r|r.get(0)).map_err(AppError::Queue)?;
        records.iter().map(|(id, revision)| {
            let accepted_at: Option<i64> = if table {
                conn.query_row("SELECT min(accepted_at) FROM server_handoff_receipts WHERE destination=?1 AND owner_scope IN (?2,?3) AND heartbeat_id=?4 AND revision=?5",params![scope.destination,scope.owner,current.owner,id,revision],|r|r.get(0)).map_err(AppError::Queue)?
            } else { None };
            Ok(serde_json::json!({"heartbeat_id":id,"revision":revision,"server_ack":if accepted_at.is_some(){"ingress_accepted"}else{"unconfirmed"},"accepted_at":accepted_at,"canonical_readback":"unconfirmed"}))
        }).collect()
    }

    /// Persist HTTP ingress acknowledgement and dequeue atomically. This ledger
    /// deliberately does not claim canonical materialization/readback.
    pub fn acknowledge_server_and_remove(
        &self,
        id: i64,
        lease_owner: &str,
        expected: &serde_json::Value,
    ) -> Result<bool, AppError> {
        // Stored JSON may use a different floating-point or whitespace spelling
        // than Value's serializer. Compare the same parsed payload as the request,
        // then guard DELETE by the original bytes inside one write transaction.
        let tx = rusqlite::Transaction::new_unchecked(
            &self.conn,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(AppError::Queue)?;
        let payload: Option<String> = tx
            .query_row(
                "SELECT payload FROM heartbeat_queue WHERE id=?1 AND lease_owner=?2",
                params![id, lease_owner],
                |row| row.get(0),
            )
            .optional()
            .map_err(AppError::Queue)?;
        let Some(payload) = payload else {
            tx.commit().map_err(AppError::Queue)?;
            return Ok(false);
        };
        let actual: serde_json::Value = serde_json::from_str(&payload).map_err(AppError::Serde)?;
        if &actual != expected {
            tx.commit().map_err(AppError::Queue)?;
            return Ok(false);
        }
        tx.execute("INSERT INTO server_handoff_receipts (destination,owner_scope,heartbeat_id,revision,accepted_at)
            SELECT destination,owner_scope,heartbeat_id,COALESCE(json_extract(payload,'$.revision'),0),strftime('%s','now')
            FROM heartbeat_queue WHERE id=?1 AND lease_owner=?2 AND payload=?3 AND heartbeat_id IS NOT NULL
            ON CONFLICT(destination,owner_scope,heartbeat_id,revision) DO NOTHING",params![id, lease_owner, payload]).map_err(AppError::Queue)?;
        let removed = tx
            .execute(
                "DELETE FROM heartbeat_queue WHERE id=?1 AND lease_owner=?2 AND payload=?3
                 AND (heartbeat_id IS NULL OR EXISTS (
                    SELECT 1 FROM server_handoff_receipts r
                    WHERE r.destination=heartbeat_queue.destination AND r.owner_scope=heartbeat_queue.owner_scope
                    AND r.heartbeat_id=heartbeat_queue.heartbeat_id
                    AND r.revision=COALESCE(json_extract(heartbeat_queue.payload,'$.revision'),0)))",
                params![id, lease_owner, payload],
            )
            .map_err(AppError::Queue)?;
        tx.commit().map_err(AppError::Queue)?;
        Ok(removed == 1)
    }

    /// ลบ heartbeat ที่ส่งสำเร็จแล้วออกจาก queue
    pub fn remove(&self, id: i64) -> Result<(), AppError> {
        self.conn
            .execute("DELETE FROM heartbeat_queue WHERE id = ?1", params![id])
            .map_err(AppError::Queue)?;

        Ok(())
    }

    /// Move a permanently malformed row out of the live queue without erasing the
    /// only recoverable copy of its payload.
    pub fn dead_letter(&self, id: i64, reason: &str) -> Result<(), AppError> {
        let transaction = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        transaction
            .execute(
                "INSERT INTO heartbeat_dead_letter
                 (heartbeat_id, payload, destination, owner_scope, reason, failed_at)
                 SELECT heartbeat_id, payload, destination, owner_scope, ?1,
                        strftime('%s', 'now')
                 FROM heartbeat_queue WHERE id = ?2",
                params![reason, id],
            )
            .map_err(AppError::Queue)?;
        transaction
            .execute("DELETE FROM heartbeat_queue WHERE id = ?1", params![id])
            .map_err(AppError::Queue)?;
        transaction.commit().map_err(AppError::Queue)?;
        Ok(())
    }

    pub fn dead_letter_len(&self) -> Result<usize, AppError> {
        self.conn
            .query_row("SELECT COUNT(*) FROM heartbeat_dead_letter", [], |row| {
                row.get(0)
            })
            .map_err(AppError::Queue)
    }

    /// จำนวน heartbeats ที่ค้างอยู่
    pub fn len(&self) -> Result<usize, AppError> {
        let count: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM heartbeat_queue", [], |row| row.get(0))
            .map_err(AppError::Queue)?;

        Ok(count)
    }

    pub fn len_scoped(&self, scope: &QueueScope) -> Result<usize, AppError> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM heartbeat_queue
                 WHERE destination = ?1 AND owner_scope = ?2",
                params![&scope.destination, &scope.owner],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)
    }

    /// Rows this scope could deliver right now: not leased and past their retry
    /// deadline. `len_scoped` counts the backlog; this counts what a flush would
    /// actually pick up, which is what "the queue is stuck" versus "waiting on a
    /// backoff" means to a user.
    pub fn eligible_len_scoped(&self, scope: &QueueScope) -> Result<usize, AppError> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM heartbeat_queue
                 WHERE destination = ?1 AND owner_scope = ?2
                   AND next_retry_at <= strftime('%s', 'now')
                   AND (lease_owner IS NULL OR lease_until <= strftime('%s', 'now'))",
                params![&scope.destination, &scope.owner],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)
    }

    /// Return all queue counters in one read transaction so `sync --json` does
    /// not report a mixture of states while another short-lived CLI is writing.
    pub fn status_scoped(&self, scope: &QueueScope) -> Result<QueueStatus, AppError> {
        self.conn
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM heartbeat_queue
                     WHERE destination = ?1 AND owner_scope = ?2)
                      + (SELECT COUNT(*) FROM line_measurement_outbox
                         WHERE destination = ?1 AND owner_scope = ?2),
                    (SELECT COUNT(*) FROM heartbeat_queue
                     WHERE destination = ?1 AND owner_scope = ?2
                       AND next_retry_at <= strftime('%s', 'now')
                       AND (lease_owner IS NULL OR lease_until <= strftime('%s', 'now'))),
                    (SELECT COUNT(*) FROM heartbeat_queue
                     WHERE destination = ?1 AND owner_scope = ?2
                       AND lease_owner IS NOT NULL
                       AND lease_until > strftime('%s', 'now')),
                    (SELECT COUNT(*) FROM heartbeat_queue
                     WHERE destination = ?1 AND owner_scope = ?2
                       AND retry_count > 0),
                    (SELECT COUNT(*) FROM heartbeat_dead_letter
                     WHERE destination = ?1 AND owner_scope = ?2),
                    (SELECT MIN(created_at) FROM (
                        SELECT created_at FROM heartbeat_queue
                         WHERE destination = ?1 AND owner_scope = ?2
                        UNION ALL
                        SELECT created_at FROM line_measurement_outbox
                         WHERE destination = ?1 AND owner_scope = ?2
                    )),
                    (SELECT COUNT(*) FROM line_measurement_outbox
                     WHERE destination = ?1 AND owner_scope = ?2),
                    (SELECT last_successful_delivery_at FROM delivery_queue_state
                     WHERE queue_id = ?3)",
                params![&scope.destination, &scope.owner, opaque_queue_id(scope)],
                |row| {
                    Ok(QueueStatus {
                        pending: row.get(0)?,
                        eligible: row.get(1)?,
                        leased: row.get(2)?,
                        retry: row.get(3)?,
                        dead_letter: row.get(4)?,
                        line_metrics_pending: row.get(6)?,
                        oldest_pending_at: row.get(5)?,
                        last_successful_delivery_at: row.get(7)?,
                    })
                },
            )
            .map_err(AppError::Queue)
    }

    /// Retain a full heartbeat revision locally when a server has not advertised
    /// support for its versioned line metric contract. The retry is idempotent by
    /// heartbeat identity and never overwrites a different correction for that ID.
    pub fn retain_line_measurement_scoped(
        &self,
        scope: &QueueScope,
        payload: &serde_json::Value,
    ) -> Result<bool, AppError> {
        let Some(object) = payload.as_object() else {
            return Err(AppError::Validation(
                "line measurement payload must be a JSON object".to_string(),
            ));
        };
        if object
            .get("line_metric_version")
            .and_then(serde_json::Value::as_str)
            != Some("editor-before-after-v1")
        {
            return Ok(false);
        }
        let heartbeat_id = object
            .get("heartbeat_id")
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                AppError::Validation(
                    "versioned line metrics require a stable heartbeat_id".to_string(),
                )
            })?;
        let revision = object
            .get("revision")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        let next_revision = revision
            .checked_add(1)
            .filter(|revision| *revision <= 1_000_000)
            .ok_or_else(|| {
                AppError::Validation("line measurement revision limit reached".to_string())
            })?;
        let mut correction = payload.clone();
        correction
            .as_object_mut()
            .expect("payload was checked as object")
            .insert(
                "revision".to_string(),
                serde_json::Value::Number(next_revision.into()),
            );
        let encoded = serde_json::to_string(&correction)?;
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT payload FROM line_measurement_outbox
                 WHERE destination = ?1 AND owner_scope = ?2 AND heartbeat_id = ?3",
                params![&scope.destination, &scope.owner, heartbeat_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(AppError::Queue)?;
        if let Some(existing) = existing {
            if existing != encoded {
                // Keep the retained correction and quarantine the differing one. A
                // line-count disagreement must never stop time heartbeats from flushing.
                self.conn
                    .execute(
                        "INSERT OR IGNORE INTO line_measurement_conflicts
                            (destination, owner_scope, heartbeat_id, payload, detected_at)
                         VALUES (?1, ?2, ?3, ?4, strftime('%s', 'now'))",
                        params![&scope.destination, &scope.owner, heartbeat_id, encoded],
                    )
                    .map_err(AppError::Queue)?;
            }
            return Ok(false);
        }
        self.conn
            .execute(
                "INSERT INTO line_measurement_outbox
                    (destination, owner_scope, heartbeat_id, payload, created_at)
                 VALUES (?1, ?2, ?3, ?4, strftime('%s', 'now'))",
                params![&scope.destination, &scope.owner, heartbeat_id, encoded],
            )
            .map_err(AppError::Queue)?;
        Ok(true)
    }

    pub fn pending_line_measurements_scoped(
        &self,
        scope: &QueueScope,
        limit: usize,
    ) -> Result<Vec<(i64, serde_json::Value)>, AppError> {
        let mut statement = self
            .conn
            .prepare(
                "SELECT id, payload FROM line_measurement_outbox
                 WHERE destination = ?1 AND owner_scope = ?2 AND base_accepted = 1
                 ORDER BY created_at ASC, heartbeat_id ASC LIMIT ?3",
            )
            .map_err(AppError::Queue)?;
        let rows = statement
            .query_map(
                params![&scope.destination, &scope.owner, limit.min(500) as i64],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(AppError::Queue)?
            .map(|row| {
                let (id, payload) = row.map_err(AppError::Queue)?;
                Ok((id, serde_json::from_str(&payload)?))
            })
            .collect();
        rows
    }

    /// Mark the time-bearing base heartbeat as accepted. A retained higher revision
    /// must not be sent before its base exists on the server.
    pub fn mark_line_measurement_base_accepted(
        &self,
        scope: &QueueScope,
        heartbeat_id: &str,
    ) -> Result<(), AppError> {
        self.conn
            .execute(
                "UPDATE line_measurement_outbox SET base_accepted = 1
                 WHERE destination = ?1 AND owner_scope = ?2 AND heartbeat_id = ?3",
                params![&scope.destination, &scope.owner, heartbeat_id],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    pub fn remove_pending_line_measurement(&self, id: i64) -> Result<(), AppError> {
        self.conn
            .execute("DELETE FROM line_measurement_outbox WHERE id = ?1", [id])
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Stable opaque installation identity shared by capture and delivery diagnostics.
    pub fn device_id(&self) -> Result<String, AppError> {
        let candidate_device_id = Uuid::new_v4().to_string();
        self.conn
            .execute(
                "INSERT OR IGNORE INTO delivery_device_state(singleton, device_id)
                 VALUES (1, ?1)",
                [&candidate_device_id],
            )
            .map_err(AppError::Queue)?;
        let device_id: String = self
            .conn
            .query_row(
                "SELECT device_id FROM delivery_device_state WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)?;
        Ok(device_id)
    }

    /// Capture and reserve an ordered, throttled queue snapshot for the authenticated
    /// delivery scope. Returning `None` means another process uploaded (or attempted)
    /// this queue within the last minute. The counters and timestamps are read from
    /// SQLite; callers must not substitute zero when this method fails.
    pub fn capture_delivery_snapshot_scoped(
        &self,
        scope: &QueueScope,
    ) -> Result<Option<DeliveryQueueSnapshot>, AppError> {
        Ok(self
            .reserve_delivery_snapshot_scoped(scope, "", false)?
            .map(|reserved| reserved.snapshot))
    }

    pub fn capture_delivery_snapshot_force_scoped(
        &self,
        scope: &QueueScope,
    ) -> Result<Option<DeliveryQueueSnapshot>, AppError> {
        Ok(self
            .reserve_delivery_snapshot_scoped(scope, "", true)?
            .map(|reserved| reserved.snapshot))
    }

    /// Reserves a status upload. An identical state uploads at most once a minute;
    /// a state the server has not yet accepted goes out at once, and is retried at
    /// most every few seconds while its upload is unconfirmed. `local_state` is the
    /// caller's metadata-only summary of capture and editor health, which belongs to
    /// the same state. Call [`Self::record_delivery_snapshot_uploaded`] once the
    /// server accepts the snapshot.
    pub fn reserve_delivery_snapshot_scoped(
        &self,
        scope: &QueueScope,
        local_state: &str,
        force: bool,
    ) -> Result<Option<ReservedDeliverySnapshot>, AppError> {
        let tx = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        // Acquire the writer reservation before reading counters: all fields and
        // the sequence then describe one consistent SQLite snapshot.
        let device_id = self.device_id()?;
        let queue_id = opaque_queue_id(scope);
        let status = self.status_scoped(scope)?;
        let now = Utc::now();
        // The snapshot reports the time-heartbeat backlog only. Retained line-metric
        // corrections stay visible locally (`line_metrics_pending`) but must not make
        // fully delivered time look like an old, critical backlog.
        let heartbeat_pending = status.pending.saturating_sub(status.line_metrics_pending);
        let oldest_pending: Option<i64> = self
            .conn
            .query_row(
                "SELECT MIN(created_at) FROM heartbeat_queue
                 WHERE destination = ?1 AND owner_scope = ?2",
                params![&scope.destination, &scope.owner],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)?;
        let last_successful: Option<i64> = self
            .conn
            .query_row(
                "SELECT last_successful_delivery_at FROM delivery_queue_state
                 WHERE queue_id = ?1",
                [&queue_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(AppError::Queue)?
            .flatten();

        let now_seconds = now.timestamp();
        let fingerprint = format!(
            "queue:{heartbeat_pending}/{}/{}/{}|{local_state}",
            status.retry,
            status.dead_letter,
            oldest_pending.map_or_else(|| "-".to_string(), |seconds| seconds.to_string()),
        );
        self.conn
            .execute(
                "INSERT OR IGNORE INTO delivery_queue_state(queue_id, sequence, last_attempt_at)
                 VALUES (?1, 0, 0)",
                [&queue_id],
            )
            .map_err(AppError::Queue)?;
        let reserved = self
            .conn
            .execute(
                "UPDATE delivery_queue_state
                 SET sequence = sequence + 1, last_attempt_at = ?2, attempted_fingerprint = ?5
                 WHERE queue_id = ?1 AND (
                     ?4
                     OR last_attempt_at <= ?3
                     OR (COALESCE(uploaded_fingerprint, '') <> ?5
                         AND (COALESCE(attempted_fingerprint, '') <> ?5
                              OR last_attempt_at <= ?6)))",
                params![
                    &queue_id,
                    now_seconds,
                    now_seconds.saturating_sub(SNAPSHOT_IDENTICAL_INTERVAL_SECONDS),
                    force,
                    &fingerprint,
                    now_seconds.saturating_sub(SNAPSHOT_UNCONFIRMED_RETRY_SECONDS),
                ],
            )
            .map_err(AppError::Queue)?;
        if reserved == 0 {
            return Ok(None);
        }
        let sequence: i64 = self
            .conn
            .query_row(
                "SELECT sequence FROM delivery_queue_state WHERE queue_id = ?1",
                [&queue_id],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)?;

        let snapshot = DeliveryQueueSnapshot {
            schema_version: 2,
            device_id,
            queue_id,
            sequence: sequence.max(0) as u64,
            captured_at: now,
            read_status: QueueReadStatus::Available,
            pending: Some(heartbeat_pending.min(u32::MAX as usize) as u32),
            retry: Some(status.retry.min(u32::MAX as usize) as u32),
            dead_letter: Some(status.dead_letter.min(u32::MAX as usize) as u32),
            oldest_pending_at: oldest_pending
                .and_then(|seconds| DateTime::from_timestamp(seconds, 0)),
            last_successful_delivery_at: last_successful
                .and_then(|seconds| DateTime::from_timestamp(seconds, 0)),
            details: Some(self.delivery_details_scoped(scope)?),
            capture: None,
        };
        tx.commit().map_err(AppError::Queue)?;
        Ok(Some(ReservedDeliverySnapshot {
            snapshot,
            fingerprint,
        }))
    }

    /// Records that the server accepted a reserved snapshot. A slower, older upload
    /// finishing after a newer one does not overwrite the newer record.
    pub fn record_delivery_snapshot_uploaded(
        &self,
        scope: &QueueScope,
        reserved: &ReservedDeliverySnapshot,
    ) -> Result<(), AppError> {
        self.conn
            .execute(
                "UPDATE delivery_queue_state
                 SET uploaded_fingerprint = ?2, uploaded_sequence = ?3
                 WHERE queue_id = ?1 AND uploaded_sequence <= ?3",
                params![
                    opaque_queue_id(scope),
                    &reserved.fingerprint,
                    reserved.snapshot.sequence.min(i64::MAX as u64) as i64
                ],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Persist the local confirmation time after a server accepts all rows in the
    /// scope. This timestamp is included in the next queue snapshot.
    pub fn record_scope_delivery_success(&self, scope: &QueueScope) -> Result<(), AppError> {
        let queue_id = opaque_queue_id(scope);
        let now = Utc::now().timestamp();
        self.conn
            .execute(
                "INSERT INTO delivery_queue_state
                    (queue_id, sequence, last_attempt_at, last_successful_delivery_at)
                 VALUES (?1, 0, 0, ?2)
                 ON CONFLICT(queue_id) DO UPDATE SET
                    last_successful_delivery_at = MAX(
                        COALESCE(delivery_queue_state.last_successful_delivery_at, 0),
                        excluded.last_successful_delivery_at
                    )",
                params![queue_id, now],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Record why delivery failed for exactly this origin + owner.
    ///
    /// `consecutive_failures` keeps counting while the same scope keeps failing and
    /// resets when it is cleared, so a single blip is distinguishable from an
    /// outage. `detail` is bounded and only ever a local diagnostic: user-facing
    /// decisions use `kind`/`http_status`/`message_code`.
    pub fn record_delivery_failure(
        &self,
        scope: &QueueScope,
        failure: &DeliveryFailureRecord,
    ) -> Result<(), AppError> {
        let detail: Option<String> = failure
            .detail
            .as_deref()
            .map(|detail| detail.chars().take(512).collect());
        self.conn
            .execute(
                "INSERT INTO delivery_state
                 (destination, owner_scope, kind, http_status, message_code,
                  sanitized_detail, recorded_at, last_attempt_at, consecutive_failures)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, strftime('%s', 'now'),
                         strftime('%s', 'now'), 1)
                 ON CONFLICT(destination, owner_scope) DO UPDATE SET
                     kind = excluded.kind,
                     http_status = excluded.http_status,
                     message_code = excluded.message_code,
                     sanitized_detail = excluded.sanitized_detail,
                     last_attempt_at = excluded.last_attempt_at,
                     -- A different failure starts its own streak; the same one continues.
                     recorded_at = CASE
                         WHEN delivery_state.kind = excluded.kind
                         THEN delivery_state.recorded_at ELSE excluded.recorded_at END,
                     consecutive_failures = CASE
                         WHEN delivery_state.kind = excluded.kind
                         THEN delivery_state.consecutive_failures + 1 ELSE 1 END",
                params![
                    &scope.destination,
                    &scope.owner,
                    &failure.kind,
                    failure.http_status.map(i64::from),
                    &failure.message_code,
                    detail
                ],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Clear this scope's failure, optionally only when it is one of `kinds`.
    ///
    /// A successful *probe* proves reachability, so it may clear a network or
    /// server failure — but not a 401/402, which only a successful delivery (or a
    /// repaired credential/entitlement) resolves. Returns whether a row was cleared.
    pub fn clear_delivery_failure(
        &self,
        scope: &QueueScope,
        kinds: Option<&[&str]>,
    ) -> Result<bool, AppError> {
        let cleared = match kinds {
            None => self
                .conn
                .execute(
                    "DELETE FROM delivery_state WHERE destination = ?1 AND owner_scope = ?2",
                    params![&scope.destination, &scope.owner],
                )
                .map_err(AppError::Queue)?,
            Some([]) => 0,
            Some(kinds) => {
                let placeholders = (3..3 + kinds.len())
                    .map(|index| format!("?{index}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                let mut values: Vec<&dyn rusqlite::ToSql> = vec![&scope.destination, &scope.owner];
                values.extend(kinds.iter().map(|kind| kind as &dyn rusqlite::ToSql));
                self.conn
                    .execute(
                        &format!(
                            "DELETE FROM delivery_state
                             WHERE destination = ?1 AND owner_scope = ?2
                               AND kind IN ({placeholders})"
                        ),
                        values.as_slice(),
                    )
                    .map_err(AppError::Queue)?
            }
        };
        Ok(cleared > 0)
    }

    /// This scope's delivery failure, if it has one that is still unresolved.
    pub fn delivery_failure_for(
        &self,
        scope: &QueueScope,
    ) -> Result<Option<DeliveryFailureRecord>, AppError> {
        self.conn
            .query_row(
                "SELECT kind, http_status, message_code, sanitized_detail, recorded_at,
                        last_attempt_at, consecutive_failures
                 FROM delivery_state WHERE destination = ?1 AND owner_scope = ?2",
                params![&scope.destination, &scope.owner],
                |row| {
                    Ok(DeliveryFailureRecord {
                        kind: row.get(0)?,
                        http_status: row.get::<_, Option<i64>>(1)?.map(|value| value as u16),
                        message_code: row.get(2)?,
                        detail: row.get(3)?,
                        recorded_at: row.get(4)?,
                        last_attempt_at: row.get(5)?,
                        consecutive_failures: row.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(AppError::Queue)
    }

    /// Rows this scope cannot deliver: queued under another credential or origin.
    /// They are kept, never deleted, until a same-account proof rebinds them or the
    /// matching credential/origin is used again.
    pub fn orphaned_len(&self, current: &QueueScope) -> Result<usize, AppError> {
        self.conn
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM heartbeat_queue
                     WHERE NOT (destination = ?1 AND owner_scope = ?2))
                  + (SELECT COUNT(*) FROM line_measurement_outbox
                     WHERE NOT (destination = ?1 AND owner_scope = ?2))",
                params![&current.destination, &current.owner],
                |row| row.get(0),
            )
            .map_err(AppError::Queue)
    }

    /// Record the server's proof of which account `scope`'s credential belongs to.
    pub fn record_credential_owner(
        &self,
        scope: &QueueScope,
        owner_id: &str,
    ) -> Result<(), AppError> {
        self.conn
            .execute(
                "INSERT INTO credential_owner (destination, credential_scope, owner_id, verified_at)
                 VALUES (?1, ?2, ?3, strftime('%s', 'now'))
                 ON CONFLICT(destination, credential_scope)
                 DO UPDATE SET owner_id = excluded.owner_id, verified_at = excluded.verified_at",
                params![&scope.destination, &scope.owner, owner_id],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Move rows queued under an older credential of the *same account* onto
    /// `current`, atomically.
    ///
    /// Return prior scopes only with a same-account, same-origin server proof.
    pub fn verified_editor_journal_scopes(
        &self,
        current: &QueueScope,
    ) -> Result<Vec<QueueScope>, AppError> {
        let mut statement=self.conn.prepare("SELECT old.credential_scope FROM credential_owner old JOIN credential_owner current ON old.destination=current.destination AND old.owner_id=current.owner_id WHERE current.destination=?1 AND current.credential_scope=?2 AND old.credential_scope!=?2").map_err(AppError::Queue)?;
        let owners = statement
            .query_map(params![current.destination, current.owner], |row| {
                row.get::<_, String>(0)
            })
            .map_err(AppError::Queue)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(AppError::Queue)?;
        Ok(owners
            .into_iter()
            .map(|owner| QueueScope {
                destination: current.destination.clone(),
                owner,
            })
            .collect())
    }

    /// Only credentials whose recorded server proof (`credential_owner`) names the
    /// same `owner_id` on the same origin qualify, and `current` itself must carry
    /// that proof. Heartbeat and retained line-measurement rows are moved together.
    /// Exact duplicate heartbeat deliveries or identical retained corrections are
    /// dropped; conflicting corrections abort the transaction and preserve both.
    /// Every moved row keeps its payload bytes and delivery state. Any failure rolls
    /// the whole rebind back.
    pub fn rebind_same_owner(
        &self,
        current: &QueueScope,
        owner_id: &str,
    ) -> Result<RebindReport, AppError> {
        let transaction = self.conn.unchecked_transaction().map_err(AppError::Queue)?;
        let current_owner: Option<String> = transaction
            .query_row(
                "SELECT owner_id FROM credential_owner
                 WHERE destination = ?1 AND credential_scope = ?2",
                params![&current.destination, &current.owner],
                |row| row.get(0),
            )
            .optional()
            .map_err(AppError::Queue)?;
        if current_owner.as_deref() != Some(owner_id) {
            return Err(AppError::Validation(
                "queue rebind requires a recorded owner proof for the current credential"
                    .to_string(),
            ));
        }
        let from_scopes: Vec<String> = {
            let mut statement = transaction
                .prepare(
                    "SELECT credential_scope FROM credential_owner
                     WHERE destination = ?1 AND owner_id = ?2 AND credential_scope != ?3",
                )
                .map_err(AppError::Queue)?;
            let rows = statement
                .query_map(
                    params![&current.destination, owner_id, &current.owner],
                    |row| row.get(0),
                )
                .map_err(AppError::Queue)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(AppError::Queue)?;
            rows
        };

        let mut report = RebindReport::default();
        for from_scope in from_scopes {
            let conflicting_receipts: i64 = transaction.query_row(
                "SELECT COUNT(*) FROM editor_handoff_receipts AS old JOIN editor_handoff_receipts AS kept
                 ON old.destination=kept.destination AND old.heartbeat_id=kept.heartbeat_id
                 WHERE old.destination=?1 AND old.owner_scope=?2 AND kept.owner_scope=?3 AND old.input_hash!=kept.input_hash",
                params![current.destination, from_scope, current.owner], |row| row.get(0),
            ).map_err(AppError::Queue)?;
            if conflicting_receipts != 0 {
                return Err(AppError::Validation(
                    "journal_receipt_rebind_conflict".into(),
                ));
            }
            transaction.execute(
                "INSERT OR IGNORE INTO editor_handoff_receipts SELECT destination,?3,heartbeat_id,input_hash,accepted_at
                 FROM editor_handoff_receipts WHERE destination=?1 AND owner_scope=?2",
                params![current.destination, from_scope, current.owner],
            ).map_err(AppError::Queue)?;
            transaction
                .execute(
                    "DELETE FROM editor_handoff_receipts WHERE destination=?1 AND owner_scope=?2",
                    params![current.destination, from_scope],
                )
                .map_err(AppError::Queue)?;
            // Keep the new credential's latest marker where both scopes touched
            // a file. Receipts, not this cadence cache, prove duplicate IDs.
            transaction.execute("INSERT OR IGNORE INTO editor_handoff_last SELECT destination,?3,entity,payload FROM editor_handoff_last WHERE destination=?1 AND owner_scope=?2", params![current.destination, from_scope, current.owner]).map_err(AppError::Queue)?;
            transaction
                .execute(
                    "DELETE FROM editor_handoff_last WHERE destination=?1 AND owner_scope=?2",
                    params![current.destination, from_scope],
                )
                .map_err(AppError::Queue)?;
            let duplicates = transaction
                .execute(
                    "DELETE FROM heartbeat_queue
                     WHERE destination = ?1 AND owner_scope = ?2 AND heartbeat_id IS NOT NULL
                       AND EXISTS (
                         SELECT 1 FROM heartbeat_queue AS kept
                         WHERE kept.destination = heartbeat_queue.destination
                           AND kept.owner_scope = ?3
                           AND kept.heartbeat_id = heartbeat_queue.heartbeat_id
                           AND kept.session_id = heartbeat_queue.session_id
                           AND kept.entity = heartbeat_queue.entity
                           AND kept.revision = heartbeat_queue.revision
                       )",
                    params![&current.destination, &from_scope, &current.owner],
                )
                .map_err(AppError::Queue)?;
            let moved = transaction
                .execute(
                    "UPDATE heartbeat_queue SET owner_scope = ?3
                     WHERE destination = ?1 AND owner_scope = ?2",
                    params![&current.destination, &from_scope, &current.owner],
                )
                .map_err(AppError::Queue)?;
            let duplicate_line_measurements = transaction
                .execute(
                    "DELETE FROM line_measurement_outbox
                     WHERE destination = ?1 AND owner_scope = ?2
                       AND EXISTS (
                         SELECT 1 FROM line_measurement_outbox AS kept
                         WHERE kept.destination = line_measurement_outbox.destination
                           AND kept.owner_scope = ?3
                           AND kept.heartbeat_id = line_measurement_outbox.heartbeat_id
                           AND kept.payload = line_measurement_outbox.payload
                       )",
                    params![&current.destination, &from_scope, &current.owner],
                )
                .map_err(AppError::Queue)?;
            let moved_line_measurements = transaction
                .execute(
                    "UPDATE line_measurement_outbox SET owner_scope = ?3
                     WHERE destination = ?1 AND owner_scope = ?2",
                    params![&current.destination, &from_scope, &current.owner],
                )
                .map_err(AppError::Queue)?;
            let moved_total = moved + moved_line_measurements;
            let duplicates_total = duplicates + duplicate_line_measurements;
            if moved_total + duplicates_total > 0 {
                transaction
                    .execute(
                        "INSERT INTO queue_rebind_audit
                         (destination, from_scope, to_scope, owner_id, rows_moved,
                          duplicates_dropped, rebound_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, strftime('%s', 'now'))",
                        params![
                            &current.destination,
                            &from_scope,
                            &current.owner,
                            owner_id,
                            moved_total as i64,
                            duplicates_total as i64
                        ],
                    )
                    .map_err(AppError::Queue)?;
            }
            report.rows_moved += moved_total;
            report.duplicates_dropped += duplicates_total;
        }
        transaction.commit().map_err(AppError::Queue)?;
        Ok(report)
    }

    /// Whether the durable heartbeat queue has no pending rows.
    pub fn is_empty(&self) -> Result<bool, AppError> {
        Ok(self.len()? == 0)
    }

    /// Persist the topology handoff ledger atomically with a single SQLite row.
    /// The ledger is metadata-only and bounded so a remote collector cannot turn
    /// the queue database into an unbounded payload store.
    pub fn save_handoff_ledger(&self, ledger: &HandoffLedger) -> Result<(), AppError> {
        const MAX_HANDOFF_SNAPSHOT_BYTES: usize = 2 * 1024 * 1024;
        let snapshot = ledger
            .snapshot()
            .map_err(|error| AppError::Validation(error.to_string()))?;
        if snapshot.len() > MAX_HANDOFF_SNAPSHOT_BYTES {
            return Err(AppError::Validation(
                "topology handoff snapshot exceeds the local bound".to_string(),
            ));
        }
        self.conn
            .execute(
                "INSERT INTO topology_handoff_state (state_key, snapshot, updated_at)
                 VALUES ('default', ?1, strftime('%s', 'now'))
                 ON CONFLICT(state_key) DO UPDATE SET
                    snapshot = excluded.snapshot,
                    updated_at = excluded.updated_at",
                params![snapshot],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Restore a previously persisted handoff ledger. Corrupt state is surfaced as
    /// validation failure so a caller can quarantine it instead of accepting an
    /// ambiguous identity map.
    pub fn load_handoff_ledger(&self) -> Result<Option<HandoffLedger>, AppError> {
        let snapshot: Option<Vec<u8>> = self
            .conn
            .query_row(
                "SELECT snapshot FROM topology_handoff_state WHERE state_key = 'default'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(AppError::Queue)?;
        snapshot
            .map(|bytes| {
                HandoffLedger::restore(&bytes)
                    .map_err(|error| AppError::Validation(error.to_string()))
            })
            .transpose()
    }

    pub fn clear_handoff_ledger(&self) -> Result<(), AppError> {
        self.conn
            .execute(
                "DELETE FROM topology_handoff_state WHERE state_key = 'default'",
                [],
            )
            .map_err(AppError::Queue)?;
        Ok(())
    }

    /// Sum the active time in the offline queue for the calendar day in `timezone`.
    /// Queue entries keep the original heartbeat timestamp, so a heartbeat queued just
    /// before midnight is not accidentally shown on the wrong local day after a
    /// restart. Malformed legacy rows are ignored rather than making the status bar
    /// unavailable.
    pub fn queued_seconds_for_day(&self, timezone: Option<&str>) -> Result<f64, AppError> {
        Ok(union_activity_seconds(
            &self.queued_segments_for_day(timezone)?,
        ))
    }

    /// Return the queued intervals for the local day. Keeping intervals (rather than
    /// only a sum) lets the CLI union offline data with server-confirmed intervals
    /// without counting a retry twice while a flush is in flight.
    pub fn queued_segments_for_day(
        &self,
        timezone: Option<&str>,
    ) -> Result<Vec<ActivitySegment>, AppError> {
        self.queued_segments_for_day_query(timezone, None)
    }

    pub fn queued_segments_for_day_scoped(
        &self,
        timezone: Option<&str>,
        scope: &QueueScope,
    ) -> Result<Vec<ActivitySegment>, AppError> {
        self.queued_segments_for_day_query(timezone, Some(scope))
    }

    fn queued_segments_for_day_query(
        &self,
        timezone: Option<&str>,
        scope: Option<&QueueScope>,
    ) -> Result<Vec<ActivitySegment>, AppError> {
        let zone: Tz = timezone
            .filter(|value| !value.trim().is_empty())
            .unwrap_or("UTC")
            .parse()
            .map_err(|_| AppError::Validation("invalid timezone".to_string()))?;
        let today = Utc::now().with_timezone(&zone).date_naive();
        let day_start = zone
            .from_local_datetime(&today.and_hms_opt(0, 0, 0).expect("valid midnight"))
            .single()
            .map(|value| value.timestamp() as f64)
            .unwrap_or(0.0);
        let next_day_start = zone
            .from_local_datetime(
                &today
                    .succ_opt()
                    .expect("valid next day")
                    .and_hms_opt(0, 0, 0)
                    .expect("valid midnight"),
            )
            .single()
            .map(|value| value.timestamp() as f64)
            .unwrap_or(day_start + 86_400.0);
        let destination = scope.map(|value| value.destination.as_str());
        let owner = scope.map(|value| value.owner.as_str());
        let mut stmt = self
            .conn
            .prepare(
                "SELECT payload FROM heartbeat_queue
                 WHERE ?1 IS NULL OR (destination = ?1 AND owner_scope = ?2)",
            )
            .map_err(AppError::Queue)?;
        let rows = stmt
            .query_map(params![destination, owner], |row| row.get::<_, String>(0))
            .map_err(AppError::Queue)?;
        let mut segments_for_day = Vec::new();
        for row in rows {
            let json = row.map_err(AppError::Queue)?;
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) else {
                continue;
            };
            let Some(time) = value.get("time").and_then(serde_json::Value::as_f64) else {
                continue;
            };
            if !time.is_finite() {
                continue;
            }
            let seconds = time.floor() as i64;
            let nanos = ((time - time.floor()).max(0.0) * 1_000_000_000.0) as u32;
            let Some(timestamp) = DateTime::<Utc>::from_timestamp(seconds, nanos) else {
                continue;
            };
            if timestamp.with_timezone(&zone).date_naive() == today {
                let mut segments = value
                    .get("activity_segments")
                    .and_then(|value| {
                        serde_json::from_value::<Vec<ActivitySegment>>(value.clone()).ok()
                    })
                    .unwrap_or_default();
                if segments.is_empty() {
                    if let Some(active_seconds) = value
                        .get("active_seconds")
                        .and_then(serde_json::Value::as_f64)
                    {
                        if active_seconds.is_finite()
                            && active_seconds > 0.0
                            && active_seconds <= 120.0
                        {
                            segments.push(ActivitySegment {
                                segment_id: format!(
                                    "legacy:{}",
                                    value
                                        .get("heartbeat_id")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("queue")
                                ),
                                start: (time - active_seconds).max(0.0),
                                end: time,
                                source: None,
                            });
                        }
                    }
                }
                for segment in segments {
                    let clipped_start = segment.start.max(day_start);
                    let clipped_end = segment.end.min(next_day_start);
                    if clipped_end > clipped_start {
                        segments_for_day.push(ActivitySegment {
                            start: clipped_start,
                            end: clipped_end,
                            source: Some("queued".to_string()),
                            ..segment
                        });
                    }
                }
            }
        }
        Ok(segments_for_day)
    }

    pub fn db_path() -> PathBuf {
        let home = dirs::home_dir().expect("หา home directory ไม่เจอ");
        home.join(".wakaclock").join("queue.db")
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn pipeline_health_rejects_contents_and_separates_freshness_from_backlog() {
        let now = chrono::Utc::now();
        let mut stage = super::PipelineStageHealth {
            adapter_id: "codex".into(),
            execution_surface: "unknown".into(),
            stage: "context".into(),
            status: "observed".into(),
            pending: Some(0),
            failure_count: 0,
            last_observed_at: Some(now),
            oldest_pending_at: None,
            error_code: None,
            version: "0.2.0-fixture".into(),
        };
        assert!(stage.validate(now));
        assert_eq!(stage.assessment(now), "complete");
        let mut json = serde_json::to_value(&stage).unwrap();
        json["prompt"] = serde_json::json!("SENSITIVE_PROMPT");
        assert!(serde_json::from_value::<super::PipelineStageHealth>(json).is_err());
        stage.error_code = Some("SENSITIVE_CREDENTIAL".into());
        assert!(!stage.validate(now));
        stage.error_code = None;
        stage.pending = Some(1);
        stage.oldest_pending_at = Some(now - chrono::Duration::minutes(6));
        assert_eq!(stage.assessment(now), "warning");
        stage.oldest_pending_at = Some(now - chrono::Duration::minutes(31));
        assert_eq!(stage.assessment(now), "critical");
        stage.pending = Some(0);
        stage.last_observed_at = Some(now - chrono::Duration::minutes(6));
        assert_eq!(stage.assessment(now), "stale");
        stage.status = "auth_required".into();
        assert_eq!(stage.assessment(now), "critical");
        stage.status = "unconfirmed".into();
        stage.last_observed_at = Some(now);
        assert_eq!(stage.assessment(now), "unknown");
    }

    use super::*;
    use crate::ai::{
        CollectorCapabilities, CollectorRegistration, CollectorTransport, EditorSurface,
        ExecutionSurface, HandoffEvent, HandoffEventIdentity, HandoffIngestOutcome,
        TopologyIdentityInput,
    };
    use chrono::DateTime;
    use uuid::Uuid;

    #[test]
    fn journal_cadence_never_drops_measured_work_or_older_recovered_markers() {
        let path = std::env::temp_dir().join(format!("editor-cadence-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let scope = scope("https://server.test", "owner");
        let mut heartbeat = Heartbeat::new(
            Uuid::new_v4(),
            "example.rs".into(),
            crate::heartbeat::EntityType::File,
            "fixture".into(),
        );
        heartbeat.time = 1000.0;
        heartbeat.heartbeat_id = Some("first".into());
        assert!(queue
            .accept_editor_handoff(
                &serde_json::to_value(&heartbeat).unwrap(),
                &scope,
                "first-input"
            )
            .unwrap());
        heartbeat.time = 1010.0;
        heartbeat.heartbeat_id = Some("cadence".into());
        assert!(!queue
            .accept_editor_handoff(
                &serde_json::to_value(&heartbeat).unwrap(),
                &scope,
                "cadence-input"
            )
            .unwrap());
        heartbeat.time = 1011.0;
        heartbeat.active_seconds = Some(1.0);
        heartbeat.heartbeat_id = Some("measured".into());
        assert!(queue
            .accept_editor_handoff(
                &serde_json::to_value(&heartbeat).unwrap(),
                &scope,
                "measured-input"
            )
            .unwrap());
        heartbeat.time = 900.0;
        heartbeat.active_seconds = None;
        heartbeat.heartbeat_id = Some("historical".into());
        assert!(queue
            .accept_editor_handoff(
                &serde_json::to_value(&heartbeat).unwrap(),
                &scope,
                "historical-input"
            )
            .unwrap());
        assert_eq!(queue.len_scoped(&scope).unwrap(), 3);
    }
    #[test]
    fn journal_key_rotation_requires_the_same_recorded_owner_and_origin() {
        let path = std::env::temp_dir().join(format!("editor-proof-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let old = scope("https://server.test", "old");
        let new = scope("https://server.test", "new");
        let other = scope("https://server.test", "other");
        let origin = scope("https://other.test", "old");
        queue.record_credential_owner(&old, "account").unwrap();
        queue
            .record_credential_owner(&other, "someone-else")
            .unwrap();
        queue.record_credential_owner(&origin, "account").unwrap();
        assert!(queue
            .verified_editor_journal_scopes(&new)
            .unwrap()
            .is_empty());
        queue.record_credential_owner(&new, "account").unwrap();
        assert_eq!(
            queue.verified_editor_journal_scopes(&new).unwrap(),
            vec![old.clone()]
        );
        let payload =
            serde_json::json!({"heartbeat_id":"original-id","entity":"file.rs","time":1000.0});
        queue
            .accept_editor_handoff(&payload, &old, "original-input")
            .unwrap();
        let ids = vec!["original-id".into()];
        let original_scope_id = crate::editor_health::scope_id(&old);
        assert_eq!(
            Queue::inspect_verified_editor_receipts_at(&path, &new, &original_scope_id, &ids)
                .unwrap()[0]["input_hash"],
            "original-input"
        );
        assert!(Queue::inspect_verified_editor_receipts_at(
            &path,
            &other,
            &original_scope_id,
            &ids
        )
        .is_err());
        assert!(Queue::inspect_verified_editor_receipts_at(
            &path,
            &origin,
            &original_scope_id,
            &ids
        )
        .is_err());
        queue.rebind_same_owner(&new, "account").unwrap();
        assert_eq!(
            Queue::inspect_verified_editor_receipts_at(&path, &new, &original_scope_id, &ids)
                .unwrap()[0]["status"],
            "accepted"
        );
        assert!(!queue
            .accept_editor_handoff(&payload, &new, "original-input")
            .unwrap());
        assert_eq!(queue.len_scoped(&new).unwrap(), 1);
    }

    #[test]
    fn server_ack_accepts_same_json_value_without_requiring_serializer_bytes() {
        let temp = TempQueue::new();
        let owner = scope(ORIGIN, "owner");
        let payload = serde_json::json!({"heartbeat_id":"json-layout","revision":0,"time":1791712177.1991992});
        temp.queue.push_scoped(&payload, &owner).unwrap();
        let (id, expected) = temp
            .queue
            .claim_batch_scoped(&owner, "request")
            .unwrap()
            .remove(0);
        // Formatting is not a payload correction. Real timestamps can similarly
        // change their serializer spelling after a JSON floating-point parse.
        temp.queue
            .conn
            .execute(
                "UPDATE heartbeat_queue SET payload=?2 WHERE id=?1",
                params![id, serde_json::to_string_pretty(&payload).unwrap()],
            )
            .unwrap();
        assert!(temp
            .queue
            .acknowledge_server_and_remove(id, "request", &expected)
            .unwrap());
        assert_eq!(temp.queue.len_scoped(&owner).unwrap(), 0);
    }

    #[test]
    fn server_ack_and_dequeue_are_atomic_scoped_and_survive_restart() {
        let path = std::env::temp_dir().join(format!("server-ack-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let owner = scope("https://server.test", "owner-a");
        let payload = serde_json::json!({"heartbeat_id":"original-id","revision":3,"time":1000.0});
        queue.push_scoped(&payload, &owner).unwrap();
        let row = queue.claim_batch_scoped(&owner, "lease").unwrap()[0].0;
        assert!(queue
            .acknowledge_server_and_remove(row, "lease", &payload)
            .unwrap());
        drop(queue);
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(queue.len_scoped(&owner).unwrap(), 0);
        let ids = vec![("original-id".into(), 3)];
        let receipt = Queue::inspect_server_receipts_at(&path, &owner, &ids).unwrap();
        assert_eq!(receipt[0]["server_ack"], "ingress_accepted");
        assert_eq!(receipt[0]["canonical_readback"], "unconfirmed");
        let foreign = scope("https://server.test", "owner-b");
        assert_eq!(
            Queue::inspect_server_receipts_at(&path, &foreign, &ids).unwrap()[0]["server_ack"],
            "unconfirmed"
        );
        assert_eq!(
            Queue::inspect_server_receipts_at(&path, &owner, &[("original-id".into(), 4)]).unwrap()
                [0]["server_ack"],
            "unconfirmed"
        );
    }

    #[test]
    fn recovery_matches_only_the_acknowledged_scope_identity_and_revision() {
        let temp = TempQueue::new();
        let q = &temp.queue;
        let owner = scope("https://server.test", "a");
        let other = scope("https://server.test", "b");
        let mut event = serde_json::json!({"heartbeat_id":"ai-activity:s","revision":1});
        assert!(q.push_activity_unless_received(&event, &owner).unwrap());
        let row = q.claim_batch_scoped(&owner, "lease").unwrap()[0].0;
        assert!(q
            .acknowledge_server_and_remove(row, "lease", &event)
            .unwrap());
        assert!(!q.push_activity_unless_received(&event, &owner).unwrap());
        assert!(q.due_readbacks(&other).unwrap().is_empty());
        let batch = q.due_readbacks(&owner).unwrap();
        assert_eq!(batch.len(), 1);
        for status in ["missing", "unavailable", "conflict", "found"] {
            let bad = serde_json::json!({"data":{"results":[{"heartbeat_id":"ai-activity:s","requested_revision":1,"canonical_revision":0,"status":status}]}});
            q.record_readbacks(&owner, &batch, &bad).unwrap();
            assert_eq!(q.readback_health(&owner).unwrap().pending, Some(1));
            if status == "missing" {
                assert_eq!(q.readback_health(&owner).unwrap().status, "pending");
                q.conn
                    .execute(
                        "UPDATE heartbeat_readback_pending SET accepted_at=accepted_at-301",
                        [],
                    )
                    .unwrap();
                let health = q.readback_health(&owner).unwrap();
                assert_eq!(health.status, "unresolved");
                assert_eq!(health.failure_count, 1);
                assert!(!q.push_activity_unless_received(&event, &owner).unwrap());
            }
            assert_eq!(q.len_scoped(&owner).unwrap(), 0);
        }
        let ok = serde_json::json!({"data":{"results":[{"heartbeat_id":"ai-activity:s","requested_revision":1,"canonical_revision":1,"status":"found"}]}});
        q.record_readbacks(&owner, &batch, &ok).unwrap();
        assert_eq!(q.readback_health(&owner).unwrap().pending, Some(0));
        assert!(!q.push_activity_unless_received(&event, &owner).unwrap());
        assert!(q.push_activity_unless_received(&event, &other).unwrap());
        event["revision"] = serde_json::json!(2);
        assert!(q.push_activity_unless_received(&event, &owner).unwrap());
    }

    #[test]
    fn old_key_server_receipt_requires_readonly_same_owner_origin_proof() {
        let path = std::env::temp_dir().join(format!("receipt-proof-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let old = scope("https://server.test", "old");
        let new = scope("https://server.test", "new");
        let foreign = scope("https://server.test", "foreign");
        queue.record_credential_owner(&old, "account").unwrap();
        queue.record_credential_owner(&new, "account").unwrap();
        queue
            .record_credential_owner(&foreign, "other-account")
            .unwrap();
        let payload = serde_json::json!({"heartbeat_id":"original-id","revision":2,"time":1000.0});
        queue.push_scoped(&payload, &old).unwrap();
        let id = queue.claim_batch_scoped(&old, "request").unwrap()[0].0;
        assert!(queue
            .acknowledge_server_and_remove(id, "request", &payload)
            .unwrap());
        let scope_id = crate::editor_health::scope_id(&old);
        let ids = vec![("original-id".into(), 2)];
        let path = &path;
        assert_eq!(
            Queue::inspect_verified_server_receipts_at(path, &new, &scope_id, &ids).unwrap()[0]
                ["server_ack"],
            "ingress_accepted"
        );
        assert!(
            Queue::inspect_verified_server_receipts_at(path, &foreign, &scope_id, &ids).is_err()
        );
        assert!(Queue::inspect_verified_server_receipts_at(
            path,
            &scope("https://other.test", "new"),
            &scope_id,
            &ids
        )
        .is_err());
        assert_eq!(queue.len().unwrap(), 0);
    }

    #[test]
    fn old_server_response_cannot_remove_a_reclaimed_or_changed_row() {
        let path = std::env::temp_dir().join(format!("server-ack-race-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let owner = scope("https://server.test", "owner-a");
        let payload = serde_json::json!({"heartbeat_id":"same-id","revision":3,"time":1000.0});
        queue.push_scoped(&payload, &owner).unwrap();
        let row = queue.claim_batch_scoped(&owner, "old-request").unwrap()[0].0;
        queue
            .conn
            .execute(
                "UPDATE heartbeat_queue SET lease_owner='new-request' WHERE id=?1",
                params![row],
            )
            .unwrap();
        assert!(!queue
            .acknowledge_server_and_remove(row, "old-request", &payload)
            .unwrap());
        assert_eq!(queue.len_scoped(&owner).unwrap(), 1);
        let changed = serde_json::json!({"heartbeat_id":"same-id","revision":4,"time":1000.0});
        queue
            .conn
            .execute(
                "UPDATE heartbeat_queue SET payload=?2 WHERE id=?1",
                params![row, changed.to_string()],
            )
            .unwrap();
        assert!(!queue
            .acknowledge_server_and_remove(row, "new-request", &payload)
            .unwrap());
        assert!(queue
            .acknowledge_server_and_remove(row, "new-request", &changed)
            .unwrap());
        assert_eq!(queue.len_scoped(&owner).unwrap(), 0);
    }

    #[test]
    fn journal_ack_survives_delivery_restart_and_rejects_identity_conflict() {
        let path = std::env::temp_dir().join(format!("editor-ack-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let scope = scope("https://server.test", "owner-a");
        let payload =
            serde_json::json!({"heartbeat_id":"original-id","entity":"example.rs","time":1000.0});
        assert!(queue
            .accept_editor_handoff(&payload, &scope, "input-hash")
            .unwrap());
        assert!(!queue
            .accept_editor_handoff(&payload, &scope, "input-hash")
            .unwrap());
        assert_eq!(queue.len_scoped(&scope).unwrap(), 1);
        let rows = queue.claim_batch_scoped(&scope, "fixture").unwrap();
        queue.remove(rows[0].0).unwrap();
        drop(queue);
        let queue = Queue::open_at(&path).unwrap();
        assert!(!queue
            .accept_editor_handoff(&payload, &scope, "input-hash")
            .unwrap());
        assert_eq!(queue.len_scoped(&scope).unwrap(), 0);
        assert!(queue
            .accept_editor_handoff(&payload, &scope, "changed-hash")
            .is_err());
        assert!(queue
            .accept_editor_handoff(
                &payload,
                &self::scope("https://other.test", "owner-a"),
                "input-hash"
            )
            .unwrap());
    }

    #[test]
    fn queue_uses_wal_and_waits_for_concurrent_writers() {
        let path =
            std::env::temp_dir().join(format!("wakaclock-queue-pragmas-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let journal_mode: String = queue
            .conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        let busy_timeout_ms: i64 = queue
            .conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
        assert_eq!(busy_timeout_ms, 2_000);
        drop(queue);
        let _ = std::fs::remove_file(path);
    }

    fn test_ledger() -> HandoffLedger {
        let topology = TopologyIdentityInput {
            execution: ExecutionSurface::DevContainer,
            editor: EditorSurface::Vscode,
            device_seed: "queue-test-device".to_string(),
            workspace_key: "queue-test-workspace".to_string(),
            worktree_key: "queue-test-worktree".to_string(),
            session_id: "queue-test-session".to_string(),
            runtime_instance_key: Some("container-1".to_string()),
            repository_id: None,
        }
        .build()
        .unwrap();
        let registration = CollectorRegistration::new(
            "collector-queue-test",
            Some("bridge-queue-test".to_string()),
            "boot-queue-test",
            topology,
            CollectorTransport::AuthenticatedBridge,
            CollectorCapabilities {
                file_mutations: true,
                ..Default::default()
            },
        )
        .unwrap();
        let mut ledger = HandoffLedger::default();
        ledger.register(registration).unwrap();
        let event = HandoffEvent {
            identity: HandoffEventIdentity {
                event_id: "queue-event-1".to_string(),
                operation_id: Some("queue-tool-1".to_string()),
                mutation_id: Some("queue-file-v1".to_string()),
                scope_id: None,
            },
            source_sequence: 1,
            occurred_at: DateTime::from_timestamp(1, 0).unwrap(),
        };
        assert_eq!(
            ledger.ingest("collector-queue-test", event),
            Ok(HandoffIngestOutcome::Accepted { receipt_id: 1 })
        );
        ledger
    }

    #[test]
    fn handoff_snapshot_survives_queue_reopen_and_can_be_cleared() {
        let path =
            std::env::temp_dir().join(format!("wakaclock-topology-queue-{}.db", Uuid::new_v4()));
        let ledger = test_ledger();
        {
            let queue = Queue::open_at(&path).unwrap();
            queue.save_handoff_ledger(&ledger).unwrap();
            assert_eq!(
                queue.load_handoff_ledger().unwrap().unwrap().pending_len(),
                1
            );
        }
        {
            let queue = Queue::open_at(&path).unwrap();
            let restored = queue.load_handoff_ledger().unwrap().unwrap();
            assert_eq!(restored.pending_len(), 1);
            queue.clear_handoff_ledger().unwrap();
            assert!(queue.load_handoff_ledger().unwrap().is_none());
        }
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn old_handoff_snapshot_is_not_deleted_while_it_may_hold_pending_receipts() {
        let path = std::env::temp_dir().join(format!(
            "wakaclock-topology-queue-retention-{}.db",
            Uuid::new_v4()
        ));
        let ledger = test_ledger();
        {
            let queue = Queue::open_at(&path).unwrap();
            queue.save_handoff_ledger(&ledger).unwrap();
            queue
                .conn
                .execute(
                    "UPDATE topology_handoff_state SET updated_at = strftime('%s', 'now') - 2592001",
                    [],
                )
                .unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        assert_eq!(
            queue.load_handoff_ledger().unwrap().unwrap().pending_len(),
            1
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn correction_revisions_are_distinct_and_delivered_in_order() {
        let path =
            std::env::temp_dir().join(format!("wakaclock-revision-queue-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let scope = QueueScope {
            destination: "https://one.example".to_string(),
            owner: "owner-a".to_string(),
        };
        for revision in [1, 0, 1] {
            queue
                .push_scoped(
                    &serde_json::json!({
                        "heartbeat_id": "same",
                        "session_id": "session",
                        "entity": "a.rs",
                        "revision": revision
                    }),
                    &scope,
                )
                .unwrap();
        }
        let rows = queue.claim_batch_scoped(&scope, "lease-a").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].1["revision"], 0);
        assert_eq!(rows[1].1["revision"], 1);
        drop(queue);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn queue_scope_and_lease_prevent_cross_account_delivery() {
        let path =
            std::env::temp_dir().join(format!("wakaclock-scoped-queue-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        let owner_a = QueueScope {
            destination: "https://one.example".to_string(),
            owner: "owner-a".to_string(),
        };
        let owner_b = QueueScope {
            destination: "https://one.example".to_string(),
            owner: "owner-b".to_string(),
        };
        queue
            .push_scoped(
                &serde_json::json!({"heartbeat_id":"a", "entity":"a.rs"}),
                &owner_a,
            )
            .unwrap();
        assert_eq!(queue.len_scoped(&owner_a).unwrap(), 1);
        assert_eq!(queue.len_scoped(&owner_b).unwrap(), 0);
        assert!(queue
            .claim_batch_scoped(&owner_b, "lease-b")
            .unwrap()
            .is_empty());
        assert_eq!(
            queue.claim_batch_scoped(&owner_a, "lease-a").unwrap().len(),
            1
        );
        assert!(queue
            .claim_batch_scoped(&owner_a, "second-process")
            .unwrap()
            .is_empty());
        drop(queue);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn malformed_rows_move_to_recoverable_dead_letter_storage() {
        let path =
            std::env::temp_dir().join(format!("wakaclock-dead-letter-queue-{}.db", Uuid::new_v4()));
        let queue = Queue::open_at(&path).unwrap();
        queue
            .push(&serde_json::json!({"heartbeat_id":"bad", "entity":"a.rs"}))
            .unwrap();
        let row = queue.pop_all().unwrap().remove(0);
        queue.dead_letter(row.0, "HTTP 422").unwrap();
        assert_eq!(queue.len().unwrap(), 0);
        assert_eq!(queue.dead_letter_len().unwrap(), 1);
        drop(queue);
        let _ = std::fs::remove_file(path);
    }

    // -----------------------------------------------------------------------
    // Offline reliability Phase 02 — same-account queue rebind
    // -----------------------------------------------------------------------

    const ORIGIN: &str = "https://api.example.test";
    const OWNER_1: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const OWNER_2: &str = "2222222222222222222222222222222222222222222222222222222222222222";

    struct TempQueue {
        path: std::path::PathBuf,
        queue: Queue,
    }

    impl TempQueue {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("wakaclock-rebind-queue-{}.db", Uuid::new_v4()));
            let queue = Queue::open_at(&path).unwrap();
            Self { path, queue }
        }

        /// (heartbeat_id, owner_scope, destination, payload bytes, retry_count)
        fn rows(&self) -> Vec<(String, String, String, String, i64)> {
            let mut statement = self
                .queue
                .conn
                .prepare(
                    "SELECT heartbeat_id, owner_scope, destination, payload, retry_count
                     FROM heartbeat_queue ORDER BY id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            rows
        }
    }

    impl Drop for TempQueue {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    fn scope(destination: &str, key: &str) -> QueueScope {
        QueueScope {
            destination: destination.to_string(),
            owner: format!("key:{key}"),
        }
    }

    fn row(heartbeat_id: &str, time: f64, revision: u64) -> serde_json::Value {
        serde_json::json!({
            "heartbeat_id": heartbeat_id,
            "entity": "/fixture/main.rs",
            "time": time,
            "revision": revision,
            "active_seconds": 30.0,
        })
    }

    #[test]
    fn same_owner_rebind_is_atomic_and_preserves_every_row() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        for index in 0..5 {
            temp.queue
                .push_scoped(
                    &row(&format!("hb-{index}"), 1_000.0 + index as f64, 0),
                    &old,
                )
                .unwrap();
        }
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();

        let report = temp.queue.rebind_same_owner(&new, OWNER_1).unwrap();

        assert_eq!(report.rows_moved, 5);
        assert_eq!(report.duplicates_dropped, 0);
        assert_eq!(temp.queue.len_scoped(&old).unwrap(), 0);
        assert_eq!(temp.queue.len_scoped(&new).unwrap(), 5);
        assert_eq!(temp.queue.len().unwrap(), 5);
        let audits: i64 = temp
            .queue
            .conn
            .query_row("SELECT COUNT(*) FROM queue_rebind_audit", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(audits, 1);
        // A second rebind is a no-op.
        assert_eq!(
            temp.queue.rebind_same_owner(&new, OWNER_1).unwrap(),
            RebindReport::default()
        );
    }

    #[test]
    fn rebind_preserves_heartbeat_id_timestamp_revision_and_payload_bytes() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        temp.queue
            .push_scoped(&row("hb-keep", 1_234.5, 3), &old)
            .unwrap();
        let (id, _) = temp
            .queue
            .claim_batch_scoped(&old, "lease")
            .unwrap()
            .remove(0);
        temp.queue.mark_retry(id).unwrap();
        let before = temp.rows();

        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();
        temp.queue.rebind_same_owner(&new, OWNER_1).unwrap();

        let after = temp.rows();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].0, before[0].0, "heartbeat id");
        assert_eq!(
            after[0].3, before[0].3,
            "payload bytes (time, revision) unchanged"
        );
        assert_eq!(after[0].4, before[0].4, "retry state unchanged");
        assert_eq!(after[0].1, new.owner);
    }

    #[test]
    fn same_owner_rebind_moves_retained_line_measurements_with_the_credential() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        let retained = serde_json::json!({
            "heartbeat_id": "hb-metric",
            "revision": 0,
            "line_metric_version": "editor-before-after-v1",
            "measurement_window_id": "window-1",
            "ai_lines_added": 3
        });
        temp.queue
            .retain_line_measurement_scoped(&old, &retained)
            .unwrap();
        temp.queue
            .mark_line_measurement_base_accepted(&old, "hb-metric")
            .unwrap();
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();

        let report = temp.queue.rebind_same_owner(&new, OWNER_1).unwrap();

        assert_eq!(report.rows_moved, 1);
        assert_eq!(
            temp.queue.status_scoped(&old).unwrap().line_metrics_pending,
            0
        );
        assert_eq!(
            temp.queue.status_scoped(&new).unwrap().line_metrics_pending,
            1
        );
        assert_eq!(
            temp.queue
                .pending_line_measurements_scoped(&new, 10)
                .unwrap()[0]
                .1["revision"],
            1
        );
        assert_eq!(temp.queue.orphaned_len(&new).unwrap(), 0);
    }

    #[test]
    fn rebind_drops_identical_retained_line_measurement_duplicates() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        let retained = serde_json::json!({
            "heartbeat_id": "hb-metric",
            "revision": 0,
            "line_metric_version": "editor-before-after-v1",
            "measurement_window_id": "window-1",
            "ai_lines_added": 3
        });
        temp.queue
            .retain_line_measurement_scoped(&old, &retained)
            .unwrap();
        temp.queue
            .retain_line_measurement_scoped(&new, &retained)
            .unwrap();
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();

        let report = temp.queue.rebind_same_owner(&new, OWNER_1).unwrap();

        assert_eq!(report.rows_moved, 0);
        assert_eq!(report.duplicates_dropped, 1);
        assert_eq!(
            temp.queue.status_scoped(&old).unwrap().line_metrics_pending,
            0
        );
        assert_eq!(
            temp.queue.status_scoped(&new).unwrap().line_metrics_pending,
            1
        );
    }

    #[test]
    fn different_owner_proof_is_rejected_without_mutation() {
        let temp = TempQueue::new();
        let (account_1, account_2) = (scope(ORIGIN, "acct1"), scope(ORIGIN, "acct2"));
        temp.queue
            .push_scoped(&row("hb-a", 1_000.0, 0), &account_1)
            .unwrap();
        temp.queue
            .record_credential_owner(&account_1, OWNER_1)
            .unwrap();
        temp.queue
            .record_credential_owner(&account_2, OWNER_2)
            .unwrap();
        let before = temp.rows();

        // Account 2 has its own proof, but it names a different owner.
        assert_eq!(
            temp.queue.rebind_same_owner(&account_2, OWNER_2).unwrap(),
            RebindReport::default()
        );
        // Claiming account 1's owner without a matching recorded proof fails.
        assert!(temp.queue.rebind_same_owner(&account_2, OWNER_1).is_err());
        assert_eq!(temp.rows(), before);
    }

    #[test]
    fn different_origin_rebind_is_rejected() {
        let temp = TempQueue::new();
        let old = scope("https://old.example.test", "old");
        let new = scope(ORIGIN, "new");
        temp.queue
            .push_scoped(&row("hb-origin", 1_000.0, 0), &old)
            .unwrap();
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();
        let before = temp.rows();

        assert_eq!(
            temp.queue.rebind_same_owner(&new, OWNER_1).unwrap(),
            RebindReport::default()
        );
        assert_eq!(temp.rows(), before);
        assert_eq!(temp.queue.orphaned_len(&new).unwrap(), 1);
    }

    #[test]
    fn rebind_conflict_deduplicates_only_exact_delivery_identity() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        // Same delivery identity queued under both credentials (retry after rotation).
        temp.queue
            .push_scoped(&row("hb-same", 1_000.0, 0), &old)
            .unwrap();
        temp.queue
            .push_scoped(&row("hb-same", 1_000.0, 0), &new)
            .unwrap();
        // Same heartbeat id but a newer revision: a distinct correction, must survive.
        temp.queue
            .push_scoped(&row("hb-same", 1_000.0, 1), &old)
            .unwrap();
        temp.queue
            .push_scoped(&row("hb-other", 1_001.0, 0), &old)
            .unwrap();
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();

        let report = temp.queue.rebind_same_owner(&new, OWNER_1).unwrap();

        assert_eq!(report.duplicates_dropped, 1);
        assert_eq!(report.rows_moved, 2);
        assert_eq!(temp.queue.len_scoped(&new).unwrap(), 3);
        assert_eq!(temp.queue.len().unwrap(), 3);
    }

    #[test]
    fn crash_before_commit_leaves_the_old_scope_intact() {
        let temp = TempQueue::new();
        let (old, new) = (scope(ORIGIN, "old"), scope(ORIGIN, "new"));
        temp.queue
            .push_scoped(&row("hb-1", 1_000.0, 0), &old)
            .unwrap();
        temp.queue
            .push_scoped(&row("hb-2", 1_001.0, 0), &old)
            .unwrap();
        temp.queue.record_credential_owner(&old, OWNER_1).unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();
        let before = temp.rows();
        // Force the final write of the transaction (the audit insert) to fail after
        // the rows were already updated inside it.
        temp.queue
            .conn
            .execute("DROP TABLE queue_rebind_audit", [])
            .unwrap();

        assert!(temp.queue.rebind_same_owner(&new, OWNER_1).is_err());
        assert_eq!(
            temp.rows(),
            before,
            "a failed rebind must roll back entirely"
        );
    }

    #[test]
    fn legacy_rows_are_visible_as_recovery_required_not_deleted() {
        let temp = TempQueue::new();
        let (legacy, new) = (scope(ORIGIN, "revoked"), scope(ORIGIN, "new"));
        // Rows from a key that was never verified: no owner proof exists for it.
        temp.queue
            .push_scoped(&row("hb-legacy-1", 1_000.0, 0), &legacy)
            .unwrap();
        temp.queue
            .push_scoped(&row("hb-legacy-2", 1_001.0, 0), &legacy)
            .unwrap();
        temp.queue.record_credential_owner(&new, OWNER_1).unwrap();

        assert_eq!(
            temp.queue.rebind_same_owner(&new, OWNER_1).unwrap(),
            RebindReport::default()
        );
        assert_eq!(temp.queue.orphaned_len(&new).unwrap(), 2);
        assert_eq!(temp.queue.len_scoped(&legacy).unwrap(), 2);
        assert!(temp
            .queue
            .claim_batch_scoped(&new, "lease")
            .unwrap()
            .is_empty());
    }

    // -----------------------------------------------------------------------
    // Offline reliability Phase 03 — scoped delivery state and recovery leases
    // -----------------------------------------------------------------------

    #[test]
    fn failure_state_is_isolated_by_origin_and_owner() {
        let temp = TempQueue::new();
        let mine = scope(ORIGIN, "mine");
        let other_account = scope(ORIGIN, "other");
        let other_origin = scope("https://other.example.test", "mine");

        temp.queue
            .record_delivery_failure(
                &mine,
                &DeliveryFailureRecord::new("payment_402", Some(402), "http_status"),
            )
            .unwrap();

        assert_eq!(
            temp.queue
                .delivery_failure_for(&mine)
                .unwrap()
                .unwrap()
                .kind,
            "payment_402"
        );
        assert!(temp
            .queue
            .delivery_failure_for(&other_account)
            .unwrap()
            .is_none());
        assert!(temp
            .queue
            .delivery_failure_for(&other_origin)
            .unwrap()
            .is_none());

        // A success elsewhere must not resolve this scope's refusal.
        temp.queue
            .clear_delivery_failure(&other_account, None)
            .unwrap();
        temp.queue
            .clear_delivery_failure(&other_origin, None)
            .unwrap();
        assert!(temp.queue.delivery_failure_for(&mine).unwrap().is_some());
    }

    #[test]
    fn a_probe_clears_only_network_and_server_failures() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        let probe_kinds = ["network", "server_error"];

        for (kind, status) in [("network", None), ("server_error", Some(503))] {
            temp.queue
                .record_delivery_failure(&target, &DeliveryFailureRecord::new(kind, status, "x"))
                .unwrap();
            assert!(temp
                .queue
                .clear_delivery_failure(&target, Some(&probe_kinds))
                .unwrap());
            assert!(temp.queue.delivery_failure_for(&target).unwrap().is_none());
        }

        for (kind, status) in [("auth_401", Some(401)), ("payment_402", Some(402))] {
            temp.queue
                .record_delivery_failure(&target, &DeliveryFailureRecord::new(kind, status, "x"))
                .unwrap();
            assert!(!temp
                .queue
                .clear_delivery_failure(&target, Some(&probe_kinds))
                .unwrap());
            let kept = temp.queue.delivery_failure_for(&target).unwrap().unwrap();
            assert_eq!(kept.kind, kind, "a probe must not resolve a refusal");
            // A delivery success clears it.
            assert!(temp.queue.clear_delivery_failure(&target, None).unwrap());
        }
    }

    #[test]
    fn repeated_failures_of_the_same_kind_count_up_and_a_new_kind_restarts() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        let network = DeliveryFailureRecord::new("network", None, "connect_failed");
        temp.queue
            .record_delivery_failure(&target, &network)
            .unwrap();
        temp.queue
            .record_delivery_failure(&target, &network)
            .unwrap();
        let repeated = temp.queue.delivery_failure_for(&target).unwrap().unwrap();
        assert_eq!(repeated.consecutive_failures, 2);

        temp.queue
            .record_delivery_failure(
                &target,
                &DeliveryFailureRecord::new("payment_402", Some(402), "http_status"),
            )
            .unwrap();
        let switched = temp.queue.delivery_failure_for(&target).unwrap().unwrap();
        assert_eq!(switched.kind, "payment_402");
        assert_eq!(switched.consecutive_failures, 1);
    }

    #[test]
    fn two_recovery_workers_do_not_deliver_the_same_lease() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        for index in 0..3 {
            temp.queue
                .push_scoped(
                    &row(&format!("hb-{index}"), 1_000.0 + index as f64, 0),
                    &target,
                )
                .unwrap();
        }

        let first = temp.queue.claim_batch_scoped(&target, "worker-a").unwrap();
        let second = temp.queue.claim_batch_scoped(&target, "worker-b").unwrap();

        assert_eq!(first.len(), 3);
        assert!(second.is_empty(), "a leased row must not be claimed twice");
        assert_eq!(temp.queue.eligible_len_scoped(&target).unwrap(), 0);
    }

    #[test]
    fn shutdown_and_restart_reclaim_expired_lease() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        temp.queue
            .push_scoped(&row("hb-crash", 1_000.0, 0), &target)
            .unwrap();
        let claimed = temp
            .queue
            .claim_batch_scoped(&target, "worker-crashed")
            .unwrap();
        assert_eq!(claimed.len(), 1);

        // The process died without releasing: nothing else may take it yet.
        assert!(temp
            .queue
            .claim_batch_scoped(&target, "worker-new")
            .unwrap()
            .is_empty());

        // Once the lease deadline passes, the row is recoverable.
        temp.queue
            .conn
            .execute("UPDATE heartbeat_queue SET lease_until = 0", [])
            .unwrap();
        let reclaimed = temp
            .queue
            .claim_batch_scoped(&target, "worker-new")
            .unwrap();
        assert_eq!(reclaimed.len(), 1);
        assert_eq!(
            temp.rows().len(),
            1,
            "the row is delivered, never duplicated"
        );
    }

    #[test]
    fn a_row_waiting_on_a_backoff_is_queued_but_not_eligible() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        temp.queue
            .push_scoped_after(&row("hb-delayed", 1_000.0, 0), &target, Some(120))
            .unwrap();

        assert_eq!(temp.queue.len_scoped(&target).unwrap(), 1);
        assert_eq!(temp.queue.eligible_len_scoped(&target).unwrap(), 0);
        assert!(temp
            .queue
            .claim_batch_scoped(&target, "worker")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn delivery_snapshots_are_opaque_scoped_ordered_and_throttled() {
        let temp = TempQueue::new();
        let owner = scope(ORIGIN, "mine");
        let other = scope(ORIGIN, "other");
        temp.queue
            .push_scoped(&row("hb-queued", 1_000.0, 0), &owner)
            .unwrap();

        let first = temp
            .queue
            .capture_delivery_snapshot_scoped(&owner)
            .unwrap()
            .unwrap();
        assert_eq!(first.pending, Some(1));
        assert_eq!(first.retry, Some(0));
        assert_eq!(first.dead_letter, Some(0));
        assert!(first.oldest_pending_at.is_some());
        assert_eq!(first.queue_id.len(), 64);
        assert!(!first.queue_id.contains("mine"));
        assert_eq!(
            temp.queue.capture_delivery_snapshot_scoped(&owner).unwrap(),
            None,
            "concurrent processes share the one-minute upload reservation"
        );

        let separate = temp
            .queue
            .capture_delivery_snapshot_scoped(&other)
            .unwrap()
            .unwrap();
        assert_eq!(first.device_id, separate.device_id);
        assert_ne!(first.queue_id, separate.queue_id);
    }

    /// Moves the snapshot reservation clock back, as if the last attempt was older.
    fn age_snapshot_attempt(temp: &TempQueue, scope: &QueueScope, seconds: i64) {
        temp.queue
            .conn
            .execute(
                "UPDATE delivery_queue_state SET last_attempt_at = last_attempt_at - ?2
                 WHERE queue_id = ?1",
                params![opaque_queue_id(scope), seconds],
            )
            .unwrap();
    }

    #[test]
    fn a_changed_delivery_state_is_reported_without_waiting_for_the_minute() {
        let temp = TempQueue::new();
        let owner = scope(ORIGIN, "mine");
        temp.queue
            .push_scoped(&row("hb-one", 1_000.0, 0), &owner)
            .unwrap();
        let first = temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/2/0", false)
            .unwrap()
            .unwrap();
        temp.queue
            .record_delivery_snapshot_uploaded(&owner, &first)
            .unwrap();

        // The same state stays throttled for the full minute, even once confirmed.
        assert!(temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/2/0", false)
            .unwrap()
            .is_none());
        age_snapshot_attempt(&temp, &owner, 30);
        assert!(temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/2/0", false)
            .unwrap()
            .is_none());

        // A drained backlog or a handed-off editor journal goes out at once.
        temp.queue
            .push_scoped(&row("hb-two", 1_001.0, 0), &owner)
            .unwrap();
        let queue_changed = temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/2/0", false)
            .unwrap()
            .unwrap();
        assert_eq!(queue_changed.snapshot.pending, Some(2));
        assert!(queue_changed.snapshot.sequence > first.snapshot.sequence);
        temp.queue
            .record_delivery_snapshot_uploaded(&owner, &queue_changed)
            .unwrap();
        let journal_changed = temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/0/0", false)
            .unwrap()
            .unwrap();
        assert_ne!(journal_changed.fingerprint, queue_changed.fingerprint);

        // An identical state is still refreshed once the minute has passed.
        temp.queue
            .record_delivery_snapshot_uploaded(&owner, &journal_changed)
            .unwrap();
        age_snapshot_attempt(&temp, &owner, SNAPSHOT_IDENTICAL_INTERVAL_SECONDS);
        assert!(temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "journal:ready/0/0", false)
            .unwrap()
            .is_some());
    }

    #[test]
    fn a_lost_status_upload_is_retried_instead_of_using_up_the_minute() {
        let temp = TempQueue::new();
        let owner = scope(ORIGIN, "mine");
        temp.queue
            .push_scoped(&row("hb-one", 1_000.0, 0), &owner)
            .unwrap();
        // Reserved but never recorded: the upload died with its process.
        let lost = temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "", false)
            .unwrap()
            .unwrap();
        // Concurrent processes do not stampede while that upload may be in flight...
        assert!(temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "", false)
            .unwrap()
            .is_none());
        // ...but the unconfirmed state is retried within seconds, not a minute.
        age_snapshot_attempt(&temp, &owner, SNAPSHOT_UNCONFIRMED_RETRY_SECONDS);
        let retried = temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "", false)
            .unwrap()
            .unwrap();
        assert_eq!(retried.fingerprint, lost.fingerprint);
        assert!(retried.snapshot.sequence > lost.snapshot.sequence);

        // Once confirmed, the same state waits for the minute again.
        temp.queue
            .record_delivery_snapshot_uploaded(&owner, &retried)
            .unwrap();
        age_snapshot_attempt(&temp, &owner, SNAPSHOT_UNCONFIRMED_RETRY_SECONDS);
        assert!(temp
            .queue
            .reserve_delivery_snapshot_scoped(&owner, "", false)
            .unwrap()
            .is_none());
        // A slower, older upload finishing late does not overwrite the newer record.
        temp.queue
            .record_delivery_snapshot_uploaded(&owner, &lost)
            .unwrap();
        let uploaded: (String, i64) = temp
            .queue
            .conn
            .query_row(
                "SELECT uploaded_fingerprint, uploaded_sequence FROM delivery_queue_state
                 WHERE queue_id = ?1",
                [opaque_queue_id(&owner)],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            uploaded,
            (retried.fingerprint, retried.snapshot.sequence as i64)
        );
        // Forced status publication is never throttled.
        assert!(temp
            .queue
            .capture_delivery_snapshot_force_scoped(&owner)
            .unwrap()
            .is_some());
    }

    #[test]
    fn delivery_state_from_an_older_client_gains_the_fingerprint_columns() {
        let path = std::env::temp_dir().join(format!("wakaclock-old-state-{}.db", Uuid::new_v4()));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE delivery_queue_state (
                    queue_id TEXT PRIMARY KEY,
                    sequence INTEGER NOT NULL DEFAULT 0,
                    last_attempt_at INTEGER NOT NULL DEFAULT 0,
                    last_successful_delivery_at INTEGER
                );
                INSERT INTO delivery_queue_state(queue_id, sequence, last_attempt_at)
                VALUES ('kept', 41, 7);",
            )
            .unwrap();
        }
        let queue = Queue::open_at(&path).unwrap();
        let kept: (i64, i64, Option<String>, Option<String>, i64) = queue
            .conn
            .query_row(
                "SELECT sequence, last_attempt_at, attempted_fingerprint, uploaded_fingerprint,
                        uploaded_sequence
                 FROM delivery_queue_state WHERE queue_id = 'kept'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(kept, (41, 7, None, None, 0));
        drop(queue);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn conflicting_line_measurement_is_quarantined_instead_of_failing() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        let retained = serde_json::json!({
            "heartbeat_id": "conflict-id",
            "revision": 0,
            "line_metric_version": "editor-before-after-v1",
            "ai_lines_added": 2
        });
        let mut differing = retained.clone();
        differing["ai_lines_added"] = serde_json::json!(3);

        assert!(temp
            .queue
            .retain_line_measurement_scoped(&target, &retained)
            .unwrap());
        // Previously an AppError::Conflict that aborted the whole flush.
        for _ in 0..2 {
            assert!(!temp
                .queue
                .retain_line_measurement_scoped(&target, &differing)
                .unwrap());
        }

        temp.queue
            .mark_line_measurement_base_accepted(&target, "conflict-id")
            .unwrap();
        let pending = temp
            .queue
            .pending_line_measurements_scoped(&target, 100)
            .unwrap();
        assert_eq!(pending.len(), 1, "the first retained correction is kept");
        assert_eq!(pending[0].1["ai_lines_added"], 2);
        let quarantined: Vec<String> = temp
            .queue
            .conn
            .prepare("SELECT payload FROM line_measurement_conflicts WHERE heartbeat_id = ?1")
            .unwrap()
            .query_map(["conflict-id"], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(quarantined.len(), 1, "repeat conflicts are stored once");
        let quarantined: serde_json::Value = serde_json::from_str(&quarantined[0]).unwrap();
        assert_eq!(quarantined["ai_lines_added"], 3);
        assert_eq!(quarantined["revision"], 1);
    }

    #[test]
    fn delivery_snapshot_counts_only_time_heartbeats_as_backlog() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        temp.queue
            .retain_line_measurement_scoped(
                &target,
                &serde_json::json!({
                    "heartbeat_id": "metric-only",
                    "revision": 0,
                    "line_metric_version": "editor-before-after-v1"
                }),
            )
            .unwrap();

        let snapshot = temp
            .queue
            .capture_delivery_snapshot_force_scoped(&target)
            .unwrap()
            .unwrap();
        assert_eq!(snapshot.pending, Some(0));
        assert_eq!(snapshot.oldest_pending_at, None);
        let status = temp.queue.status_scoped(&target).unwrap();
        assert_eq!(status.line_metrics_pending, 1, "still visible locally");

        temp.queue
            .push_scoped(&row("hb-time", 1_000.0, 0), &target)
            .unwrap();
        let snapshot = temp
            .queue
            .capture_delivery_snapshot_force_scoped(&target)
            .unwrap()
            .unwrap();
        assert_eq!(snapshot.pending, Some(1));
        assert!(snapshot.oldest_pending_at.is_some());
    }

    #[test]
    fn unsupported_line_metrics_are_retained_until_the_base_is_accepted() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        let other = scope(ORIGIN, "other");
        let payload = serde_json::json!({
            "heartbeat_id": "stable-window-id",
            "revision": 0,
            "line_metric_version": "editor-before-after-v1",
            "line_measurement_status": "measured",
            "measurement_window_id": "stable-window-id",
            "ai_lines_added": 0,
            "ai_lines_deleted": 4
        });

        assert!(temp
            .queue
            .retain_line_measurement_scoped(&target, &payload)
            .unwrap());
        assert!(!temp
            .queue
            .retain_line_measurement_scoped(&target, &payload)
            .unwrap());
        assert!(temp
            .queue
            .pending_line_measurements_scoped(&target, 100)
            .unwrap()
            .is_empty());
        assert_eq!(
            temp.queue
                .status_scoped(&target)
                .unwrap()
                .line_metrics_pending,
            1
        );
        assert!(temp
            .queue
            .pending_line_measurements_scoped(&other, 100)
            .unwrap()
            .is_empty());

        temp.queue
            .mark_line_measurement_base_accepted(&target, "stable-window-id")
            .unwrap();
        let pending = temp
            .queue
            .pending_line_measurements_scoped(&target, 100)
            .unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].1["revision"], 1);
        assert_eq!(pending[0].1["ai_lines_added"], 0);

        temp.queue
            .remove_pending_line_measurement(pending[0].0)
            .unwrap();
        assert_eq!(
            temp.queue
                .status_scoped(&target)
                .unwrap()
                .line_metrics_pending,
            0
        );
    }

    #[test]
    fn delivery_success_is_recorded_for_the_same_opaque_queue() {
        let temp = TempQueue::new();
        let target = scope(ORIGIN, "mine");
        temp.queue.record_scope_delivery_success(&target).unwrap();
        let snapshot = temp
            .queue
            .capture_delivery_snapshot_scoped(&target)
            .unwrap()
            .unwrap();
        assert!(snapshot.last_successful_delivery_at.is_some());
        assert_eq!(snapshot.pending, Some(0));
        assert_eq!(snapshot.oldest_pending_at, None);
    }
    #[test]
    fn recovery_probe_is_scoped_bounded_and_respects_unknown_and_retry_after() {
        let temp = TempQueue::new();
        let mine = scope(ORIGIN, "mine");
        let other = scope(ORIGIN, "other");
        for index in 0..1191 {
            temp.queue
                .push_scoped(
                    &row(
                        &format!("recovery-{index}"),
                        1_800_000_000.0 - (index % 3) as f64 * 86400.0,
                        0,
                    ),
                    &mine,
                )
                .unwrap();
        }
        temp.queue.conn.execute("UPDATE heartbeat_queue SET retry_count=7+(id%9),next_retry_at=strftime('%s','now')+3600,failure_kind='network',failed_at=strftime('%s','now')-10",[]).unwrap();
        temp.queue
            .push_scoped(&row("legacy-unknown", 1_800_000_000.0, 0), &mine)
            .unwrap();
        temp.queue.conn.execute("UPDATE heartbeat_queue SET next_retry_at=strftime('%s','now')+3600 WHERE heartbeat_id='legacy-unknown'",[]).unwrap();
        temp.queue
            .push_scoped(&row("retry-after", 1_800_000_000.0, 0), &mine)
            .unwrap();
        let delayed = temp
            .queue
            .conn
            .query_row(
                "SELECT id FROM heartbeat_queue WHERE heartbeat_id='retry-after'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        temp.queue
            .record_row_failure(delayed, "server_error", Some(503), "http_5xx", Some(600))
            .unwrap();
        assert!(
            !temp.queue.prepare_recovery_scoped(&mine).unwrap(),
            "GET success alone cannot unlock recovery"
        );
        temp.queue.record_accepted(&mine, 1, false).unwrap();
        assert!(!temp.queue.prepare_recovery_scoped(&other).unwrap());
        assert!(temp.queue.prepare_recovery_scoped(&mine).unwrap());
        assert_eq!(temp.queue.eligible_len_scoped(&mine).unwrap(), 100);
        assert!(
            !temp.queue.prepare_recovery_scoped(&mine).unwrap(),
            "one probe per minute"
        );
        let claimed = temp.queue.claim_batch_scoped(&mine, "probe").unwrap();
        for (id, _) in claimed {
            temp.queue.remove(id).unwrap();
        }
        temp.queue.record_accepted(&mine, 100, true).unwrap();
        assert_eq!(temp.queue.eligible_len_scoped(&mine).unwrap(), 1091);
        let details = temp.queue.delivery_details_scoped(&mine).unwrap();
        assert_eq!(details.accepted_total, 101);
        assert!(details.next_retry_at.is_some());
        let deferred: i64 = temp
            .queue
            .conn
            .query_row(
                "SELECT count(*) FROM heartbeat_queue WHERE next_retry_at>strftime('%s','now')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(deferred, 2, "unknown reasons and Retry-After are preserved");
    }

    #[test]
    fn durable_batch_is_atomic_and_lease_cannot_be_stolen() {
        let temp = TempQueue::new();
        let mine = scope(ORIGIN, "mine");
        let payload = row("durable-revision", 1_800_000_000.0, 3);
        let claimed = temp
            .queue
            .persist_and_claim_scoped(std::slice::from_ref(&payload), &mine, "producer")
            .unwrap();
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].1, payload);
        assert!(temp
            .queue
            .claim_batch_scoped(&mine, "worker")
            .unwrap()
            .is_empty());
        temp.queue.renew_claim("producer").unwrap();
        temp.queue.release_claim("producer").unwrap();
        assert_eq!(
            temp.queue
                .claim_batch_scoped(&mine, "worker")
                .unwrap()
                .len(),
            1
        );
        temp.queue
            .conn
            .execute_batch("PRAGMA query_only=ON")
            .unwrap();
        assert!(temp
            .queue
            .persist_and_claim_scoped(
                &[row("write-failed", 1_800_000_001.0, 0)],
                &mine,
                "producer"
            )
            .is_err());
        assert_eq!(temp.queue.len_scoped(&mine).unwrap(), 1);
    }
}
