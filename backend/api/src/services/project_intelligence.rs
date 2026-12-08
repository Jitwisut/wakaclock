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
