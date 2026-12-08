use crate::model::project_intelligence::{ReplayCategory, ReplaySnapshot, SharedReplayEvent};
use sha2::{Digest, Sha256};

pub fn digest(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}

pub fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn replay_sharing_generation() -> Option<uuid::Uuid> {
    if !matches!(
        std::env::var("ATOAXIS_REPLAY_SHARING_ENABLED").as_deref(),
        Ok("true" | "1")
    ) {
        return None;
    }
    let generation = std::env::var("ATOAXIS_REPLAY_SHARING_GENERATION").ok()?;
    uuid::Uuid::parse_str(&generation)
        .ok()
        .filter(|id| !id.is_nil())
}

pub fn replay_token_hash(generation: uuid::Uuid, token: &str) -> Option<String> {
    if !is_digest(token) {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(generation.as_bytes());
    hash.update(token.as_bytes());
    Some(format!("{:x}", hash.finalize()))
}

pub fn sanitized_replay<'a>(
    events: impl IntoIterator<Item = (f64, &'a str)>,
) -> Option<ReplaySnapshot> {
    const MAX_EVENTS: usize = 200;
    let events = events.into_iter().take(MAX_EVENTS + 1).collect::<Vec<_>>();
    if events.len() > MAX_EVENTS || events.iter().any(|(at, _)| !at.is_finite() || *at < 0.0) {
        return None;
    }
    let day = |at: f64| (at / 86_400.0).floor() as i64;
    let mut first = None;
    let events = events
        .into_iter()
        .map(|(at, actor)| {
            let day = day(at);
            let start = *first.get_or_insert(day);
            let day_offset = u32::try_from(day.checked_sub(start)?).ok()?;
            let category = match actor {
                "ai_verified" => ReplayCategory::VerifiedAgent,
                "ai_inferred" | "ai_unknown" => ReplayCategory::UnattributedAgent,
                _ => ReplayCategory::Other,
            };
            Some(SharedReplayEvent {
                day_offset,
                category,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(ReplaySnapshot {
        schema_version: 1,
        events,
    })
}

pub fn annotation_available(kind: crate::model::project_intelligence::AnnotationKind) -> bool {
    use crate::model::project_intelligence::AnnotationKind;
    let name = match kind {
        AnnotationKind::Story => "ATOAXIS_PROJECT_INTELLIGENCE_STORY_NOTES_ENABLED",
        AnnotationKind::Assessment | AnnotationKind::Retention => {
            "ATOAXIS_PROJECT_INTELLIGENCE_EFFICIENCY_ENABLED"
        }
    };
    match std::env::var(name) {
        Err(std::env::VarError::NotPresent) => true,
        Ok(value) => matches!(value.as_str(), "true" | "1"),
        Err(_) => false,
    }
}

pub fn annotation_value(
    kind: crate::model::project_intelligence::AnnotationKind,
    value: serde_json::Value,
    now: chrono::DateTime<chrono::Utc>,
) -> Option<serde_json::Value> {
    use crate::model::project_intelligence::{AnnotationKind, ReceiptAssessment, RetentionReport};
    match kind {
        AnnotationKind::Story => {
            let note = value.as_str()?.trim();
            let characters = note.chars().count();
            (characters > 0 && characters <= 8_000 && !note.contains('\0'))
                .then(|| serde_json::Value::String(note.to_owned()))
        }
        AnnotationKind::Assessment => {
            let assessment = serde_json::from_value::<ReceiptAssessment>(value).ok()?;
            if assessment.intervened.is_none() && assessment.reworked.is_none() {
                return None;
            }
            serde_json::to_value(assessment).ok()
        }
        AnnotationKind::Retention => {
            let report = serde_json::from_value::<RetentionReport>(value).ok()?;
            if report.day_7.is_none() && report.day_30.is_none() {
                return None;
            }
            for (horizon, observation) in [(7, &report.day_7), (30, &report.day_30)] {
                let Some(item) = observation else { continue };
                let day = item
                    .observed_at
                    .date_naive()
                    .signed_duration_since(item.enrolled_at.date_naive())
                    .num_days();
                let total =
                    u64::from(item.retained) + u64::from(item.changed) + u64::from(item.unknown);
                if item.horizon_days != horizon
                    || day != i64::from(horizon)
                    || item.observed_at > now + chrono::TimeDelta::minutes(2)
                    || total == 0
                    || total > 100
                {
                    return None;
                }
            }
            if let (Some(early), Some(late)) = (&report.day_7, &report.day_30) {
                let total = |item: &crate::model::project_intelligence::RetentionObservation| {
                    item.retained + item.changed + item.unknown
                };
                if early.enrolled_at != late.enrolled_at || total(early) != total(late) {
                    return None;
                }
            }
            serde_json::to_value(report).ok()
        }
    }
}

pub async fn maintain_replay_shares(
    store: std::sync::Arc<crate::infrastructure::postgres::PostgresClient>,
) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(3_600));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tick.tick().await;
        let mut removed = 0;
        for _ in 0..20 {
            match crate::repository::project_intelligence::purge_expired_replay_batch(&store).await
            {
                Ok(0) => break,
                Ok(count) => removed += count,
                Err(_) => {
                    tracing::warn!("Project Intelligence replay retention batch failed");
                    break;
                }
            }
        }
        if removed > 0 {
            tracing::info!(removed, "Expired Project Intelligence shares removed");
        }
    }
}
