//! Links from overview pages to a work session receipt. A link is given only when the native
//! session maps to exactly one receipt; there is no join by time, model or project.

use anyhow::Result;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use uuid::Uuid;

use crate::infrastructure::database::ClickHouseClient;
use crate::repository::work_session_ids::{
    SessionReceiptRow, WorkSessionIdRepository, MAX_RECEIPT_LOOKUPS, RECEIPT_LOOKUP_BATCH,
};

/// A native session: the raw agent and `ai_session_id`. These stay inside the server.
pub type NativeSession = (String, String);

pub struct WorkSessionLinkService {
    repository: WorkSessionIdRepository,
}

impl WorkSessionLinkService {
    pub fn new(clickhouse: Arc<ClickHouseClient>) -> Self {
        Self {
            repository: WorkSessionIdRepository::new(clickhouse),
        }
    }

    /// The receipt id of each session that has exactly one. Links are an extra on the page that
    /// asks for them, so a failed lookup gives no links instead of failing that page. Too many
    /// sessions to look up give no links at all rather than links for an arbitrary part.
    pub async fn exact_receipts(
        &self,
        user_id: Uuid,
        sessions: &BTreeSet<NativeSession>,
    ) -> HashMap<NativeSession, String> {
        match self.lookup(user_id, sessions).await {
            Ok(links) => links,
            Err(error) => {
                tracing::warn!(%error, "work session receipt links are unavailable");
                HashMap::new()
            }
        }
    }

    async fn lookup(
        &self,
        user_id: Uuid,
        sessions: &BTreeSet<NativeSession>,
    ) -> Result<HashMap<NativeSession, String>> {
        let ids = sessions
            .iter()
            .map(|(_, session)| session.clone())
            .collect::<BTreeSet<_>>();
        if ids.is_empty() || ids.len() > MAX_RECEIPT_LOOKUPS {
            return Ok(HashMap::new());
        }
        let ids = ids.into_iter().collect::<Vec<_>>();
        let mut rows = Vec::new();
        // The ids are written into the query text, so batches keep it under ClickHouse's
        // query size limit. One native id is always in exactly one batch.
        for batch in ids.chunks(RECEIPT_LOOKUP_BATCH) {
            rows.extend(self.repository.receipt_ids(user_id, batch).await?);
        }
        Ok(exact_receipt_map(rows, sessions))
    }
}

/// Pure so the one-receipt rule can be tested without a database.
pub fn exact_receipt_map(
    rows: Vec<SessionReceiptRow>,
    wanted: &BTreeSet<NativeSession>,
) -> HashMap<NativeSession, String> {
    rows.into_iter()
        .filter_map(|row| {
            let key = (row.agent, row.session);
            if !wanted.contains(&key) {
                return None;
            }
            let [id] = <[String; 1]>::try_from(row.receipt_ids).ok()?;
            Some((key, id))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(agent: &str, session: &str, ids: &[&str]) -> SessionReceiptRow {
        SessionReceiptRow {
            agent: agent.into(),
            session: session.into(),
            receipt_ids: ids.iter().map(|id| (*id).to_string()).collect(),
        }
    }

    fn key(agent: &str, session: &str) -> NativeSession {
        (agent.into(), session.into())
    }

    #[test]
    fn links_only_a_session_with_exactly_one_receipt() {
        let wanted = BTreeSet::from([
            key("codex", "one"),
            key("codex", "two"),
            key("codex", "none"),
            key("claude-code", "legacy"),
        ]);
        let map = exact_receipt_map(
            vec![
                row("codex", "one", &["a"]),
                // Two collectors reported the same native id: two receipts, no guess.
                row("codex", "two", &["b", "c"]),
                row("codex", "none", &[]),
                // A collector-less (legacy) session still has exactly one receipt.
                row("claude-code", "legacy", &["d"]),
            ],
            &wanted,
        );
        assert_eq!(map.len(), 2);
        assert_eq!(map[&key("codex", "one")], "a");
        assert_eq!(map[&key("claude-code", "legacy")], "d");
    }

    #[tokio::test]
    #[ignore = "requires isolated CLICKHOUSE_TEST_URL"]
    async fn resolves_the_same_id_the_receipt_endpoint_reads() {
        let client = crate::test_support::clickhouse_client().await;
        crate::repository::ai_usage::AiUsageRepository::new(client.clone())
            .migrate()
            .await
            .unwrap();
        let user = Uuid::new_v4();
        let seeded = [
            ("codex", "one", Some("collector-a")),
            ("codex", "one", Some("collector-a")),
            ("codex", "two", Some("collector-a")),
            ("codex", "two", Some("collector-b")),
            ("claude-code", "legacy", None),
        ];
        for (index, (agent, session, collector)) in seeded.into_iter().enumerate() {
            client
                .get_client()
                .query(
                    "INSERT INTO wakaclock.ai_usage_events (user_id, date, usage_event_id, ai_session_id,
                        collector_id, event_time, ai_agent, prompt_count, token_source, version, received_at)
                     VALUES (?, toDate(toDateTime(?)), ?, ?, ?, ?, ?, 1, 'provider', 1, ?)",
                )
                .bind(user)
                .bind(1_791_000_000u32)
                .bind(format!("links-{index}"))
                .bind(session)
                .bind(collector)
                .bind(1_791_000_000u32 + index as u32)
                .bind(agent)
                .bind(1_791_000_000u32)
                .execute()
                .await
                .unwrap();
        }
        let mut wanted = BTreeSet::from([
            key("codex", "one"),
            key("codex", "two"),
            key("claude-code", "legacy"),
        ]);
        // Enough unknown sessions that the lookup takes more than one batch.
        wanted.extend((0..2 * RECEIPT_LOOKUP_BATCH).map(|n| key("codex", &format!("unseen-{n}"))));
        let links = WorkSessionLinkService::new(client.clone())
            .exact_receipts(user, &wanted)
            .await;
        assert_eq!(links.len(), 2, "two collectors on `two` give no link");
        for (key, id) in &links {
            #[derive(clickhouse::Row, serde::Deserialize)]
            struct Found {
                agent: String,
                session: String,
            }
            let found = client
                .get_client()
                .query(&format!(
                    "SELECT any(ai_agent) AS agent, any(ai_session_id) AS session
                     FROM wakaclock.ai_usage_events FINAL
                     WHERE user_id = ? AND {} = ?",
                    crate::repository::work_session_ids::RECEIPT_ID_SQL
                ))
                .bind(user)
                .bind(id)
                .fetch_one::<Found>()
                .await
                .unwrap();
            assert_eq!((found.agent, found.session), key.clone());
        }
    }

    #[tokio::test]
    async fn a_failed_lookup_gives_no_links_instead_of_an_error() {
        let unreachable = Arc::new(
            ClickHouseClient::new(&crate::config::ClickHouseConfig {
                url: "http://127.0.0.1:1".into(),
                user: None,
                password: None,
                database: "synthetic_only".into(),
            })
            .await
            .unwrap(),
        );
        let links = WorkSessionLinkService::new(unreachable)
            .exact_receipts(Uuid::new_v4(), &BTreeSet::from([key("codex", "one")]))
            .await;
        assert!(links.is_empty());
    }

    #[test]
    fn the_agent_is_part_of_the_match() {
        let wanted = BTreeSet::from([key("codex", "shared")]);
        let map = exact_receipt_map(vec![row("claude-code", "shared", &["x"])], &wanted);
        assert!(map.is_empty(), "another agent's session id must not link");
    }
}
