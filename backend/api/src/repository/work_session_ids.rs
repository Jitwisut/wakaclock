//! Work session receipt ids, read from `ai_usage_events`. A receipt is one native session
//! per agent and collector, so one `ai_session_id` can hold several receipts.

use anyhow::Result;
use clickhouse::Row;
use serde::Deserialize;
use std::sync::Arc;
use uuid::Uuid;

use crate::infrastructure::database::ClickHouseClient;

/// The receipt id of an `ai_usage_events` row. `GET /api/v2/me/work-sessions/:id` finds a
/// session with this same expression, so a link built from it always opens that receipt.
pub const RECEIPT_ID_SQL: &str = "lower(hex(SHA256(concat(toString(user_id), ':', toString(length(ai_agent)), ':', ai_agent, ':', ifNull(collector_id, ''), ':', ai_session_id))))";

/// More session ids than this are not looked up in one request.
pub const MAX_RECEIPT_LOOKUPS: usize = 5_000;

/// Session ids per query. The client writes bound values into the query text, and a thousand
/// ids stay far below ClickHouse's default 256 KiB `max_query_size`.
pub const RECEIPT_LOOKUP_BATCH: usize = 1_000;

#[derive(Debug, Clone, Row, Deserialize, PartialEq, Eq)]
pub struct SessionReceiptRow {
    pub agent: String,
    pub session: String,
    /// At most two ids: enough to tell one receipt from several.
    pub receipt_ids: Vec<String>,
}

pub struct WorkSessionIdRepository {
    client: Arc<ClickHouseClient>,
}

impl WorkSessionIdRepository {
    pub fn new(client: Arc<ClickHouseClient>) -> Self {
        Self { client }
    }

    /// The receipts behind each native session id, over the whole session. A receipt covers
    /// every event of its session, so the lookup is not limited to the range on screen.
    pub async fn receipt_ids(
        &self,
        user_id: Uuid,
        sessions: &[String],
    ) -> Result<Vec<SessionReceiptRow>> {
        if sessions.is_empty() {
            return Ok(Vec::new());
        }
        let sql = format!(
            "SELECT ai_agent AS agent, ai_session_id AS session,
                    groupUniqArray(2)({RECEIPT_ID_SQL}) AS receipt_ids
             FROM wakaclock.ai_usage_events FINAL
             WHERE user_id = ? AND ai_session_id IN ?
             GROUP BY agent, session"
        );
        self.client
            .get_client()
            .query(&sql)
            .bind(user_id)
            .bind(sessions)
            .fetch_all::<SessionReceiptRow>()
            .await
            .map_err(|error| anyhow::anyhow!("Work session receipt id query failed: {error}"))
    }
}
