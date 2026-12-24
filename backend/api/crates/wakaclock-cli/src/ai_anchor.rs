//! `wakaclock ai anchor`: metadata-only conversation anchors for AI agent hooks.
//!
//! WakaTime's own Claude Code parser records a heartbeat at every user prompt and
//! at every tool result that names a file (reads included), then joins them with
//! its 15-minute timeout. The AtoAxis plugin only reported edits and file-changing
//! shell/MCP calls, so a session of prompts and reads broke the chain. An anchor is
//! the missing point: a zero-length, non-write AI heartbeat on the project root.
//!
//! It never carries a duration of its own (no active seconds, no segment, no line
//! counts); the server's existing idle-gap rule decides whether two neighbouring
//! points are one session. Its entity is the project root, never the file that was
//! read: a file entity would collide with the editor's 120-second same-file dedup
//! and could become a matched-authorship base. The prompt text, the file path and
//! any tool input are never accepted (unknown fields are refused).

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use wakaclock_core::{
    ai::{
        is_safe_event_id, normalize_agent_id, ActivityPoint, AiConfidence, AiEditEvent,
        AiEventSource,
    },
    api_client::ApiClient,
    broker::BrokerChangeKind,
    config::Config,
    heartbeat::Heartbeat,
};

/// Largest anchor envelope accepted on stdin; it holds only short identifiers.
pub(crate) const MAX_ANCHOR_INPUT_BYTES: usize = 16 * 1024;
/// Agents whose hooks are installed to send anchors.
const ANCHOR_AGENTS: &[&str] = &["claude-code"];
/// Tools whose log points may be sent. Empty until each tool is certified against a
/// real session and the owner turns it on, because every point is a timeline anchor.
const POINT_AGENTS: &[&str] = &[];

pub(crate) fn sends_points(agent: &str) -> bool {
    POINT_AGENTS.contains(&agent)
}
/// A hook fires at the moment it reports. Older or future times are refused
/// rather than placed somewhere they would bridge unrelated work.
const MAX_PAST: ChronoDuration = ChronoDuration::hours(24);
const MAX_FUTURE: ChronoDuration = ChronoDuration::minutes(5);

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AnchorKind {
    /// The user submitted a prompt to the agent.
    Prompt,
    /// The agent's file-read tool completed.
    FileRead,
}

impl AnchorKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Prompt => "prompt",
            Self::FileRead => "file_read",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AnchorInput {
    pub(crate) schema_version: u32,
    pub(crate) agent: String,
    pub(crate) kind: AnchorKind,
    pub(crate) project_root: String,
    #[serde(default)]
    pub(crate) session_id: Option<String>,
    #[serde(default)]
    pub(crate) call_id: Option<String>,
    #[serde(default)]
    pub(crate) provider: Option<String>,
    #[serde(default)]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) occurred_at: Option<DateTime<Utc>>,
}

/// An opaque identifier from the hook payload: bounded printable ASCII, no spaces.
fn reference(value: Option<String>, field: &str) -> Result<Option<String>, String> {
    let Some(value) = value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    else {
        return Ok(None);
    };
    if value.len() > 256 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(format!("anchor_{field}_invalid"));
    }
    Ok(Some(value))
}

/// Provider/model labels: short identifiers only, never free text.
fn label(value: Option<String>, field: &str) -> Result<Option<String>, String> {
    let Some(value) = value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    else {
        return Ok(None);
    };
    if value.len() > 128
        || !value.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'-' | b'_' | b'.' | b':' | b'/' | b'@' | b'[' | b']')
        })
    {
        return Err(format!("anchor_{field}_invalid"));
    }
    Ok(Some(value))
}

/// A validated anchor ready to become a heartbeat.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Anchor {
    pub(crate) agent: String,
    pub(crate) kind: AnchorKind,
    pub(crate) project_root: PathBuf,
    pub(crate) session_id: Option<String>,
    pub(crate) call_id: Option<String>,
    pub(crate) provider: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) occurred_at: DateTime<Utc>,
}

impl Anchor {
    pub(crate) fn parse(bytes: &[u8], now: DateTime<Utc>) -> Result<Self, String> {
        if bytes.len() > MAX_ANCHOR_INPUT_BYTES {
            return Err("anchor_input_too_large".into());
        }
        let input: AnchorInput =
            serde_json::from_slice(bytes).map_err(|_| "anchor_input_invalid".to_string())?;
        if input.schema_version != 1 {
            return Err("anchor_schema_unsupported".into());
        }
        let agent = normalize_agent_id(&input.agent);
        if !ANCHOR_AGENTS.contains(&agent.as_str()) {
            return Err("anchor_agent_unsupported".into());
        }
        let root = PathBuf::from(&input.project_root);
        if !root.is_absolute() || input.project_root.chars().any(char::is_control) || !root.is_dir()
        {
            return Err("anchor_project_root_invalid".into());
        }
        let occurred_at = input.occurred_at.unwrap_or(now);
        if occurred_at < now - MAX_PAST || occurred_at > now + MAX_FUTURE {
            return Err("anchor_time_out_of_range".into());
        }
        let session_id = reference(input.session_id, "session")?;
        let call_id = reference(input.call_id, "call")?;
        if input.kind == AnchorKind::FileRead && call_id.is_none() {
            // Every tool result carries its call id; without one a retry could not
            // be recognised as the same anchor.
            return Err("anchor_call_missing".into());
        }
        Ok(Self {
            agent,
            kind: input.kind,
            project_root: root,
            session_id,
            call_id,
            provider: label(input.provider, "provider")?,
            model: label(input.model, "model")?,
            occurred_at,
        })
    }

    /// Stable across hook retries: the tool call id when there is one, otherwise
    /// the prompt's own time (one submission fires the hook once).
    pub(crate) fn event_id(&self) -> String {
        let moment = match &self.call_id {
            Some(call) => format!("call:{call}"),
            None => format!("time:{}", self.occurred_at.timestamp_millis()),
        };
        let material = format!(
            "anchor-v1\0{}\0{}\0{}\0{}",
            self.agent,
            self.session_id.as_deref().unwrap_or(""),
            self.kind.as_str(),
            moment
        );
        let digest = Sha256::digest(material.as_bytes());
        format!("anchor-v1-{}", &hex(&digest)[..40])
    }

    pub(crate) fn heartbeat(&self, config: &Config) -> Heartbeat {
        anchor_heartbeat(
            config,
            AiEditEvent {
                provider: self.provider.clone(),
                model: self.model.clone(),
                session_id: self.session_id.clone(),
                ..anchor_event(
                    AiEventSource::AgentHook,
                    self.event_id(),
                    &self.agent,
                    self.occurred_at,
                    &self.project_root,
                )
            },
        )
    }
}

/// The same point read from a tool's own log. `None` when it cannot be sent: it has
/// no absolute project folder to stand on, or its ID is not safe to transport.
pub(crate) fn point_heartbeat(config: &Config, point: &ActivityPoint) -> Option<Heartbeat> {
    let root = point.project_root.as_ref()?;
    if !root.is_absolute() || !is_safe_event_id(&point.point_id) {
        return None;
    }
    Some(anchor_heartbeat(
        config,
        AiEditEvent {
            provider: point.provider.clone(),
            model: point.model.clone(),
            session_id: point.session_id.clone(),
            ..anchor_event(
                AiEventSource::Transcript,
                point.point_id.clone(),
                &point.agent,
                point.occurred_at,
                root,
            )
        },
    ))
}

/// What a hook anchor and a log point have in common: a verified point on the
/// project root that claims no file, no lines and no tokens.
fn anchor_event(
    source: AiEventSource,
    event_id: String,
    agent: &str,
    occurred_at: DateTime<Utc>,
    root: &Path,
) -> AiEditEvent {
    AiEditEvent {
        event_id,
        agent: agent.to_string(),
        provider: None,
        model: None,
        session_id: None,
        turn_id: None,
        identity_message_id: None,
        identity_status: None,
        identity_reason: None,
        identity_source: None,
        tool_event_id: None,
        producer_surface: None,
        occurred_at,
        entity: root.to_path_buf(),
        project_root: Some(root.to_path_buf()),
        change_kind: BrokerChangeKind::Modify,
        previous_entity: None,
        lines_added: None,
        lines_deleted: None,
        input_tokens: None,
        output_tokens: None,
        source,
        confidence: AiConfidence::Verified,
    }
}

/// The shared builder gives the same identity, attribution, project and machine
/// fields as every other AI heartbeat; the anchor then drops every claim of work:
/// not a write, no lines, no active time, no segment.
fn anchor_heartbeat(config: &Config, event: AiEditEvent) -> Heartbeat {
    let mut heartbeat = crate::build_ai_heartbeat(config, &event, 0.0);
    heartbeat.user_agent = "wakaclock-cli/ai-anchor".to_string();
    heartbeat.heartbeat_id = Some(event.event_id);
    heartbeat.is_write = false;
    heartbeat.language = None;
    heartbeat.ai_lines_added = None;
    heartbeat.ai_lines_deleted = None;
    heartbeat.active_seconds = Some(0.0);
    heartbeat.activity_segments.clear();
    heartbeat
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Durably queue one anchor. Delivery is left to the normal delivery path, so a
/// hook never waits on the network.
pub(crate) fn run(
    config: &Config,
    api_client: &ApiClient,
    bytes: &[u8],
) -> Result<serde_json::Value, String> {
    let anchor = Anchor::parse(bytes, Utc::now())?;
    let heartbeat = anchor.heartbeat(config);
    let id = heartbeat.heartbeat_id.clone().unwrap_or_default();
    let report = api_client
        .queue_heartbeats(vec![heartbeat])
        .map_err(|_| "anchor_queue_failed".to_string())?;
    let status = if report.queued > 0 {
        "queued"
    } else if report.deduped > 0 {
        "deduplicated"
    } else {
        return Err("anchor_not_queued".into());
    };
    Ok(serde_json::json!({"status": status, "heartbeat_id": id, "kind": anchor.kind.as_str()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use wakaclock_core::heartbeat::{ActorType, EntityType};

    /// A project root that exists for the duration of one test.
    struct Root(PathBuf);

    impl Root {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Root {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tempdir() -> Root {
        let dir = std::env::temp_dir().join(format!("wakaclock-anchor-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Root(dir)
    }

    fn input(root: &Path, kind: &str, extra: serde_json::Value) -> Vec<u8> {
        let mut value = serde_json::json!({
            "schema_version": 1,
            "agent": "claude-code",
            "kind": kind,
            "project_root": root.to_string_lossy(),
            "session_id": "session-1",
        });
        for (key, field) in extra.as_object().unwrap() {
            value[key] = field.clone();
        }
        serde_json::to_vec(&value).unwrap()
    }

    fn now() -> DateTime<Utc> {
        "2026-12-08T10:00:00Z".parse().unwrap()
    }

    #[test]
    fn anchor_is_a_zero_length_ai_point_on_the_project_root() {
        let root = tempdir();
        let anchor =
            Anchor::parse(&input(root.path(), "prompt", serde_json::json!({})), now()).unwrap();
        let heartbeat = anchor.heartbeat(&Config::default());
        assert_eq!(heartbeat.entity, root.path().to_string_lossy());
        assert!(!heartbeat.is_write);
        assert_eq!(heartbeat.active_seconds, Some(0.0));
        assert!(heartbeat.activity_segments.is_empty());
        assert_eq!(heartbeat.ai_lines_added, None);
        assert_eq!(heartbeat.ai_lines_deleted, None);
        assert_eq!(heartbeat.ai_agent.as_deref(), Some("claude-code"));
        assert_eq!(heartbeat.ai_source.as_deref(), Some("agent_hook"));
        assert!(heartbeat.actor_type.is_ai(), "{:?}", heartbeat.actor_type);
        assert_ne!(heartbeat.actor_type, ActorType::Unknown);
        assert!(heartbeat.is_ai_generated);
        assert_eq!(heartbeat.user_agent, "wakaclock-cli/ai-anchor");
        assert_eq!(heartbeat.time, now().timestamp() as f64);
        assert!(heartbeat
            .heartbeat_id
            .as_deref()
            .unwrap()
            .starts_with("anchor-v1-"));
        assert_eq!(heartbeat.session_id.as_deref(), Some("session-1"));
    }

    #[test]
    fn identity_is_stable_per_call_and_distinct_per_kind() {
        let root = tempdir();
        let read = |call: &str| {
            Anchor::parse(
                &input(
                    root.path(),
                    "file_read",
                    serde_json::json!({"call_id": call}),
                ),
                now(),
            )
            .unwrap()
            .event_id()
        };
        assert_eq!(read("toolu_1"), read("toolu_1"));
        assert_ne!(read("toolu_1"), read("toolu_2"));
        let prompt = Anchor::parse(
            &input(
                root.path(),
                "prompt",
                serde_json::json!({"call_id": "toolu_1"}),
            ),
            now(),
        )
        .unwrap()
        .event_id();
        assert_ne!(prompt, read("toolu_1"));
    }

    #[test]
    fn prompt_text_file_paths_and_tool_input_are_refused() {
        let root = tempdir();
        for field in [
            "prompt",
            "file_path",
            "tool_input",
            "tool_response",
            "content",
        ] {
            let bytes = input(
                root.path(),
                "prompt",
                serde_json::json!({ field: "PRIVATE" }),
            );
            assert_eq!(
                Anchor::parse(&bytes, now()).unwrap_err(),
                "anchor_input_invalid",
                "{field}"
            );
        }
    }

    #[test]
    fn invalid_envelopes_are_refused() {
        let root = tempdir();
        let case = |extra: serde_json::Value, kind: &str| {
            Anchor::parse(&input(root.path(), kind, extra), now()).unwrap_err()
        };
        assert_eq!(
            case(serde_json::json!({"schema_version": 2}), "prompt"),
            "anchor_schema_unsupported"
        );
        assert_eq!(
            case(serde_json::json!({"agent": "vscode"}), "prompt"),
            "anchor_agent_unsupported"
        );
        assert_eq!(
            case(
                serde_json::json!({"project_root": "relative/dir"}),
                "prompt"
            ),
            "anchor_project_root_invalid"
        );
        assert_eq!(
            case(
                serde_json::json!({"project_root": root.path().join("missing").to_string_lossy()}),
                "prompt"
            ),
            "anchor_project_root_invalid"
        );
        assert_eq!(
            case(serde_json::json!({}), "file_read"),
            "anchor_call_missing"
        );
        assert_eq!(
            case(serde_json::json!({"session_id": "has space"}), "prompt"),
            "anchor_session_invalid"
        );
        assert_eq!(
            case(serde_json::json!({"model": "free text model"}), "prompt"),
            "anchor_model_invalid"
        );
        assert_eq!(
            case(
                serde_json::json!({"occurred_at": "2026-12-06T10:00:00Z"}),
                "prompt"
            ),
            "anchor_time_out_of_range"
        );
        assert_eq!(case(serde_json::json!({}), "edit"), "anchor_input_invalid");
        let large = vec![b' '; MAX_ANCHOR_INPUT_BYTES + 1];
        assert_eq!(
            Anchor::parse(&large, now()).unwrap_err(),
            "anchor_input_too_large"
        );
    }

    #[test]
    fn an_anchor_never_collides_with_a_file_heartbeat_in_its_project() {
        // The root entity keeps an anchor out of the client's 120-second same-file
        // rule: a read of `src/lib.rs` must neither swallow nor be swallowed by the
        // editor's own heartbeat on that file a second later.
        let root = tempdir();
        let anchor = Anchor::parse(
            &input(
                root.path(),
                "file_read",
                serde_json::json!({"call_id": "toolu_1"}),
            ),
            now(),
        )
        .unwrap()
        .heartbeat(&Config::default());
        let mut editor = Heartbeat::new(
            Config::default().user_id,
            root.path()
                .join("src/lib.rs")
                .to_string_lossy()
                .into_owned(),
            EntityType::File,
            "vscode".to_string(),
        );
        editor.time = anchor.time + 1.0;
        assert!(!editor.is_duplicate_of(&anchor));
        assert!(!anchor.is_duplicate_of(&editor));
    }

    const EXPECTED_HOOK_ANCHOR: &str = r#"{"active_seconds":0.0,"actor_confidence":1.0,"actor_type":"ai_verified","ai_agent":"claude-code","ai_confidence":"verified","ai_event_id":"anchor-v1-4619f7da6b7f360f0b59e414ea13c7d9ab0216e4","ai_lines_added":null,"ai_lines_deleted":null,"ai_model":"claude-x","ai_provider":"anthropic","ai_source":"agent_hook","ast_confidence":null,"ast_language":null,"branch":null,"category":"coding","chars_added":null,"chars_deleted":null,"cursor_position":null,"date":"2026-12-08","dependencies":[],"entity":"ROOT","entity_type":"file","heartbeat_id":"anchor-v1-4619f7da6b7f360f0b59e414ea13c7d9ab0216e4","human_lines_added":null,"human_lines_deleted":null,"identity_schema_version":1,"identity_source":"agent_hook","identity_status":"confirmed","is_ai_generated":true,"is_write":false,"keystrokes":null,"language":null,"line_number":null,"lines":null,"project":null,"revision":0,"session_id":"session-1","time":1796724000.0,"user_agent":"wakaclock-cli/ai-anchor"}"#;

    fn point(root: Option<PathBuf>) -> ActivityPoint {
        ActivityPoint {
            point_id: "copilot-point-1".into(),
            agent: "copilot".into(),
            kind: wakaclock_core::ai::ActivityPointKind::Reply,
            provider: Some("github".into()),
            model: Some("model-x".into()),
            session_id: Some("session-1".into()),
            occurred_at: now(),
            project_root: root,
        }
    }

    #[test]
    fn a_log_point_is_the_same_anchor_from_a_transcript() {
        let root = tempdir();
        let heartbeat = point_heartbeat(&Config::default(), &point(Some(root.path().into())))
            .expect("sendable");
        assert_eq!(heartbeat.heartbeat_id.as_deref(), Some("copilot-point-1"));
        assert_eq!(heartbeat.ai_event_id.as_deref(), Some("copilot-point-1"));
        assert_eq!(heartbeat.entity, root.path().to_string_lossy());
        assert_eq!(heartbeat.ai_source.as_deref(), Some("transcript"));
        assert_eq!(heartbeat.ai_agent.as_deref(), Some("copilot"));
        assert_eq!(heartbeat.user_agent, "wakaclock-cli/ai-anchor");
        assert_eq!(heartbeat.time, now().timestamp() as f64);
        assert_eq!(heartbeat.session_id.as_deref(), Some("session-1"));
        assert!(!heartbeat.is_write);
        assert!(heartbeat.is_ai_generated);
        assert_eq!(heartbeat.language, None);
        assert_eq!(heartbeat.ai_lines_added, None);
        assert_eq!(heartbeat.ai_lines_deleted, None);
        assert_eq!(heartbeat.active_seconds, Some(0.0));
        assert!(heartbeat.activity_segments.is_empty());
        assert!(heartbeat.validate().is_ok());
    }

    #[test]
    fn a_log_point_without_an_absolute_project_is_not_sendable() {
        let config = Config::default();
        assert!(point_heartbeat(&config, &point(None)).is_none());
        assert!(point_heartbeat(&config, &point(Some("relative/dir".into()))).is_none());
    }

    #[test]
    fn no_tool_sends_log_points_yet() {
        for agent in [
            "copilot",
            "cursor",
            "windsurf",
            "claude-code",
            "codex",
            "gemini-cli",
            "antigravity",
        ] {
            assert!(!sends_points(agent), "{agent}");
        }
    }

    #[test]
    fn hook_anchor_heartbeat_is_exactly_this() {
        let root = tempdir();
        let anchor = Anchor::parse(
            &input(
                root.path(),
                "file_read",
                serde_json::json!({"call_id": "toolu_1", "provider": "anthropic", "model": "claude-x"}),
            ),
            now(),
        )
        .unwrap();
        let mut heartbeat = serde_json::to_value(anchor.heartbeat(&Config::default())).unwrap();
        for field in [
            "created_at",
            "user_id",
            "machine",
            "editor",
            "operating_system",
        ] {
            heartbeat.as_object_mut().unwrap().remove(field);
        }
        let text = serde_json::to_string(&heartbeat)
            .unwrap()
            .replace(&*root.path().to_string_lossy(), "ROOT");
        assert_eq!(text, EXPECTED_HOOK_ANCHOR);
    }
}
