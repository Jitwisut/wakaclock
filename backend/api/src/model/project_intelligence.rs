use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecisionInput {
    pub title: String,
    pub reason: String,
    pub citation: Option<ReceiptCitation>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReceiptCitation {
    pub receipt_id: String,
    pub evidence_revision: String,
}

#[derive(Serialize)]
pub struct Decision {
    pub id: Uuid,
    pub title: String,
    pub reason: String,
    pub citation: Option<ReceiptCitation>,
    pub revision: i64,
    pub recorded_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayCategory {
    VerifiedAgent,
    UnattributedAgent,
    Other,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct SharedReplayEvent {
    pub day_offset: u32,
    pub category: ReplayCategory,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub struct ReplaySnapshot {
    pub schema_version: u8,
    pub events: Vec<SharedReplayEvent>,
}

#[derive(Serialize)]
pub struct ReplayShare {
    pub id: Uuid,
    pub expires_at: DateTime<Utc>,
}

pub struct StoredReplayShare {
    pub user_id: Uuid,
    pub project_id: Uuid,
    pub citation: ReceiptCitation,
    pub snapshot: ReplaySnapshot,
    pub created_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnnotationKind {
    Story,
    Assessment,
    Retention,
}

impl AnnotationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Story => "story",
            Self::Assessment => "assessment",
            Self::Retention => "retention",
        }
    }
}

#[derive(Default, Serialize)]
pub struct ReceiptAnnotation {
    pub revision: i64,
    pub value: Option<serde_json::Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReceiptAssessment {
    pub intervened: Option<bool>,
    pub reworked: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionObservation {
    pub enrolled_at: DateTime<Utc>,
    pub observed_at: DateTime<Utc>,
    pub horizon_days: u8,
    pub retained: u32,
    pub changed: u32,
    pub unknown: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionReport {
    pub day_7: Option<RetentionObservation>,
    pub day_30: Option<RetentionObservation>,
}
