//! Immutable pre-CLI tool evidence in the existing broker database. Receipts are
//! retained after materialization; accepting a boundary never requires its pair.
//! All identity components are frozen by the caller and scoped to a verified owner.
use super::{AppError, BrokerEventV1, BrokerIngestOutcome, BrokerStore};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub(super) fn initialize(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS broker_tool_pairs (
            scope_id TEXT NOT NULL, pair_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            batch_json TEXT, last_error_code TEXT,
            next_event_index INTEGER NOT NULL DEFAULT 0,
            attempt_count INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(scope_id,pair_id)
        );
        CREATE TABLE IF NOT EXISTS broker_tool_boundaries (
            scope_id TEXT NOT NULL, observation_id TEXT NOT NULL,
            pair_id TEXT NOT NULL, phase TEXT NOT NULL,
            payload_hash TEXT NOT NULL, semantic_hash TEXT NOT NULL,
            observation_json TEXT NOT NULL,
            PRIMARY KEY(scope_id,observation_id),
            UNIQUE(scope_id,pair_id,phase)
        );
        CREATE INDEX IF NOT EXISTS broker_tool_pairs_pending
            ON broker_tool_pairs(scope_id,status,attempt_count);",
    )?;
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(broker_tool_pairs)")?
        .query_map([], |r| r.get(1))?
        .collect::<Result<_, _>>()?;
    if !columns.iter().any(|name| name == "next_event_index") {
        conn.execute(
            "ALTER TABLE broker_tool_pairs ADD COLUMN next_event_index INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS broker_replay_boundary_refs (
            scope_id TEXT NOT NULL, observation_id TEXT NOT NULL, receipt_ref TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            PRIMARY KEY(scope_id,observation_id)
        );
        CREATE INDEX IF NOT EXISTS broker_replay_ref_lookup
            ON broker_replay_boundary_refs(scope_id,receipt_ref);
        CREATE INDEX IF NOT EXISTS broker_replay_ref_expiry
            ON broker_replay_boundary_refs(expires_at);",
    )?;
    if !has_absence_column(conn)? {
        let migration = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        if !has_absence_column(&migration)? {
            migration.execute(
                "ALTER TABLE broker_replay_boundary_refs ADD COLUMN absence_json TEXT",
                [],
            )?;
        }
        migration.commit()?;
    }
    if !has_retention_columns(conn)? {
        let migration = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        if !has_retention_columns(&migration)? {
            // `received_at` stays NULL for rows written before this column existed;
            // retention falls back to their stored `observed_at` for those rows.
            migration.execute_batch(
                "ALTER TABLE broker_tool_boundaries ADD COLUMN received_at INTEGER;
                 ALTER TABLE broker_tool_boundaries ADD COLUMN payload_pruned INTEGER NOT NULL DEFAULT 0;
                 UPDATE broker_tool_boundaries SET payload_pruned=1
                  WHERE CASE WHEN json_valid(observation_json)
                        THEN json_extract(observation_json,'$.payload_pruned')=1 ELSE 0 END;",
            )?;
        }
        migration.commit()?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS broker_tool_boundaries_retention
            ON broker_tool_boundaries(payload_pruned,received_at);
        CREATE TABLE IF NOT EXISTS broker_retention_runs (
            name TEXT PRIMARY KEY NOT NULL, ran_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS broker_tool_boundary_loss_acknowledgements (
            scope_id TEXT NOT NULL, pair_id TEXT NOT NULL,
            before_observation_id TEXT NOT NULL, before_payload_hash TEXT NOT NULL,
            before_semantic_hash TEXT NOT NULL,
            after_observation_id TEXT NOT NULL, after_payload_hash TEXT NOT NULL,
            after_semantic_hash TEXT NOT NULL,
            failed_phase TEXT NOT NULL CHECK(failed_phase IN ('before','after')),
            activity_start_id TEXT NOT NULL, activity_end_id TEXT NOT NULL,
            backup_hash TEXT NOT NULL,
            acknowledged_at INTEGER NOT NULL, rolled_back_at INTEGER,
            PRIMARY KEY(scope_id,pair_id)
        );",
    )?;
    Ok(())
}

fn has_retention_columns(conn: &Connection) -> Result<bool, AppError> {
    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(broker_tool_boundaries)")?
        .query_map([], |r| r.get(1))?
        .collect::<Result<_, _>>()?;
    Ok(columns.iter().any(|name| name == "payload_pruned"))
}

/// Settled pairs keep their full workspace snapshots this long before only the
/// identity columns (ids, phase, payload/semantic hashes) and `observed_at` remain.
pub const TOOL_BOUNDARY_PAYLOAD_RETENTION_DAYS: i64 = 7;
const TOOL_BOUNDARY_PRUNE_INTERVAL_SECONDS: i64 = 6 * 60 * 60;
const TOOL_BOUNDARY_PRUNE_BATCH: i64 = 500;
const TOOL_BOUNDARY_PRUNE_RUN: &str = "tool_boundary_payloads";

fn has_absence_column(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('broker_replay_boundary_refs') WHERE name='absence_json')",
        [], |row| row.get(0),
    )
}

pub struct BoundaryReceipt<'a> {
    pub scope_id: &'a str,
    pub observation_id: &'a str,
    pub pair_id: &'a str,
    pub phase: &'a str,
    pub payload_hash: &'a str,
    /// Binds phase, original time and owner/adapter/surface as well as metadata.
    pub semantic_hash: &'a str,
    pub observation_json: &'a str,
    pub unavailable: bool,
}

pub struct ReplayBoundaryPair {
    pub before: String,
    pub after: String,
    pub before_absence: Option<String>,
    pub after_absence: Option<String>,
}

pub struct StoredToolPair {
    pub observations: Vec<String>,
    pub batch: Option<Vec<BrokerEventV1>>,
    pub next_event_index: usize,
}

impl BrokerStore {
    pub fn replay_collector_id() -> Result<String, AppError> {
        let conn = Connection::open_with_flags(
            crate::queue::Queue::db_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        Ok(conn.query_row(
            "SELECT device_id FROM delivery_device_state WHERE singleton=1",
            [],
            |row| row.get(0),
        )?)
    }

    pub fn replay_boundary_observation(
        &self,
        scope: &str,
        observation: &str,
        payload_hash: &str,
    ) -> Result<Option<String>, AppError> {
        Ok(self.conn.query_row(
            "SELECT observation_json FROM broker_tool_boundaries
             WHERE scope_id=?1 AND observation_id=?2 AND payload_hash=?3 AND phase IN ('before','after')
               AND payload_pruned=0",
            params![scope, observation, payload_hash],
            |row| row.get(0),
        ).optional()?)
    }

    pub fn bind_replay_boundary_ref(
        &self,
        scope: &str,
        observation: &str,
        receipt_ref: &str,
        expires_at: i64,
        absence_json: Option<&str>,
    ) -> Result<(), AppError> {
        let now = chrono::Utc::now().timestamp();
        self.conn.execute(
            "DELETE FROM broker_replay_boundary_refs WHERE expires_at <= ?1",
            [now],
        )?;
        if expires_at <= now {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO broker_replay_boundary_refs(scope_id,observation_id,receipt_ref,expires_at,absence_json)
             VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(scope_id,observation_id) DO UPDATE SET receipt_ref='conflict'
             WHERE receipt_ref<>excluded.receipt_ref OR absence_json IS NOT excluded.absence_json",
            params![scope, observation, receipt_ref, expires_at, absence_json],
        )?;
        Ok(())
    }

    pub fn replay_boundary_pairs(
        scope: &str,
        receipt_ref: &str,
    ) -> Result<Vec<ReplayBoundaryPair>, AppError> {
        let mut conn = Connection::open_with_flags(
            super::broker_db_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let tx = conn.transaction()?;
        let now = chrono::Utc::now().timestamp();
        let candidate_count: u32 = tx.query_row(
            "SELECT COUNT(DISTINCT b.pair_id) FROM broker_replay_boundary_refs r
             JOIN broker_tool_boundaries b USING(scope_id,observation_id)
             WHERE r.scope_id=?1 AND r.receipt_ref=?2 AND r.expires_at>?3",
            params![scope, receipt_ref, now],
            |row| row.get(0),
        )?;
        if candidate_count > 1 {
            return Err(AppError::Conflict("replay_boundary_ambiguous".into()));
        }
        let projections = if has_absence_column(&tx)? {
            "rb.absence_json,ra.absence_json"
        } else {
            "NULL,NULL"
        };
        let sql = format!(
            "SELECT b.observation_json,a.observation_json,{projections}
             FROM broker_replay_boundary_refs rb
             JOIN broker_tool_boundaries b USING(scope_id,observation_id)
             JOIN broker_tool_pairs p ON p.scope_id=b.scope_id AND p.pair_id=b.pair_id
             JOIN broker_tool_boundaries a ON a.scope_id=b.scope_id AND a.pair_id=b.pair_id AND a.phase='after'
             JOIN broker_replay_boundary_refs ra ON ra.scope_id=a.scope_id AND ra.observation_id=a.observation_id
             WHERE rb.scope_id=?1 AND rb.receipt_ref=?2 AND b.phase='before'
               AND ra.receipt_ref=rb.receipt_ref AND p.status='materialized'
               AND rb.expires_at>?3 AND ra.expires_at>?3
             LIMIT 2"
        );
        let mut query = tx.prepare(&sql)?;
        let rows = query.query_map(params![scope, receipt_ref, now], |row| {
            Ok(ReplayBoundaryPair {
                before: row.get(0)?,
                after: row.get(1)?,
                before_absence: row.get(2)?,
                after_absence: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// ACK boundary evidence only after this immediate FULL-synchronous transaction
    /// commits. A reused phase/ID cannot replace the original measurement.
    pub fn accept_tool_boundary(
        &mut self,
        receipt: BoundaryReceipt<'_>,
    ) -> Result<BrokerIngestOutcome, AppError> {
        if !matches!(receipt.phase, "before" | "after" | "abort") {
            return Err(AppError::Validation(
                "producer_boundary_phase_invalid".into(),
            ));
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<(String, String, String, String)> = tx
            .query_row(
                "SELECT pair_id,phase,payload_hash,semantic_hash FROM broker_tool_boundaries
             WHERE scope_id=?1 AND observation_id=?2",
                params![receipt.scope_id, receipt.observation_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((pair, phase, hash, semantic)) = existing {
            if pair != receipt.pair_id
                || phase != receipt.phase
                || hash != receipt.payload_hash
                || semantic != receipt.semantic_hash
            {
                return Err(AppError::Conflict("producer_boundary_id_conflict".into()));
            }
            tx.commit()?;
            return Ok(BrokerIngestOutcome::Duplicate);
        }
        let occupied: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM broker_tool_boundaries WHERE scope_id=?1 AND pair_id=?2
                AND (phase=?3 OR (phase IN ('after','abort') AND ?3 IN ('after','abort'))))",
            params![receipt.scope_id, receipt.pair_id, receipt.phase],
            |r| r.get(0),
        )?;
        if occupied {
            return Err(AppError::Conflict(
                "producer_boundary_phase_conflict".into(),
            ));
        }
        tx.execute(
            "INSERT OR IGNORE INTO broker_tool_pairs(scope_id,pair_id) VALUES(?1,?2)",
            params![receipt.scope_id, receipt.pair_id],
        )?;
        tx.execute(
            "INSERT INTO broker_tool_boundaries(scope_id,observation_id,pair_id,phase,payload_hash,semantic_hash,observation_json,received_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![receipt.scope_id,receipt.observation_id,receipt.pair_id,receipt.phase,receipt.payload_hash,receipt.semantic_hash,receipt.observation_json,chrono::Utc::now().timestamp()],
        )?;
        if receipt.unavailable || receipt.phase == "abort" {
            tx.execute("UPDATE broker_tool_pairs SET status=?3,last_error_code=?4 WHERE scope_id=?1 AND pair_id=?2 AND status='pending'",
                params![receipt.scope_id,receipt.pair_id,if receipt.unavailable {"unavailable"} else {"aborted"},if receipt.unavailable {Some("producer_measurement_unavailable")} else {None}])?;
        }
        tx.commit()?;
        Ok(BrokerIngestOutcome::Accepted)
    }

    pub fn pending_tool_pairs(&self, scope: &str, limit: usize) -> Result<Vec<String>, AppError> {
        Ok(self
            .pending_tool_pairs_scoped(&[scope.to_owned()], limit)?
            .into_iter()
            .map(|(_, pair)| pair)
            .collect())
    }

    /// Fairness spans verified historical scopes as well as pairs within an owner.
    pub fn pending_tool_pairs_scoped(
        &self,
        scopes: &[String],
        limit: usize,
    ) -> Result<Vec<(String, String)>, AppError> {
        let mut statement=self.conn.prepare(
            "SELECT p.scope_id,p.pair_id FROM broker_tool_pairs p WHERE p.scope_id IN (SELECT value FROM json_each(?1)) AND p.status='pending'
             AND (SELECT COUNT(*) FROM broker_tool_boundaries b WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id)=2
             ORDER BY p.attempt_count,p.scope_id,p.pair_id LIMIT ?2")?;
        let rows = statement.query_map(
            params![serde_json::to_string(scopes)?, limit.min(1000) as i64],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn load_tool_pair(
        &self,
        scope: &str,
        pair: &str,
    ) -> Result<Option<StoredToolPair>, AppError> {
        let batch: Option<(Option<String>,usize)> = self.conn.query_row(
            "SELECT batch_json,next_event_index FROM broker_tool_pairs WHERE scope_id=?1 AND pair_id=?2 AND status='pending'",
            params![scope,pair], |r| Ok((r.get(0)?,r.get(1)?)),
        ).optional()?;
        let Some((batch, next_event_index)) = batch else {
            return Ok(None);
        };
        let mut statement = self.conn.prepare(
            "SELECT observation_json FROM broker_tool_boundaries WHERE scope_id=?1 AND pair_id=?2 ORDER BY phase",
        )?;
        let observations = statement
            .query_map(params![scope, pair], |r| r.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Some(StoredToolPair {
            observations,
            next_event_index,
            batch: batch.map(|json| serde_json::from_str(&json)).transpose()?,
        }))
    }

    /// Persist the complete duration-assigned event batch before any broker ingest.
    /// Concurrent drainers read the winner's frozen batch, never rewrite it.
    pub fn freeze_tool_batch(
        &self,
        scope: &str,
        pair: &str,
        batch: &[BrokerEventV1],
    ) -> Result<Vec<BrokerEventV1>, AppError> {
        self.conn.execute(
            "UPDATE broker_tool_pairs SET batch_json=?3 WHERE scope_id=?1 AND pair_id=?2 AND batch_json IS NULL AND status='pending'",
            params![scope,pair,serde_json::to_string(batch)?],
        )?;
        let json: String = self.conn.query_row(
            "SELECT batch_json FROM broker_tool_pairs WHERE scope_id=?1 AND pair_id=?2",
            params![scope, pair],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_str(&json)?)
    }

    pub fn finish_tool_pair(&self, scope: &str, pair: &str, status: &str) -> Result<(), AppError> {
        if !matches!(status, "materialized" | "aborted" | "unavailable") {
            return Err(AppError::Validation(
                "producer_boundary_status_invalid".into(),
            ));
        }
        self.conn.execute(
            "UPDATE broker_tool_pairs SET status=?3,last_error_code=CASE WHEN last_error_code='producer_clock_unconfirmed' OR ?3='unavailable' THEN last_error_code ELSE NULL END WHERE scope_id=?1 AND pair_id=?2 AND status='pending'",
            params![scope,pair,status],
        )?;
        Ok(())
    }

    /// Progress is committed only after the corresponding broker chunk is durable.
    /// A lost progress write replays that same chunk, preserving per-event duration.
    pub fn advance_tool_pair(&self, scope: &str, pair: &str, next: usize) -> Result<(), AppError> {
        self.conn.execute("UPDATE broker_tool_pairs SET next_event_index=MAX(next_event_index,?3) WHERE scope_id=?1 AND pair_id=?2 AND status='pending'",params![scope,pair,next as i64])?;
        Ok(())
    }

    pub fn tool_boundary_health(&self, scope: &str) -> Result<serde_json::Value, AppError> {
        let count = |condition: &str| -> Result<i64, AppError> {
            Ok(self.conn.query_row(
                &format!(
                    "SELECT COUNT(*) FROM broker_tool_pairs p WHERE scope_id=?1 AND {condition}"
                ),
                params![scope],
                |r| r.get(0),
            )?)
        };
        // Count both in one read. A receipt whose exact retained evidence no
        // longer matches leaves the original failure actionable.
        let (unavailable_total, acknowledged): (i64, i64) = self.conn.query_row(
            "SELECT COUNT(*), COUNT(a.pair_id)
             FROM broker_tool_pairs p
             LEFT JOIN broker_tool_boundary_loss_acknowledgements a
               ON a.scope_id=p.scope_id AND a.pair_id=p.pair_id
               AND a.rolled_back_at IS NULL
               AND p.last_error_code='producer_measurement_unavailable'
               AND p.batch_json IS NULL AND p.next_event_index=0
               AND EXISTS(SELECT 1 FROM broker_tool_boundaries b
                   WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id AND b.phase='before'
                     AND b.observation_id=a.before_observation_id
                     AND b.payload_hash=a.before_payload_hash AND b.semantic_hash=a.before_semantic_hash
                     AND b.payload_pruned=0
                     AND CASE WHEN json_valid(b.observation_json) THEN
                       CASE a.failed_phase
                         WHEN 'before' THEN
                           json_type(b.observation_json,'$.metadata.snapshot')='null'
                           AND json_extract(b.observation_json,'$.metadata.measurement_error')=
                             'tool_boundary_measurement_unavailable'
                         WHEN 'after' THEN
                           json_type(b.observation_json,'$.metadata.snapshot')='object'
                           AND json_type(b.observation_json,'$.metadata.measurement_error')='null'
                       END ELSE 0 END)
               AND EXISTS(SELECT 1 FROM broker_tool_boundaries b
                   WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id AND b.phase='after'
                     AND b.observation_id=a.after_observation_id
                     AND b.payload_hash=a.after_payload_hash AND b.semantic_hash=a.after_semantic_hash
                     AND b.payload_pruned=0
                     AND CASE WHEN json_valid(b.observation_json) THEN
                       CASE a.failed_phase
                         WHEN 'after' THEN
                           json_type(b.observation_json,'$.metadata.snapshot')='null'
                           AND json_extract(b.observation_json,'$.metadata.measurement_error')=
                             'tool_boundary_measurement_unavailable'
                         WHEN 'before' THEN
                           json_type(b.observation_json,'$.metadata.snapshot')='object'
                           AND json_type(b.observation_json,'$.metadata.measurement_error')='null'
                       END ELSE 0 END)
             WHERE p.scope_id=?1 AND p.status='unavailable'",
            [scope],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(serde_json::json!({
            "pending":count("status='pending'")?,
            "ready":count("status='pending' AND (SELECT COUNT(*) FROM broker_tool_boundaries b WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id)=2")?,
            "unavailable":unavailable_total-acknowledged,
            "unavailable_total":unavailable_total,
            "acknowledged":acknowledged,
            "retry_pending":count("status='pending' AND last_error_code IS NOT NULL")?,
            "materialized":count("status='materialized'")?,
            "aborted":count("status='aborted'")?,
            "clock_unconfirmed":count("last_error_code='producer_clock_unconfirmed'")?
        }))
    }

    /// Replace the workspace snapshots of settled (materialized or aborted) pairs
    /// older than the retention window with a small stub. Rows are never deleted:
    /// the ids and hashes keep a late re-send classified as `Duplicate`, and
    /// observations still bound to an unexpired replay reference are kept whole.
    /// Pending pairs are left untouched. Runs at most every six hours once a pass
    /// finishes; an unfinished pass (more than `max_batches` batches) continues
    /// on the next call. Returns the number of rows pruned.
    pub fn prune_settled_tool_boundary_payloads(
        &self,
        now: chrono::DateTime<chrono::Utc>,
        max_batches: usize,
    ) -> Result<usize, AppError> {
        let now_ts = now.timestamp();
        let last: Option<i64> = self
            .conn
            .query_row(
                "SELECT ran_at FROM broker_retention_runs WHERE name=?1",
                [TOOL_BOUNDARY_PRUNE_RUN],
                |r| r.get(0),
            )
            .optional()?;
        if last.is_some_and(|ran| now_ts - ran < TOOL_BOUNDARY_PRUNE_INTERVAL_SECONDS) {
            return Ok(0);
        }
        let cutoff = now - chrono::Duration::days(TOOL_BOUNDARY_PAYLOAD_RETENTION_DAYS);
        let cutoff_iso = cutoff.to_rfc3339_opts(chrono::SecondsFormat::Micros, true);
        // A pair that kept a single boundary past the window will never get its
        // other half (the producer only keeps its own before copy for 7 days), so
        // it can never materialize. Settle it as aborted so its snapshot becomes
        // prunable instead of growing the broker forever. Pairs with both halves
        // or a staged batch are left to the materializer.
        self.conn.execute(
            "UPDATE broker_tool_pairs AS p
             SET status='aborted', last_error_code='stale_pending_aborted'
             WHERE p.status='pending' AND p.batch_json IS NULL
               AND (SELECT COUNT(*) FROM broker_tool_boundaries b
                    WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id)=1
               AND EXISTS (SELECT 1 FROM broker_tool_boundaries b
                    WHERE b.scope_id=p.scope_id AND b.pair_id=p.pair_id
                      AND CASE WHEN b.received_at IS NOT NULL THEN b.received_at < ?1
                               WHEN json_valid(b.observation_json)
                               THEN json_extract(b.observation_json,'$.observed_at') < ?2
                               ELSE 0 END)",
            params![cutoff.timestamp(), cutoff_iso],
        )?;
        let mut pruned = 0usize;
        let mut finished = false;
        for _ in 0..max_batches {
            let changed = self.conn.execute(
                "UPDATE broker_tool_boundaries
                 SET payload_pruned=1,
                     observation_json=json_object('payload_pruned',1,'observed_at',
                        CASE WHEN json_valid(observation_json)
                        THEN json_extract(observation_json,'$.observed_at') END)
                 WHERE rowid IN (
                    SELECT b.rowid FROM broker_tool_boundaries b
                    JOIN broker_tool_pairs p ON p.scope_id=b.scope_id AND p.pair_id=b.pair_id
                    WHERE b.payload_pruned=0 AND p.status IN ('materialized','aborted')
                      AND CASE WHEN b.received_at IS NOT NULL THEN b.received_at < ?1
                               WHEN json_valid(b.observation_json)
                               THEN json_extract(b.observation_json,'$.observed_at') < ?2
                               ELSE 0 END
                      AND NOT EXISTS (SELECT 1 FROM broker_replay_boundary_refs r
                          WHERE r.scope_id=b.scope_id AND r.observation_id=b.observation_id
                            AND r.expires_at > ?3)
                    LIMIT ?4)",
                params![
                    cutoff.timestamp(),
                    cutoff_iso,
                    now_ts,
                    TOOL_BOUNDARY_PRUNE_BATCH
                ],
            )?;
            pruned += changed;
            if (changed as i64) < TOOL_BOUNDARY_PRUNE_BATCH {
                finished = true;
                break;
            }
        }
        if finished {
            self.conn.execute(
                "INSERT INTO broker_retention_runs(name,ran_at) VALUES(?1,?2)
                 ON CONFLICT(name) DO UPDATE SET ran_at=excluded.ran_at",
                params![TOOL_BOUNDARY_PRUNE_RUN, now_ts],
            )?;
        }
        if pruned > 0 {
            let mode: i64 = self
                .conn
                .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))?;
            // Only an INCREMENTAL database can return pages to the filesystem
            // here; otherwise freed pages are reused by later inserts.
            if mode == 2 {
                // Each step of this pragma frees part of the freelist; it must be
                // stepped to completion (execute_batch stops after the first row).
                let mut vacuum = self.conn.prepare("PRAGMA incremental_vacuum")?;
                let mut rows = vacuum.query([])?;
                while rows.next()?.is_some() {}
            }
        }
        Ok(pruned)
    }

    pub fn note_tool_pair_retry(
        &self,
        scope: &str,
        pair: &str,
        code: &str,
    ) -> Result<(), AppError> {
        self.conn.execute(
            "UPDATE broker_tool_pairs SET attempt_count=attempt_count+1,last_error_code=COALESCE(NULLIF(?3,''),last_error_code) WHERE scope_id=?1 AND pair_id=?2 AND status='pending'",
            params![scope,pair,code],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn receipt<'a>(scope: &'a str, id: &'a str, phase: &'a str) -> BoundaryReceipt<'a> {
        BoundaryReceipt {
            scope_id: scope,
            observation_id: id,
            pair_id: "pair",
            phase,
            payload_hash: "hash",
            semantic_hash: "semantic",
            observation_json: "{}",
            unavailable: false,
        }
    }
    #[test]
    fn ready_selection_is_fair_across_verified_owner_scopes() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-fairness-{}.db",
            uuid::Uuid::new_v4()
        ));
        let mut store = BrokerStore::open_at(&path).unwrap();
        for scope in ["owner-a", "owner-b"] {
            store
                .accept_tool_boundary(receipt(scope, "start", "before"))
                .unwrap();
            store
                .accept_tool_boundary(receipt(scope, "end", "after"))
                .unwrap();
        }
        let scopes = vec!["owner-a".into(), "owner-b".into()];
        assert_eq!(
            store.pending_tool_pairs_scoped(&scopes, 1).unwrap()[0].0,
            "owner-a"
        );
        store.note_tool_pair_retry("owner-a", "pair", "").unwrap();
        assert_eq!(
            store.pending_tool_pairs_scoped(&scopes, 1).unwrap()[0].0,
            "owner-b"
        );
        assert_eq!(
            store.tool_boundary_health("owner-a").unwrap()["retry_pending"],
            0
        );
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn acknowledgement_counts_only_exact_unavailable_evidence_and_respects_rollback() {
        let conn = Connection::open_in_memory().unwrap();
        initialize(&conn).unwrap();
        let mut store = BrokerStore { conn };
        let before_json = r#"{"metadata":{"snapshot":{},"measurement_error":null}}"#;
        let after_json = r#"{"metadata":{"snapshot":null,"measurement_error":"tool_boundary_measurement_unavailable"}}"#;
        for scope in ["owner-a", "owner-b"] {
            let mut before = receipt(scope, "start", "before");
            before.observation_json = before_json;
            store.accept_tool_boundary(before).unwrap();
            let mut after = receipt(scope, "end", "after");
            after.observation_json = after_json;
            after.unavailable = true;
            store.accept_tool_boundary(after).unwrap();
        }
        let check = |store: &BrokerStore, unresolved, acknowledged| {
            let health = store.tool_boundary_health("owner-a").unwrap();
            assert_eq!(health["unavailable_total"], 1);
            assert_eq!(health["unavailable"], unresolved);
            assert_eq!(health["acknowledged"], acknowledged);
            assert_eq!(
                store.tool_boundary_health("owner-b").unwrap()["unavailable"],
                1
            );
        };
        check(&store, 1, 0);
        store
            .conn
            .execute_batch(
                "INSERT INTO broker_tool_boundary_loss_acknowledgements VALUES(
                'owner-a','pair','start','hash','semantic','end','wrong','semantic',
                'after','activity-start','activity-end','backup',1,NULL
            );",
            )
            .unwrap();
        check(&store, 1, 0);
        store
            .conn
            .execute_batch(
                "UPDATE broker_tool_boundary_loss_acknowledgements
             SET after_payload_hash='hash',failed_phase='before'",
            )
            .unwrap();
        check(&store, 1, 0);
        store
            .conn
            .execute_batch(
                "UPDATE broker_tool_boundary_loss_acknowledgements SET failed_phase='after'",
            )
            .unwrap();
        check(&store, 0, 1);
        store
            .conn
            .execute_batch("UPDATE broker_tool_boundary_loss_acknowledgements SET rolled_back_at=2")
            .unwrap();
        check(&store, 1, 0);
    }

    #[test]
    fn scope_order_conflict_receipts_survive_reopen_and_completion() {
        let path =
            std::env::temp_dir().join(format!("tool-boundaries-{}.db", uuid::Uuid::new_v4()));
        {
            let mut store = BrokerStore::open_at(&path).unwrap();
            assert_eq!(
                store
                    .accept_tool_boundary(receipt("owner-a", "end", "after"))
                    .unwrap(),
                BrokerIngestOutcome::Accepted
            );
            assert!(store.pending_tool_pairs("owner-a", 10).unwrap().is_empty());
            store
                .accept_tool_boundary(receipt("owner-b", "start", "before"))
                .unwrap();
            assert!(store.pending_tool_pairs("owner-a", 10).unwrap().is_empty());
            store
                .accept_tool_boundary(receipt("owner-a", "start", "before"))
                .unwrap();
            assert_eq!(
                store.pending_tool_pairs("owner-a", 10).unwrap(),
                vec!["pair"]
            );
            assert!(store
                .accept_tool_boundary(receipt("owner-a", "other-start", "before"))
                .is_err());
            assert!(store
                .accept_tool_boundary(receipt("owner-a", "abort", "abort"))
                .is_err());
            let mut changed = receipt("owner-a", "end", "after");
            changed.semantic_hash = "changed-time";
            assert!(store.accept_tool_boundary(changed).is_err());
            store.freeze_tool_batch("owner-a", "pair", &[]).unwrap();
            store
                .finish_tool_pair("owner-a", "pair", "materialized")
                .unwrap();
        }
        let mut store = BrokerStore::open_at(&path).unwrap();
        assert!(store.pending_tool_pairs("owner-a", 10).unwrap().is_empty());
        assert_eq!(
            store
                .accept_tool_boundary(receipt("owner-a", "end", "after"))
                .unwrap(),
            BrokerIngestOutcome::Duplicate
        );
        assert!(store.load_tool_pair("owner-b", "pair").unwrap().is_some());
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    fn json_for(store: &BrokerStore, scope: &str, id: &str) -> String {
        store
            .conn
            .query_row(
                "SELECT observation_json FROM broker_tool_boundaries WHERE scope_id=?1 AND observation_id=?2",
                params![scope, id],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn pair<'a>(
        scope: &'a str,
        pair: &'a str,
        id: &'a str,
        phase: &'a str,
        json: &'a str,
    ) -> BoundaryReceipt<'a> {
        BoundaryReceipt {
            scope_id: scope,
            observation_id: id,
            pair_id: pair,
            phase,
            payload_hash: "hash",
            semantic_hash: "semantic",
            observation_json: json,
            unavailable: false,
        }
    }

    #[test]
    fn retention_strips_only_settled_unreferenced_snapshots_past_the_window() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-retention-{}.db",
            uuid::Uuid::new_v4()
        ));
        let big = r#"{"observed_at":"2026-12-01T00:00:00Z","metadata":{"snapshot":"large"}}"#;
        let mut store = BrokerStore::open_at(&path).unwrap();
        for (p, a, b) in [
            ("done", "d1", "d2"),
            ("replayed", "r1", "r2"),
            ("open", "o1", ""),
        ] {
            store
                .accept_tool_boundary(pair("s", p, a, "before", big))
                .unwrap();
            if !b.is_empty() {
                store
                    .accept_tool_boundary(pair("s", p, b, "after", big))
                    .unwrap();
                store.finish_tool_pair("s", p, "materialized").unwrap();
            }
        }
        // Both halves arrived but the pair is not materialized yet: a stale
        // single-boundary pair is settled as aborted, this one must stay pending.
        store
            .accept_tool_boundary(pair("s", "open", "o2", "after", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "cancel", "c1", "before", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "cancel", "c2", "abort", big))
            .unwrap();
        let live_ref = chrono::Utc::now().timestamp() + 30 * 86_400;
        store
            .bind_replay_boundary_ref("s", "r1", "receipt", live_ref, None)
            .unwrap();

        // Inside the window nothing changes.
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(chrono::Utc::now(), 10)
                .unwrap(),
            0
        );
        let later = chrono::Utc::now() + chrono::Duration::days(8);
        // The first call above finished a pass, so the 6-hour gate applies.
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(chrono::Utc::now(), 10)
                .unwrap(),
            0
        );
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(later, 10)
                .unwrap(),
            5
        );
        for id in ["d1", "d2", "r2", "c1", "c2"] {
            let stub: serde_json::Value = serde_json::from_str(&json_for(&store, "s", id)).unwrap();
            assert_eq!(stub["payload_pruned"], 1);
            assert_eq!(stub["observed_at"], "2026-12-01T00:00:00Z");
        }
        assert_eq!(json_for(&store, "s", "r1"), big, "replay-bound row kept");
        assert_eq!(json_for(&store, "s", "o1"), big, "pending pair kept");
        assert_eq!(
            store
                .load_tool_pair("s", "open")
                .unwrap()
                .unwrap()
                .observations
                .len(),
            2
        );
        // A late re-send of a pruned observation is still a duplicate.
        assert_eq!(
            store
                .accept_tool_boundary(pair("s", "done", "d2", "after", big))
                .unwrap(),
            BrokerIngestOutcome::Duplicate
        );
        assert!(store
            .accept_tool_boundary(pair("s", "done", "d3", "after", big))
            .is_err());
        assert!(store
            .replay_boundary_observation("s", "d1", "hash")
            .unwrap()
            .is_none());
        assert_eq!(store.tool_boundary_health("s").unwrap()["materialized"], 2);
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn retention_uses_observed_at_for_legacy_rows_and_resumes_unfinished_passes() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-retention-legacy-{}.db",
            uuid::Uuid::new_v4()
        ));
        let old = r#"{"observed_at":"2026-01-01T00:00:00Z"}"#;
        let fresh = r#"{"observed_at":"2999-01-01T00:00:00Z"}"#;
        let mut store = BrokerStore::open_at(&path).unwrap();
        let ids: Vec<(String, String)> = (0..501)
            .map(|i| (format!("p{i}"), format!("o{i}")))
            .collect();
        for (p, o) in &ids {
            store
                .accept_tool_boundary(pair("s", p, o, "abort", old))
                .unwrap();
        }
        store
            .accept_tool_boundary(pair("s", "new", "n1", "abort", fresh))
            .unwrap();
        store
            .conn
            .execute("UPDATE broker_tool_boundaries SET received_at=NULL", [])
            .unwrap();
        let now = chrono::Utc::now();
        // One full batch leaves the pass unfinished, so the next call continues.
        assert_eq!(
            store.prune_settled_tool_boundary_payloads(now, 1).unwrap(),
            500
        );
        assert_eq!(
            store.prune_settled_tool_boundary_payloads(now, 1).unwrap(),
            1
        );
        assert_eq!(
            store.prune_settled_tool_boundary_payloads(now, 1).unwrap(),
            0
        );
        assert_eq!(json_for(&store, "s", "n1"), fresh);
        drop(store);
        // Reopening re-runs initialize without touching stubs or the marker column.
        let store = BrokerStore::open_at(&path).unwrap();
        let pruned: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM broker_tool_boundaries WHERE payload_pruned=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pruned, 501);
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn migration_marks_rows_stubbed_before_the_retention_columns_existed() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-retention-migrate-{}.db",
            uuid::Uuid::new_v4()
        ));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"CREATE TABLE broker_tool_boundaries (
                    scope_id TEXT NOT NULL, observation_id TEXT NOT NULL,
                    pair_id TEXT NOT NULL, phase TEXT NOT NULL,
                    payload_hash TEXT NOT NULL, semantic_hash TEXT NOT NULL,
                    observation_json TEXT NOT NULL,
                    PRIMARY KEY(scope_id,observation_id),
                    UNIQUE(scope_id,pair_id,phase));
                 INSERT INTO broker_tool_boundaries VALUES
                    ('s','a','p','before','h','x','{"payload_pruned":1,"observed_at":"2026-01-01T00:00:00Z"}'),
                    ('s','b','p','after','h','x','{"observed_at":"2026-01-01T00:00:00Z"}'),
                    ('s','c','q','before','h','x','not json');"#,
            )
            .unwrap();
        }
        let store = BrokerStore::open_at(&path).unwrap();
        let flags: Vec<i64> = store
            .conn
            .prepare("SELECT payload_pruned FROM broker_tool_boundaries ORDER BY observation_id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(flags, vec![1, 0, 0]);
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn single_boundary_pairs_past_the_window_are_aborted_then_pruned() {
        let path =
            std::env::temp_dir().join(format!("tool-boundary-stale-{}.db", uuid::Uuid::new_v4()));
        let mut store = BrokerStore::open_at(&path).unwrap();
        let big = r#"{"observed_at":"2026-01-01T00:00:00Z","pad":"snapshot"}"#;
        store
            .accept_tool_boundary(pair("s", "orphan", "o1", "before", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "late-after", "l1", "after", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "both", "b1", "before", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "both", "b2", "after", big))
            .unwrap();
        store
            .accept_tool_boundary(pair("s", "staged", "s1", "before", big))
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE broker_tool_pairs SET batch_json='{}' WHERE pair_id='staged'",
                [],
            )
            .unwrap();
        let status = |store: &BrokerStore, pair: &str| -> (String, Option<String>) {
            store
                .conn
                .query_row(
                    "SELECT status,last_error_code FROM broker_tool_pairs WHERE pair_id=?1",
                    [pair],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
        };
        // Inside the window nothing changes.
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(chrono::Utc::now(), 4)
                .unwrap(),
            0
        );
        assert_eq!(status(&store, "orphan").0, "pending");

        let later = chrono::Utc::now() + chrono::Duration::days(8);
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(later, 4)
                .unwrap(),
            2
        );
        for orphan in ["orphan", "late-after"] {
            assert_eq!(
                status(&store, orphan),
                ("aborted".into(), Some("stale_pending_aborted".into()))
            );
        }
        assert_eq!(status(&store, "both").0, "pending");
        assert_eq!(status(&store, "staged").0, "pending");
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn pruning_returns_every_freed_page_to_the_filesystem() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-freelist-{}.db",
            uuid::Uuid::new_v4()
        ));
        let big = format!(
            r#"{{"observed_at":"2026-01-01T00:00:00Z","pad":"{}"}}"#,
            "x".repeat(200_000)
        );
        let mut store = BrokerStore::open_at(&path).unwrap();
        for i in 0..20 {
            let (p, o) = (format!("p{i}"), format!("o{i}"));
            store
                .accept_tool_boundary(pair("s", &p, &o, "abort", &big))
                .unwrap();
        }
        let later = chrono::Utc::now() + chrono::Duration::days(8);
        assert_eq!(
            store
                .prune_settled_tool_boundary_payloads(later, 4)
                .unwrap(),
            20
        );
        let free: i64 = store
            .conn
            .query_row("PRAGMA freelist_count", [], |r| r.get(0))
            .unwrap();
        assert_eq!(free, 0, "incremental_vacuum must run to completion");
        drop(store);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn new_broker_databases_return_freed_pages_incrementally() {
        let path = std::env::temp_dir().join(format!(
            "tool-boundary-autovacuum-{}.db",
            uuid::Uuid::new_v4()
        ));
        let store = BrokerStore::open_at(&path).unwrap();
        let mode: i64 = store
            .conn
            .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, 2);
        drop(store);
        let _ = std::fs::remove_file(path);
    }
}
