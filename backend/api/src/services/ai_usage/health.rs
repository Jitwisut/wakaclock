//! Verification never re-ingests usage. Only an exact, post-activation
//! match with a dated quote can enter the price repair path.
use super::{ai_usage_payload_hash, history::History, AiUsageRecord, AiUsageService};
use crate::repository::ai_usage::Receipt;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Metric {
    agent: String,
    pending: u64,
    stale: u64,
    failed: u64,
    conflicts: u64,
    unconfirmed: u64,
    schema_errors: u64,
    awaiting: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    collector_id: Uuid,
    records: Vec<AiUsageRecord>,
    metrics: Vec<Metric>,
}

impl Check {
    pub fn valid(&self) -> bool {
        let mut seen = std::collections::HashSet::new();
        self.records.len() <= 128
            && self.metrics.len() == 3
            && ["codex", "claude-code", "antigravity"].iter().all(|a| {
                self.metrics
                    .iter()
                    .any(|m| m.agent == *a && m.stale <= m.pending)
            })
            && self.records.iter().all(|r| {
                r.validate().is_ok()
                    && seen.insert(&r.usage_event_id)
                    && r.collector_id.as_deref() == Some(self.collector_id.to_string().as_str())
            })
    }
}

fn status(rows: &[&Receipt], hash: &str) -> &'static str {
    match rows {
        [] => "missing",
        [row] if row.event_payload_hash.as_deref() == Some(hash) => {
            if row.estimated_cost_microusd.is_some() {
                "verified"
            } else {
                "unpriced"
            }
        }
        _ => "mismatch",
    }
}

fn eligible(rows: &[&Receipt], hash: &str, since: Option<u32>) -> bool {
    status(rows, hash) == "unpriced"
        && rows[0].pricing_version.is_none()
        && since.is_some_and(|t| t > 0 && rows[0].received_at >= t)
}

impl AiUsageService {
    pub async fn check_usage(&self, user: Uuid, check: Check) -> Result<Vec<(String, String)>> {
        let ids: Vec<_> = check
            .records
            .iter()
            .map(|r| r.usage_event_id.clone())
            .collect();
        let rows = self.repo.receipts(user, &ids).await?;
        let since = std::env::var("ATOAXIS_AI_REPAIR_SINCE")
            .ok()
            .and_then(|s| s.parse().ok());
        let history = if rows.iter().any(|r| r.estimated_cost_microusd.is_none()) {
            History::load().await
        } else {
            None
        };
        let mut results = Vec::new();
        let mut repaired = false;
        for record in &check.records {
            let id = &record.usage_event_id;
            let matching: Vec<_> = rows.iter().filter(|r| &r.usage_event_id == id).collect();
            let hash = ai_usage_payload_hash(record)?;
            let mut result = status(&matching, &hash);
            // Limit expensive synchronous mutations to one per check.
            if eligible(&matching, &hash, since) {
                if let Some((cost, version)) = history.as_ref().and_then(|h| h.quote(record)) {
                    if repaired {
                        results.push((id.clone(), "deferred".to_owned()));
                        continue;
                    }
                    self.repo
                        .fill_price(user, matching[0], cost, &version)
                        .await?;
                    repaired = true;
                    let after = self.repo.receipts(user, std::slice::from_ref(id)).await?;
                    result = status(&after.iter().collect::<Vec<_>>(), &hash);
                    anyhow::ensure!(
                        after.len() == 1
                            && result == "verified"
                            && after[0].estimated_cost_microusd == Some(cost)
                            && after[0].pricing_version.as_ref() == Some(&version),
                        "price verification failed"
                    );
                }
            }
            results.push((id.clone(), result.to_owned()));
        }
        self.repo
            .report_health(
                user,
                check.collector_id,
                &serde_json::to_string(&check.metrics)?,
            )
            .await?;
        Ok(results)
    }

    pub async fn data_health(&self, user: Uuid) -> Result<Value> {
        let (coverage, reports) = self.repo.health_summary(user).await?;
        let reports=reports.into_iter().map(|r|Ok(json!({"reported_at":r.reported_at,"metrics":serde_json::from_str::<Vec<Metric>>(&r.metrics)?}))).collect::<Result<Vec<Value>>>()?;
        Ok(
            json!({"coverage":coverage,"reports":reports,"pricing":History::load().await.map(|h|h.freshness()),"now":chrono::Utc::now().timestamp()}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unique_exact_new_blank_receipts_can_be_repaired() {
        let mut row = Receipt {
            usage_event_id: "id".into(),
            event_payload_hash: Some("hash".into()),
            estimated_cost_microusd: None,
            pricing_version: None,
            received_at: 100,
            version: 1,
        };
        assert_eq!(status(&[], "hash"), "missing");
        assert!(!eligible(&[&row, &row], "hash", Some(99)));
        assert!(!eligible(&[&row], "wrong", Some(99)));
        assert!(!eligible(&[&row], "hash", None));
        assert!(!eligible(&[&row], "hash", Some(101)));
        assert!(eligible(&[&row], "hash", Some(100)));
        row.pricing_version = Some("old".into());
        assert!(!eligible(&[&row], "hash", Some(100)));
        row.estimated_cost_microusd = Some(0);
        assert_eq!(status(&[&row], "hash"), "verified");
        assert!(!eligible(&[&row], "hash", Some(100)));
    }
}
