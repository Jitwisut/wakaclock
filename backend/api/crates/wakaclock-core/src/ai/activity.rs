//! Codex activity evidence, separate from file mutations. No transcript contents
//! or tool arguments enter the durable v2 envelope or cursor context.
use super::jsonl::JsonlCursorReader;
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct BrokerActivityEventV2 {
    pub schema_version: u8,
    pub event_id: String,
    pub revision: u32,
    pub session_id: String,
    pub project_root: PathBuf,
    pub kind: ActivityKind,
    pub operation_id: String,
    pub occurred_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub provenance: String,
    pub tool: Option<String>,
    pub status: Option<String>,
    pub producer_surface: String,
    #[serde(default)]
    pub monitoring_only: bool,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    TaskStart,
    TaskEnd,
    ToolStart,
    ToolEnd,
    MessageComplete,
}

/// Provider-neutral project activity. v2 remains a nested, unchanged evidence
/// contract; edits and usage retain their existing independent streams.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BrokerActivityEventV3 {
    pub schema_version: u8,
    pub adapter_id: String,
    pub execution_surface: String,
    pub provider_schema_version: String,
    pub activity: BrokerActivityEventV2,
}
impl BrokerActivityEventV3 {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 3
            || super::AdapterRegistry::builtin()
                .get(&self.adapter_id)
                .is_none()
            || !["cli", "ide", "desktop", "inline", "mcp", "unknown"]
                .contains(&self.execution_surface.as_str())
            || self.provider_schema_version.is_empty()
            || self.provider_schema_version.len() > 80
            || !self
                .provider_schema_version
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        {
            return Err("invalid_activity_v3_contract".into());
        }
        self.activity.validate()
    }
    pub fn normalized(&self) -> Result<BrokerActivityEventV2, String> {
        self.validate()?;
        let mut event = self.activity.clone();
        if self.adapter_id != "codex" {
            event.event_id = opaque(&format!(
                "activity-v3\0{}\0{}\0{}\0{:?}",
                self.adapter_id, event.session_id, event.operation_id, event.kind
            ));
            // Identical operation identity permits native to revise a wrapper;
            // no wall-clock proximity, line counts or transcript text are used.
            event.revision =
                event.revision.saturating_mul(2) + u32::from(event.provenance == "native");
        }
        event.validate()?;
        Ok(event)
    }
}

impl BrokerActivityEventV2 {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 2
            || self.event_id.is_empty()
            || !self.project_root.is_absolute()
            || self.session_id.is_empty()
        {
            return Err("invalid_activity_metadata".into());
        }
        let token = |s: &str, limit: usize| {
            !s.is_empty()
                && s.len() <= limit
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_-.:/".contains(c))
        };
        if !token(&self.event_id, 256)
            || !token(&self.operation_id, 256)
            || !token(&self.session_id, 256)
            || !token(&self.producer_surface, 80)
            || !matches!(self.provenance.as_str(), "native" | "wrapper")
            || self.tool.as_deref().is_some_and(|v| !token(v, 160))
            || self.status.as_deref().is_some_and(|v| !token(v, 80))
            || self.revision > 1_000_000
            || self.tool.as_deref().is_some_and(waits_for_user) && self.started_at.is_some()
        {
            return Err("invalid_activity_metadata".into());
        }
        if self.occurred_at > Utc::now() + chrono::Duration::minutes(5)
            || self.started_at.is_some_and(|s| s > self.occurred_at)
        {
            return Err("invalid_activity_timestamp".into());
        }
        if self.started_at.is_some() && self.kind != ActivityKind::ToolEnd {
            return Err("only_tools_carry_measured_intervals".into());
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActivityCursor {
    #[serde(default)]
    pub capture_since: Option<DateTime<Utc>>,
    #[serde(default)]
    pub capture_until: Option<DateTime<Utc>>,
    pub offset: u64,
    pub file_identity: String,
    pub context: ActivityContext,
}
impl ActivityCursor {
    pub fn observed_surface(&self) -> &str {
        &self.context.surface
    }

    /// Whether reading this file could still produce progress. `false` only when it
    /// is the very same file (same identity string the parsers build) and the bytes
    /// past the cursor hold no complete line: nothing, or a writer's unterminated
    /// tail the reader would rewind over anyway. Any doubt (unreadable file, new
    /// identity, truncation, bytes that fail to read) answers `true`, so a caller
    /// that skips on `false` can never skip unread records.
    pub fn has_unread_complete_line(&self, path: &Path) -> bool {
        use std::io::{Read, Seek, SeekFrom};
        let Ok(metadata) = std::fs::metadata(path) else {
            return true;
        };
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            format!("{}:{}", metadata.dev(), metadata.ino())
        };
        #[cfg(not(unix))]
        let identity = format!("{:?}", metadata.created().ok());
        if self.file_identity.is_empty()
            || self.file_identity != identity
            || self.offset > metadata.len()
        {
            return true;
        }
        let Ok(mut file) = std::fs::File::open(path) else {
            return true;
        };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return true;
        }
        // A complete record is at most a few MiB; past this bound, let the parser decide.
        let mut remaining = 8 * 1024 * 1024u64;
        let mut buffer = [0u8; 64 * 1024];
        while remaining > 0 {
            match file.read(&mut buffer) {
                Ok(0) => return false,
                Ok(read) => {
                    if buffer[..read].contains(&b'\n') {
                        return true;
                    }
                    remaining = remaining.saturating_sub(read as u64);
                }
                Err(_) => return true,
            }
        }
        true
    }
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActivityContext {
    #[serde(default)]
    awaiting_fork: bool,
    session: String,
    root: PathBuf,
    surface: String,
    turn: String,
    native_stream: bool,
    #[serde(default)]
    monitoring_only: bool,
    calls: BTreeMap<String, PendingTool>,
    #[serde(default)]
    seen_messages: Vec<String>,
    /// When each recent turn ended, oldest first. Absent in older cursors.
    #[serde(default)]
    ended_turns: Vec<(String, DateTime<Utc>)>,
}
impl ActivityContext {
    /// Track completed message/item IDs across streaming chunks and bounded
    /// batches (FIFO cap 512) so repeated `end_turn` / `AgentMessage` lines
    /// never conflict with an already-committed `MessageComplete` marker.
    fn remember_message(&mut self, id: &str) -> bool {
        if self.seen_messages.iter().any(|seen| seen == id) {
            return false;
        }
        if self.seen_messages.len() >= 512 {
            self.seen_messages.remove(0);
        }
        self.seen_messages.push(id.to_owned());
        true
    }

    /// Remember when a turn ended (FIFO cap 512), across bounded batches.
    fn remember_turn_end(&mut self, turn: &str, at: DateTime<Utc>) {
        if turn.is_empty() {
            return;
        }
        self.ended_turns.retain(|(id, _)| id != turn);
        if self.ended_turns.len() >= 512 {
            self.ended_turns.remove(0);
        }
        self.ended_turns.push((turn.to_owned(), at));
    }

    /// A process Codex leaves running (a dev server, say) completes whenever it
    /// dies, which can be hours after its turn. Only the part inside the turn is
    /// AI work, so return the end to use when `end` falls after the turn's own
    /// end. `None` means the provider's completion time stands.
    fn clip_to_turn(
        &self,
        turn: Option<&str>,
        start: Option<DateTime<Utc>>,
        end: DateTime<Utc>,
    ) -> Option<DateTime<Utc>> {
        let turn = turn.filter(|turn| !turn.is_empty())?;
        let (_, turn_end) = self.ended_turns.iter().find(|(id, _)| id == turn)?;
        let clipped = start.map_or(*turn_end, |start| start.max(*turn_end));
        (clipped < end).then_some(clipped)
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingTool {
    started: DateTime<Utc>,
    completed: Option<DateTime<Utc>>,
    tool: String,
    // Legacy cursors do not prove the wrapper kind.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    wait_agent_function: bool,
    native_seen: bool,
    fallback_emitted: bool,
}
pub struct ActivityBatch {
    pub events: Vec<BrokerActivityEventV2>,
    pub cursor: ActivityCursor,
    pub records: usize,
    pub contracts: BTreeMap<(String, u32), ActivityContract>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ActivityContract {
    pub adapter_id: String,
    pub execution_surface: String,
    pub provider_schema_version: String,
}
impl BrokerActivityEventV3 {
    pub fn contract(&self) -> ActivityContract {
        ActivityContract {
            adapter_id: self.adapter_id.clone(),
            execution_surface: self.execution_surface.clone(),
            provider_schema_version: self.provider_schema_version.clone(),
        }
    }
}
pub fn opaque(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn instant(value: &Value) -> Option<DateTime<Utc>> {
    value
        .as_str()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|v| v.with_timezone(&Utc))
}
fn millis(value: &Value) -> Option<DateTime<Utc>> {
    value.as_i64().and_then(DateTime::from_timestamp_millis)
}
fn make(
    c: &ActivityContext,
    kind: ActivityKind,
    op: &str,
    at: DateTime<Utc>,
    started: Option<DateTime<Utc>>,
    native: bool,
    tool: Option<String>,
    status_revision: (Option<String>, u32),
) -> Option<BrokerActivityEventV2> {
    let (status, revision) = status_revision;
    if c.session.is_empty() || !c.root.is_absolute() {
        return None;
    }
    let operation_id = opaque(&format!("{}\0{}", c.session, op));
    // Native corrections of a fallback deliberately keep the fallback ID.
    let event_id = opaque(&format!(
        "codex-activity-v2\0{}\0{:?}\0{}",
        c.session, kind, op
    ));
    Some(BrokerActivityEventV2 {
        schema_version: 2,
        event_id,
        revision: (if native { revision + 1 } else { revision })
            + u32::from(tool.as_deref().is_some_and(waits_for_user)),
        session_id: c.session.clone(),
        project_root: c.root.clone(),
        kind,
        operation_id,
        occurred_at: at,
        started_at: if tool.as_deref().is_some_and(waits_for_user) {
            None
        } else {
            started
        },
        provenance: if native { "native" } else { "wrapper" }.into(),
        tool,
        status,
        producer_surface: c.surface.clone(),
        monitoring_only: c.monitoring_only,
    })
}
/// Above every other native tool-end revision (1 measured, 2 wrapper correction).
const CLIPPED_TO_TURN_REVISION: u32 = 3;
fn waits_for_user(tool: &str) -> bool {
    let name = tool.rsplit('.').next().unwrap_or(tool).to_ascii_lowercase();
    matches!(
        name.as_str(),
        "request_user_input"
            | "request_user_input_async"
            | "askuserquestion"
            | "ask_user"
            | "ask_user_question"
    )
}
fn emit(events: &mut Vec<BrokerActivityEventV2>, event: Option<BrokerActivityEventV2>) {
    if let Some(e) = event {
        events.push(e);
    }
}
/// Parse only complete records, bounding work per tick. Cursor and events are
/// committed together by ActivityStore; failure leaves the previous offset intact.
pub fn parse_activity(
    path: &Path,
    previous: &ActivityCursor,
    now: DateTime<Utc>,
) -> Result<ActivityBatch, String> {
    parse_activity_bounded(path, previous, now, 2000)
}
#[derive(Deserialize)]
struct CodexCompaction {
    #[serde(rename = "type")]
    _kind: CodexCompactionKind,
    #[serde(rename = "payload")]
    _payload: serde::de::IgnoredAny,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum CodexCompactionKind {
    Compacted,
}

// Stream past image bytes, arguments and tool output. Keep the same IDs and
// timestamps as the small-record path so a large result still closes its call.
#[derive(Deserialize, Serialize)]
struct LargeResponse {
    #[serde(rename = "type")]
    kind: ResponseKind,
    timestamp: DateTime<Utc>,
    payload: ResponseMetadata,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum ResponseKind {
    ResponseItem,
}

#[derive(Deserialize, Serialize)]
struct ResponseMetadata {
    #[serde(rename = "type")]
    kind: LargeItemKind,
    role: Option<String>,
    id: Option<String>,
    call_id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum LargeItemKind {
    Message,
    FunctionCall,
    CustomToolCall,
    FunctionCallOutput,
    CustomToolCallOutput,
}

fn parse_activity_bounded(
    path: &Path,
    previous: &ActivityCursor,
    now: DateTime<Utc>,
    record_limit: usize,
) -> Result<ActivityBatch, String> {
    let record_limit = record_limit.clamp(1, 2000);
    let metadata = std::fs::metadata(path).map_err(|_| "transcript_unavailable")?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", metadata.dev(), metadata.ino())
    };
    #[cfg(not(unix))]
    let identity = format!("{:?}", metadata.created().ok());
    let mut cursor = if previous.file_identity == identity && previous.offset <= metadata.len() {
        previous.clone()
    } else {
        ActivityCursor {
            capture_since: previous.capture_since,
            capture_until: previous.capture_until,
            ..ActivityCursor::default()
        }
    };
    cursor.file_identity = identity;
    let mut reader =
        JsonlCursorReader::open(path, cursor.offset).map_err(|_| "transcript_unavailable")?;
    let mut events = Vec::new();
    let mut records = 0;
    while records < record_limit {
        let Some(line) = reader
            .next_line(4 * 1024 * 1024)
            .map_err(|_| "transcript_read_failed")?
        else {
            break;
        };
        let r: Value = if line.too_large {
            if let Some(metadata) = reader
                .decode_oversized::<LargeResponse>(&line)
                .map_err(|_| "transcript_read_failed")?
            {
                serde_json::to_value(metadata).map_err(|_| "transcript_invalid_json")?
            } else if reader
                .decode_oversized::<CodexCompaction>(&line)
                .map_err(|_| "transcript_read_failed")?
                .is_some()
            {
                cursor.offset = line.offset_after;
                records += 1;
                continue;
            } else {
                return Err("transcript_record_too_large".into());
            }
        } else {
            serde_json::from_str(&line.text).map_err(|_| "transcript_invalid_json")?
        };
        cursor.offset = line.offset_after;
        records += 1;
        let p = &r["payload"];
        let c = &mut cursor.context;
        let Some(at) = instant(&r["timestamp"]) else {
            continue;
        };
        // A fork starts with its own metadata followed by a replay of the
        // parent transcript. Its session_id can still name the parent. Only
        // the matching thread settings mark the start of child activity.
        if c.awaiting_fork {
            if r["type"] == "event_msg"
                && p["type"] == "thread_settings_applied"
                && p["thread_id"].as_str() == Some(c.session.as_str())
            {
                c.awaiting_fork = false;
            }
            continue;
        }
        let inspect = cursor.capture_since.is_none_or(|since| at >= since)
            && cursor.capture_until.is_none_or(|until| at < until);
        match r["type"].as_str().unwrap_or("") {
            "session_meta" => {
                let fork = p["forked_from_id"].as_str().filter(|id| !id.is_empty());
                if let Some(child) = p["id"].as_str().filter(|id| {
                    !id.is_empty()
                        && fork.is_some()
                        && Some(*id) != fork
                        && p["session_id"].as_str() == fork
                }) {
                    c.session = child.to_owned();
                    c.awaiting_fork = true;
                } else {
                    c.session = p["session_id"]
                        .as_str()
                        .or(p["id"].as_str())
                        .unwrap_or("")
                        .into();
                }
                if let Some(root) = p["cwd"].as_str() {
                    c.root = PathBuf::from(root);
                }
                c.monitoring_only = p["source"]
                    .as_str()
                    .is_some_and(|v| matches!(v, "automation" | "heartbeat"))
                    || p["thread_source"]
                        .as_str()
                        .is_some_and(|v| matches!(v, "automation" | "heartbeat"));
                c.surface = super::codex::normalize_codex_surface(p["originator"].as_str())
                    .unwrap_or_else(|| "codex-unknown".into());
            }
            "turn_context" => {
                c.turn = p["turn_id"].as_str().unwrap_or("").into();
                if let Some(root) = p["cwd"].as_str() {
                    c.root = PathBuf::from(root);
                }
            }
            "event_msg" => match p["type"].as_str().unwrap_or("") {
                "task_started" | "task_complete" => {
                    let start = p["type"] == "task_started";
                    let op = p["turn_id"].as_str().unwrap_or(&c.turn).to_owned();
                    if !start {
                        c.remember_turn_end(&op, at);
                    }
                    emit(
                        &mut events,
                        make(
                            c,
                            if start {
                                ActivityKind::TaskStart
                            } else {
                                ActivityKind::TaskEnd
                            },
                            &op,
                            at,
                            None,
                            true,
                            None,
                            (None, 1),
                        ),
                    );
                }
                // Bounds background tools only; an aborted turn adds no marker.
                "turn_aborted" => {
                    let turn = p["turn_id"].as_str().unwrap_or(&c.turn).to_owned();
                    c.remember_turn_end(&turn, at);
                }
                "item_completed" => {
                    let item = &p["item"];
                    let typ = item["type"].as_str().unwrap_or("");
                    // Codex also reports a completed wait_agent wrapper as a
                    // collaboration item. Its function_call_output owns the end.
                    // Do not create a second interval or mark the wrapper native.
                    if typ == "CollabAgentToolCall"
                        && item["tool"] == "wait"
                        && item["status"] == "completed"
                        && item["id"]
                            .as_str()
                            .filter(|id| !id.is_empty())
                            .and_then(|id| c.calls.get(id))
                            .is_some_and(|call| {
                                call.wait_agent_function && call.completed.is_none()
                            })
                    {
                        continue;
                    }
                    c.native_stream = true;
                    // Unknown native variants must not silently look like a complete scan.
                    // Returning an opaque code leaves this batch's durable cursor unchanged.
                    if inspect
                        && !matches!(
                            typ,
                            "CommandExecution"
                                | "McpToolCall"
                                | "Extension"
                                | "ImageView"
                                | "AgentMessage"
                                | "FileChange"
                                | "UserMessage"
                                | "Reasoning"
                                | "ContextCompaction"
                                | "Plan"
                                | "SubAgentActivity"
                        )
                    {
                        return Err("unsupported_native_item".into());
                    }
                    if inspect
                        && matches!(
                            typ,
                            "CommandExecution"
                                | "McpToolCall"
                                | "Extension"
                                | "ImageView"
                                | "AgentMessage"
                        )
                        && item["id"].as_str().is_none_or(str::is_empty)
                    {
                        return Err("activity_operation_id_missing".into());
                    }
                    let end = millis(&p["completed_at_ms"]).unwrap_or(at);
                    let start = millis(&p["started_at_ms"]);
                    if matches!(
                        typ,
                        "CommandExecution"
                            | "McpToolCall"
                            | "FileChange"
                            | "Extension"
                            | "ImageView"
                    ) {
                        // Matching operation IDs permit a native correction. Generic
                        // outer wrappers remain markers once a native stream is
                        // known; timestamp overlap alone is not identity proof.
                        let mut corrections = Vec::new();
                        for (id, call) in &mut c.calls {
                            if (item["id"].as_str() == Some(id.as_str())
                                || (call.fallback_emitted
                                    && matches!(
                                        call.tool.as_str(),
                                        "exec"
                                            | "functions.exec"
                                            | "code_mode_exec"
                                            | "unified_exec"
                                            | "apply_patch"
                                    )))
                                && call.started <= end
                                && call.completed.is_none_or(|v| start.unwrap_or(end) <= v)
                                && start.unwrap_or(end) >= call.started
                            {
                                call.native_seen = true;
                                if call.fallback_emitted {
                                    call.fallback_emitted = false;
                                    corrections.push((
                                        id.clone(),
                                        call.completed.unwrap_or(end),
                                        call.tool.clone(),
                                    ));
                                }
                            }
                        }
                        for (id, end, tool) in corrections {
                            emit(
                                &mut events,
                                make(
                                    c,
                                    ActivityKind::ToolEnd,
                                    &id,
                                    end,
                                    None,
                                    true,
                                    Some(tool),
                                    (Some("native_children".into()), 2),
                                ),
                            );
                        }
                    }
                    let op = item["id"].as_str();
                    if let Some(op) = op {
                        if matches!(
                            typ,
                            "CommandExecution" | "McpToolCall" | "Extension" | "ImageView"
                        ) {
                            let tool = Some(
                                match typ {
                                    "CommandExecution" => "exec_command",
                                    "McpToolCall" => item["tool"]
                                        .as_str()
                                        .filter(|v| {
                                            v.len() <= 128
                                                && v.chars().all(|ch| {
                                                    ch.is_ascii_alphanumeric() || "_.-".contains(ch)
                                                })
                                        })
                                        .unwrap_or("mcp"),
                                    "ImageView" => "view_image",
                                    _ => "extension",
                                }
                                .into(),
                            );
                            if let Some(start) = start.filter(|s| *s <= end) {
                                emit(
                                    &mut events,
                                    make(
                                        c,
                                        ActivityKind::ToolStart,
                                        op,
                                        start,
                                        None,
                                        true,
                                        tool.clone(),
                                        (None, 1),
                                    ),
                                );
                            }
                            let status = item["status"]
                                .as_str()
                                .filter(|v| matches!(*v, "completed" | "failed" | "interrupted"))
                                .map(str::to_owned);
                            let start = start.filter(|s| *s <= end);
                            // The event ID excludes time, so a clipped end needs its own
                            // higher revision: replaying a transcript captured before this
                            // rule then corrects the old end instead of conflicting with it.
                            let (end, revision) =
                                match c.clip_to_turn(p["turn_id"].as_str(), start, end) {
                                    Some(clipped) => (clipped, CLIPPED_TO_TURN_REVISION),
                                    None => (end, 1),
                                };
                            emit(
                                &mut events,
                                make(
                                    c,
                                    ActivityKind::ToolEnd,
                                    op,
                                    end,
                                    start,
                                    true,
                                    tool,
                                    (status, revision),
                                ),
                            );
                        } else if typ == "AgentMessage" && c.remember_message(op) {
                            emit(
                                &mut events,
                                make(
                                    c,
                                    ActivityKind::MessageComplete,
                                    op,
                                    end,
                                    None,
                                    true,
                                    None,
                                    (None, 1),
                                ),
                            );
                        }
                    }
                }
                _ => {}
            },
            "response_item" => match p["type"].as_str().unwrap_or("") {
                "function_call" | "custom_tool_call" => {
                    if inspect
                        && (p["call_id"].as_str().is_none_or(str::is_empty)
                            || p["name"].as_str().is_none_or(str::is_empty))
                    {
                        return Err("activity_tool_metadata_missing".into());
                    }
                    if let (Some(id), Some(tool)) = (p["call_id"].as_str(), p["name"].as_str()) {
                        // Whitelist tool identifiers, never serialize arguments/input.
                        let tool = if tool.len() <= 128
                            && tool
                                .chars()
                                .all(|ch| ch.is_ascii_alphanumeric() || "_.-".contains(ch))
                        {
                            tool.to_owned()
                        } else {
                            "tool".into()
                        };
                        c.calls.insert(
                            id.into(),
                            PendingTool {
                                started: at,
                                completed: None,
                                wait_agent_function: p["type"] == "function_call"
                                    && tool == "wait_agent",
                                tool: tool.clone(),
                                native_seen: false,
                                fallback_emitted: false,
                            },
                        );
                        emit(
                            &mut events,
                            make(
                                c,
                                ActivityKind::ToolStart,
                                id,
                                at,
                                None,
                                false,
                                Some(tool),
                                (None, 1),
                            ),
                        );
                    }
                }
                "function_call_output" | "custom_tool_call_output" => {
                    // Codex also injects ambient context (e.g. in-app browser state)
                    // as an output that has its own `id` and no `call_id`. It answers
                    // no call, so it completes nothing; only an output with neither
                    // identifier is malformed.
                    let call_id = p["call_id"].as_str().filter(|id| !id.is_empty());
                    if inspect && call_id.is_none() && p["id"].as_str().is_none_or(str::is_empty) {
                        return Err("activity_operation_id_missing".into());
                    }
                    // A matching item ID can close a pending call exactly once.
                    if let Some(id) =
                        call_id.or_else(|| p["id"].as_str().filter(|id| !id.is_empty()))
                    {
                        if let Some(call) = c.calls.get_mut(id) {
                            if call.completed.is_none() && at >= call.started {
                                call.completed = Some(at);
                            }
                        }
                    }
                }
                "message" if !c.native_stream && p["role"] == "assistant" => {
                    let op = p["id"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("message:{}", at.timestamp_micros()));
                    if c.remember_message(&op) {
                        emit(
                            &mut events,
                            make(
                                c,
                                ActivityKind::MessageComplete,
                                &op,
                                at,
                                None,
                                false,
                                None,
                                (None, 1),
                            ),
                        );
                    }
                }
                // Codex emits tool-declaration envelopes (`additional_tools`) as
                // response_item metadata; they declare available tools rather than
                // executing a tool call.
                "additional_tools" => {}
                typ if inspect
                    && (typ.contains("tool")
                        || typ.ends_with("_call")
                        || typ.ends_with("_call_output")) =>
                {
                    return Err("unsupported_tool_record".into());
                }
                _ => {}
            },
            _ => {}
        }
    }
    // Allow native records to arrive in the next append before using a wrapper.
    let c = &mut cursor.context;
    let mut fallback = Vec::new();
    for (id, call) in &mut c.calls {
        if let Some(end) = call.completed {
            if records < record_limit
                && !call.fallback_emitted
                && now - end >= chrono::Duration::seconds(30)
                && end >= call.started
            {
                call.fallback_emitted = true;
                fallback.push((
                    id.clone(),
                    if call.native_seen
                        || (c.native_stream
                            && matches!(
                                call.tool.as_str(),
                                "exec"
                                    | "functions.exec"
                                    | "code_mode_exec"
                                    | "unified_exec"
                                    | "apply_patch"
                            ))
                    {
                        None
                    } else {
                        Some(call.started)
                    },
                    end,
                    call.tool.clone(),
                ));
            }
        }
    }
    for (id, start, end, tool) in fallback {
        emit(
            &mut events,
            make(
                c,
                ActivityKind::ToolEnd,
                &id,
                end,
                start,
                false,
                Some(tool),
                (None, 1),
            ),
        );
    }
    if records < record_limit {
        c.calls
            .retain(|_, v| v.completed.is_none() || now - v.started < chrono::Duration::hours(6));
    }
    if c.calls.len() > 2000 {
        return Err("too_many_pending_tools".into());
    }
    for e in &events {
        e.validate()?;
    }
    Ok(ActivityBatch {
        events,
        cursor,
        records,
        contracts: BTreeMap::new(),
    })
}

/// Common incremental reader. Only metadata survives normalization. An unknown
/// schema leaves the cursor immediately before that record while accepted earlier
/// records can commit; other sources continue independently.
pub fn parse_shared_activity(
    adapter: &str,
    surface: &str,
    metadata_contract: bool,
    path: &Path,
    previous: &ActivityCursor,
    now: DateTime<Utc>,
) -> Result<(ActivityBatch, Option<String>), String> {
    parse_shared_activity_bounded(
        adapter,
        surface,
        metadata_contract,
        path,
        previous,
        now,
        2000,
    )
}
/// Live collectors share one input-record budget across all adapters/sources.
/// The legacy reader keeps its original 2000-record contract for explicit replay.
pub fn parse_shared_activity_bounded(
    adapter: &str,
    surface: &str,
    metadata_contract: bool,
    path: &Path,
    previous: &ActivityCursor,
    now: DateTime<Utc>,
    record_limit: usize,
) -> Result<(ActivityBatch, Option<String>), String> {
    let record_limit = record_limit.clamp(1, 2000);
    if adapter == "codex" && !metadata_contract {
        return parse_activity_bounded(path, previous, now, record_limit)
            .map(|batch| (batch, None));
    }
    if super::AdapterRegistry::builtin().get(adapter).is_none() {
        return Err("unknown_activity_adapter".into());
    }
    let metadata = std::fs::metadata(path).map_err(|_| "transcript_unavailable")?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", metadata.dev(), metadata.ino())
    };
    #[cfg(not(unix))]
    let identity = format!("{:?}", metadata.created().ok());
    let mut cursor = if previous.file_identity == identity && previous.offset <= metadata.len() {
        previous.clone()
    } else {
        ActivityCursor {
            capture_since: previous.capture_since,
            capture_until: previous.capture_until,
            ..Default::default()
        }
    };
    cursor.file_identity = identity;
    let mut reader =
        JsonlCursorReader::open(path, cursor.offset).map_err(|_| "transcript_unavailable")?;
    let mut events = Vec::new();
    let mut records = 0;
    let mut blocked = None;
    let mut contracts = BTreeMap::new();
    while records < record_limit {
        let Some(line) = reader
            .next_line(2 * 1024 * 1024)
            .map_err(|_| "transcript_read_failure")?
        else {
            break;
        };
        let parsed = if line.too_large {
            // Request blobs can exceed the limit but never carry activity. Only a
            // complete record with a known metadata type is stepped over.
            let skip = adapter == "claude-code"
                && !metadata_contract
                && reader
                    .decode_oversized::<LargeClaudeRecord>(&line)
                    .map_err(|_| "transcript_read_failure")?
                    .is_some_and(|record| CLAUDE_METADATA_TYPES.contains(&record.kind.as_str()));
            if skip {
                Ok(Vec::new())
            } else {
                Err("activity_record_too_large".to_string())
            }
        } else {
            serde_json::from_str::<Value>(&line.text)
                .map_err(|_| "activity_invalid_json".to_string())
                .and_then(|record| {
                    if metadata_contract {
                        let envelope: BrokerActivityEventV3 = serde_json::from_value(record)
                            .map_err(|_| "activity_unknown_schema".to_string())?;
                        if envelope.adapter_id != adapter || envelope.execution_surface != surface {
                            return Err("activity_source_scope_mismatch".into());
                        }
                        let event = envelope.normalized()?;
                        contracts.insert(
                            (event.event_id.clone(), event.revision),
                            envelope.contract(),
                        );
                        Ok(vec![event])
                    } else if adapter == "claude-code" {
                        claude_activity_record(&record, &mut cursor.context, surface)
                    } else {
                        Err("activity_native_schema_pending".into())
                    }
                })
        };
        match parsed {
            Ok(mut accepted) => {
                if adapter == "claude-code" && !metadata_contract {
                    for event in &accepted {
                        contracts.insert(
                            (event.event_id.clone(), event.revision),
                            ActivityContract {
                                adapter_id: adapter.into(),
                                execution_surface: surface.into(),
                                provider_schema_version: "claude-transcript-v1".into(),
                            },
                        );
                    }
                }
                events.append(&mut accepted);
                cursor.offset = line.offset_after;
                records += 1;
            }
            Err(error) => {
                cursor.offset = line.offset_before;
                blocked = Some(error);
                break;
            }
        }
    }
    events.retain(|event| {
        cursor
            .capture_since
            .is_none_or(|start| event.occurred_at >= start)
            && cursor
                .capture_until
                .is_none_or(|end| event.occurred_at < end)
    });
    Ok((
        ActivityBatch {
            events,
            cursor,
            records,
            contracts,
        },
        blocked,
    ))
}
const CLAUDE_METADATA_TYPES: &[&str] = &[
    "system",
    "summary",
    "progress",
    "file-history-snapshot",
    "file-history-delta",
    "queue-operation",
    "last-prompt",
    "custom-title",
    "ai-title",
    "agent-name",
    "attachment",
    "atis-latch",
    "api-request",
    "api-request-blob",
    "api-request-shape",
    "api-request-route",
    "data-flow-records",
    "data-flow-incomplete",
    "relocated",
    "mode",
    "permission-mode",
    "pr-link",
    "frame-link",
    "bridge-session",
    "tools-used",
    "cost-state",
    "artifact-autoreact-ledger",
    "artifact-comment-monitor",
    "derived-from",
    "session-owner",
    "denial-counts",
    // Announces a tool call; the assistant record's `tool_use` block is the marker.
    "call-started",
];

/// The top-level type of a record too large to hold in memory.
#[derive(Deserialize)]
struct LargeClaudeRecord {
    #[serde(rename = "type")]
    kind: String,
}

fn is_claude_non_activity_metadata(kind: &str, record: &Value) -> bool {
    if CLAUDE_METADATA_TYPES.contains(&kind) {
        return true;
    }
    // Skip future Claude Code session-metadata envelopes that carry a
    // `sessionId` and no message/tool payload, while staying fail-loud on
    // unrecognized records without a session or with activity/tool structure.
    let Some(obj) = record.as_object() else {
        return false;
    };
    if kind.is_empty()
        || kind.len() > 128
        || !kind
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
    {
        return false;
    }
    let has_session_id = obj
        .get("sessionId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    if !has_session_id {
        return false;
    }
    if [
        "message",
        "tool_use",
        "tool_result",
        "toolUseResult",
        "content",
    ]
    .iter()
    .any(|field| obj.contains_key(*field))
    {
        return false;
    }
    let lower = kind.to_ascii_lowercase();
    ![
        "tool",
        "message",
        "assistant",
        "user",
        "turn",
        "call",
        "exec",
        "activity",
        "prompt",
    ]
    .iter()
    .any(|token| lower.contains(token))
}

fn claude_activity_record(
    record: &Value,
    context: &mut ActivityContext,
    surface: &str,
) -> Result<Vec<BrokerActivityEventV2>, String> {
    let kind = record["type"].as_str().ok_or("activity_unknown_schema")?;
    if !["assistant", "user"].contains(&kind) {
        if is_claude_non_activity_metadata(kind, record) {
            return Ok(vec![]);
        }
        return Err("activity_unknown_schema".into());
    }
    // Session and cwd are historical metadata on the record, never inferred from
    // today's branch or a document reopened after a crash.
    if let Some(session) = record["sessionId"].as_str() {
        context.session = session.to_string();
    }
    if let Some(root) = record["cwd"].as_str() {
        context.root = PathBuf::from(root);
    }
    context.surface = surface.into();
    let blocks = record["message"]["content"].as_array();
    let relevant = blocks.is_some_and(|blocks| {
        blocks
            .iter()
            .any(|b| matches!(b["type"].as_str(), Some("tool_use" | "tool_result")))
    }) || record["message"]["stop_reason"] == "end_turn";
    if !relevant {
        return Ok(vec![]);
    }
    let at = instant(&record["timestamp"]).ok_or("activity_timestamp_missing")?;
    if context.session.is_empty() || !context.root.is_absolute() {
        return Err("activity_session_context_missing".into());
    }
    let mut events = Vec::new();
    if let Some(blocks) = blocks {
        for block in blocks {
            let (event_kind, operation) = match block["type"].as_str() {
                Some("tool_use") => (ActivityKind::ToolStart, block["id"].as_str()),
                Some("tool_result") => (ActivityKind::ToolEnd, block["tool_use_id"].as_str()),
                _ => continue,
            };
            let operation = operation.ok_or("activity_operation_identity_missing")?;
            let outcome = if block["is_error"] == true {
                Some("failed".into())
            } else {
                None
            };
            // Transcript timestamps prove markers, not execution-only intervals:
            // permission waits and scheduling may lie between these records.
            let mut event = make(
                context,
                event_kind,
                operation,
                at,
                None,
                true,
                None,
                (outcome, 0),
            )
            .ok_or("activity_invalid_metadata")?;
            event.revision = 0;
            events.push(
                BrokerActivityEventV3 {
                    schema_version: 3,
                    adapter_id: "claude-code".into(),
                    execution_surface: surface.into(),
                    provider_schema_version: "claude-transcript-v1".into(),
                    activity: event,
                }
                .normalized()?,
            );
        }
    }
    if record["message"]["stop_reason"] == "end_turn" {
        let operation = record["message"]["id"]
            .as_str()
            .ok_or("activity_message_identity_missing")?;
        if context.remember_message(operation) {
            let mut event = make(
                context,
                ActivityKind::MessageComplete,
                operation,
                at,
                None,
                true,
                None,
                (None, 0),
            )
            .ok_or("activity_invalid_metadata")?;
            event.revision = 0;
            events.push(
                BrokerActivityEventV3 {
                    schema_version: 3,
                    adapter_id: "claude-code".into(),
                    execution_surface: surface.into(),
                    provider_schema_version: "claude-transcript-v1".into(),
                    activity: event,
                }
                .normalized()?,
            );
        }
    }
    Ok(events)
}

#[cfg(test)]
mod shared_tests {
    use super::*;
    #[test]
    fn unread_check_skips_only_when_no_complete_line_is_waiting() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("unread-{}.jsonl", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"{\"a\":1}\n").unwrap();
        let mut cursor = parse_shared_activity_bounded(
            "claude-code",
            "cli",
            false,
            &path,
            &ActivityCursor::default(),
            Utc::now(),
            100,
        )
        .unwrap()
        .0
        .cursor;
        // No cursor yet: unknown file identity, so the parser must look.
        assert!(ActivityCursor::default().has_unread_complete_line(&path));
        // The fixture line is not a valid Claude record, so the parser stops at it;
        // set the "fully read" state explicitly.
        cursor.offset = std::fs::metadata(&path).unwrap().len();
        assert!(!cursor.has_unread_complete_line(&path));
        let append = |bytes: &[u8]| {
            std::fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap()
                .write_all(bytes)
                .unwrap()
        };
        // A writer that stopped mid-line leaves nothing the reader could consume.
        append(b"{\"b\":");
        assert!(!cursor.has_unread_complete_line(&path));
        // Once that line is finished it is unread work.
        append(b"2}\n");
        assert!(cursor.has_unread_complete_line(&path));
        // Truncation is not "nothing to read": the parser must reset its cursor.
        std::fs::write(&path, b"x\n").unwrap();
        assert!(cursor.has_unread_complete_line(&path));
        // Replacement by a new file (new inode) always needs a look.
        let replacement =
            std::env::temp_dir().join(format!("unread-{}.jsonl", uuid::Uuid::new_v4()));
        std::fs::write(&replacement, b"x\n").unwrap();
        cursor.offset = 2;
        assert!(cursor.has_unread_complete_line(&replacement));
        // A missing file is never skipped.
        std::fs::remove_file(&path).unwrap();
        assert!(cursor.has_unread_complete_line(&path));
        std::fs::remove_file(replacement).unwrap();
    }
    #[test]
    fn parser_health_is_durable_scoped_and_another_source_cannot_clear_failure() {
        let path = std::env::temp_dir().join(format!("parser-health-{}.db", uuid::Uuid::new_v4()));
        let store = ActivityStore::open(&path).unwrap();
        let batch = ActivityBatch {
            events: vec![],
            cursor: ActivityCursor::default(),
            records: 0,
            contracts: BTreeMap::new(),
        };
        store
            .commit_for_adapter("owner", "first", &batch, "codex", "unknown")
            .unwrap();
        store
            .parser_failed("owner", "first", "codex", "unknown")
            .unwrap();
        store
            .commit_for_adapter("owner", "second", &batch, "claude-code", "cli")
            .unwrap();
        drop(store);
        let store = ActivityStore::open(&path).unwrap();
        let stages = store.pipeline_health("owner", "fixture").unwrap();
        assert!(stages
            .iter()
            .any(|s| s.adapter_id == "codex" && s.assessment(Utc::now()) == "critical"));
        assert!(stages
            .iter()
            .any(|s| s.adapter_id == "claude-code" && s.status == "observed"));
        assert!(store
            .pipeline_health("other", "fixture")
            .unwrap()
            .is_empty());
        store.conn.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(store
            .commit_for_adapter("owner", "first", &batch, "codex", "unknown")
            .is_err());
        assert!(store
            .pipeline_health("owner", "fixture")
            .unwrap()
            .iter()
            .any(|s| s.adapter_id == "codex" && s.status == "capture_failure"));
        store.conn.execute_batch("PRAGMA query_only=OFF").unwrap();
        store
            .commit_for_adapter("owner", "first", &batch, "codex", "unknown")
            .unwrap();
        assert!(store
            .pipeline_health("owner", "fixture")
            .unwrap()
            .iter()
            .all(|s| s.status == "observed"));
        drop(store);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn healthy_historical_sources_do_not_make_parser_stage_stale() {
        let path = std::env::temp_dir().join(format!("parser-fresh-{}.db", uuid::Uuid::new_v4()));
        let store = ActivityStore::open(&path).unwrap();
        let batch = ActivityBatch {
            events: vec![],
            cursor: ActivityCursor::default(),
            records: 0,
            contracts: BTreeMap::new(),
        };
        store
            .commit_for_adapter("owner", "old-source", &batch, "claude-code", "cli")
            .unwrap();
        let old_ts = (Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
        store
            .conn
            .execute(
                "UPDATE activity_source_health SET last_observed_at=?1 WHERE scope='owner' AND source='old-source'",
                [&old_ts],
            )
            .unwrap();
        let stages = store.pipeline_health("owner", "fixture").unwrap();
        let claude = stages
            .iter()
            .find(|s| s.adapter_id == "claude-code" && s.stage == "parser")
            .unwrap();
        assert_eq!(claude.status, "observed");
        assert_eq!(claude.assessment(Utc::now()), "complete");

        // Failing source still reports critical with its failure timestamp.
        store
            .parser_failed("owner", "broken-source", "claude-code", "cli")
            .unwrap();
        store
            .conn
            .execute(
                "UPDATE activity_source_health SET last_observed_at=?1 WHERE scope='owner' AND source='broken-source'",
                [&old_ts],
            )
            .unwrap();
        let stages = store.pipeline_health("owner", "fixture").unwrap();
        let claude = stages
            .iter()
            .find(|s| s.adapter_id == "claude-code" && s.stage == "parser")
            .unwrap();
        assert_eq!(claude.status, "capture_failure");
        assert_eq!(claude.failure_count, 1);
        assert_eq!(claude.assessment(Utc::now()), "critical");
        assert_eq!(
            claude.last_observed_at.unwrap().to_rfc3339(),
            chrono::DateTime::parse_from_rfc3339(&old_ts)
                .unwrap()
                .with_timezone(&Utc)
                .to_rfc3339()
        );
        drop(store);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn claude_native_and_transcript_share_usage_identity_and_ordered_revisions() {
        let root = std::env::temp_dir();
        let at = Utc::now() - chrono::Duration::seconds(10);
        let record = serde_json::json!({"type":"assistant","sessionId":"native-session","cwd":root,"timestamp":at,"message":{"content":[{"type":"tool_use","id":"call","name":"Read","input":{"source":"SENSITIVE"}}]}});
        let transcript = claude_activity_record(&record, &mut ActivityContext::default(), "cli")
            .unwrap()
            .remove(0);
        let hook=super::super::native_activity::normalize_hook("claude-code","cli",&serde_json::json!({"hook_event_name":"PreToolUse","session_id":"native-session","cwd":root,"tool_use_id":"call"}),Utc::now(),"observation").unwrap().event.unwrap().normalized().unwrap();
        assert_eq!(transcript.event_id, hook.event_id);
        assert!(transcript.revision < hook.revision);
        assert_eq!(transcript.session_id, "native-session");
        assert_eq!(
            super::super::usage::scoped_session_id("device", "claude-code", &hook.session_id),
            super::super::usage::scoped_session_id("device", "claude-code", "native-session")
        );
        assert!(hook.started_at.is_none());
        assert!(transcript.started_at.is_none());
    }
    #[test]
    fn contract_and_cursor_commit_together_and_survive_verified_key_rotation() {
        let root = std::env::temp_dir().join(format!("capture-rebind-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let queue = crate::queue::Queue::open_at(&root.join("queue.db")).unwrap();
        let old = crate::queue::QueueScope {
            destination: "https://fixture.test".into(),
            owner: "old".into(),
        };
        let current = crate::queue::QueueScope {
            owner: "current".into(),
            ..old.clone()
        };
        let envelope=super::super::native_activity::normalize_hook("kilo-code","ide",&serde_json::json!({"hook_event_name":"tool.execute.before","sessionID":"session","callID":"call","directory":root,"timestamp":Utc::now()}),Utc::now(),"observation").unwrap().event.unwrap();
        let source = root.join("metadata.jsonl");
        std::fs::write(
            &source,
            format!("{}\n", serde_json::to_string(&envelope).unwrap()),
        )
        .unwrap();
        let (batch, error) = parse_shared_activity(
            "kilo-code",
            "ide",
            true,
            &source,
            &ActivityCursor::default(),
            Utc::now(),
        )
        .unwrap();
        assert_eq!(error, None);
        let event = &batch.events[0];
        let store = ActivityStore::open(&root.join("capture.db")).unwrap();
        let old_scope = crate::editor_health::scope_id(&old);
        let new_scope = crate::editor_health::scope_id(&current);
        store
            .commit_for_adapter(&old_scope, "source", &batch, "kilo-code", "ide")
            .unwrap();
        store.rebind_verified_scopes(&queue, &current).unwrap();
        assert_eq!(store.pending_count(&old_scope).unwrap(), 1);
        assert_eq!(store.pending_count(&new_scope).unwrap(), 0);
        queue.record_credential_owner(&old, "account").unwrap();
        queue.record_credential_owner(&current, "account").unwrap();
        store.rebind_verified_scopes(&queue, &current).unwrap();
        assert_eq!(store.pending_count(&old_scope).unwrap(), 0);
        assert_eq!(store.pending(&new_scope).unwrap()[0], *event);
        assert_eq!(
            store.cursor(&new_scope, "source").unwrap().offset,
            batch.cursor.offset
        );
        assert_eq!(
            store
                .contract_for(&new_scope, &event.event_id, event.revision)
                .unwrap(),
            Some(envelope.contract())
        );
        assert_eq!(
            store
                .wire_revision(&new_scope, &event.event_id, event.revision)
                .unwrap(),
            0
        );
        // A conflicting schema at the same evidence revision rolls back the
        // cursor and keeps the original accepted metadata.
        let mut conflicting = batch;
        conflicting.cursor.offset += 1;
        conflicting
            .contracts
            .values_mut()
            .next()
            .unwrap()
            .provider_schema_version = "incompatible-revision".into();
        assert!(store
            .commit_for_adapter(&new_scope, "source", &conflicting, "kilo-code", "ide")
            .is_err());
        assert_eq!(
            store.cursor(&new_scope, "source").unwrap().offset,
            conflicting.cursor.offset - 1
        );
        drop(store);
        drop(queue);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn claude_non_edit_activity_preserves_markers_without_inventing_intervals_or_contents() {
        let path =
            std::env::temp_dir().join(format!("claude-activity-{}.jsonl", uuid::Uuid::new_v4()));
        let at = Utc::now() - chrono::Duration::minutes(1);
        let records = [
            serde_json::json!({"type":"assistant","sessionId":"session","cwd":std::env::temp_dir(),"timestamp":at,"message":{"content":[{"type":"tool_use","id":"call","name":"Bash","input":{"command":"SENSITIVE_COMMAND"}}]}}),
            serde_json::json!({"type":"user","sessionId":"session","cwd":std::env::temp_dir(),"timestamp":at+chrono::Duration::seconds(10),"message":{"content":[{"type":"tool_result","tool_use_id":"call","is_error":true,"content":"SENSITIVE_RESPONSE"}]}}),
        ];
        std::fs::write(
            &path,
            records.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
        let (batch, error) = parse_shared_activity(
            "claude-code",
            "cli",
            false,
            &path,
            &ActivityCursor::default(),
            Utc::now(),
        )
        .unwrap();
        assert_eq!(error, None);
        assert_eq!(batch.events.len(), 2);
        assert!(batch.events.iter().all(|e| e.started_at.is_none()));
        assert_eq!(batch.events[0].operation_id, batch.events[1].operation_id);
        assert_eq!(batch.events[1].status.as_deref(), Some("failed"));
        let metadata = serde_json::to_string(&batch.cursor).unwrap()
            + &serde_json::to_string(&batch.events).unwrap();
        assert!(!metadata.contains("SENSITIVE"));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn unknown_schema_commits_good_prefix_but_never_advances_over_the_problem() {
        let path =
            std::env::temp_dir().join(format!("activity-schema-{}.jsonl", uuid::Uuid::new_v4()));
        let good = "{\"type\":\"system\"}\n";
        std::fs::write(&path, format!("{good}{{\"type\":\"new-schema\"}}\n")).unwrap();
        let (batch, error) = parse_shared_activity(
            "claude-code",
            "cli",
            false,
            &path,
            &ActivityCursor::default(),
            Utc::now(),
        )
        .unwrap();
        assert_eq!(batch.records, 1);
        assert_eq!(batch.cursor.offset, good.len() as u64);
        assert_eq!(error.as_deref(), Some("activity_unknown_schema"));
        let (again, error) = parse_shared_activity(
            "claude-code",
            "cli",
            false,
            &path,
            &batch.cursor,
            Utc::now(),
        )
        .unwrap();
        assert_eq!(again.cursor.offset, batch.cursor.offset);
        assert!(error.is_some());
        std::fs::remove_file(path).unwrap();
    }
}

/// Only this evidence conflict is source-local. Storage failures remain fatal.
pub fn is_activity_revision_conflict(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::InvalidParameterName(code) if code == "activity_revision_conflict")
}

pub struct ActivityStore {
    conn: Connection,
}
impl ActivityStore {
    pub fn open(path: &Path) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS activity_adapter(scope TEXT,event_id TEXT,adapter TEXT NOT NULL,surface TEXT NOT NULL,PRIMARY KEY(scope,event_id));
        CREATE TABLE IF NOT EXISTS activity_contract(scope TEXT,event_id TEXT,revision INTEGER,metadata TEXT NOT NULL,PRIMARY KEY(scope,event_id,revision));
        CREATE TABLE IF NOT EXISTS activity_cursor(scope TEXT, source TEXT, cursor TEXT NOT NULL, PRIMARY KEY(scope,source));
        CREATE TABLE IF NOT EXISTS activity_source_health(scope TEXT NOT NULL,source TEXT NOT NULL,adapter TEXT NOT NULL,surface TEXT NOT NULL,status TEXT NOT NULL,last_observed_at TEXT NOT NULL,PRIMARY KEY(scope,source));
        CREATE TABLE IF NOT EXISTS activity_inbox_v2(scope TEXT,event_id TEXT,revision INTEGER,wire_revision INTEGER NOT NULL,payload TEXT NOT NULL,handed_off INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(scope,event_id,revision));")?;
        Ok(Self { conn })
    }
    /// Proof comes from the existing queue's verified account/origin ledger.
    /// Preserve payloads, wire revisions and cursor context exactly; ambiguous
    /// overlapping histories stay parked rather than silently selecting one.
    pub fn rebind_verified_scopes(
        &self,
        queue: &crate::queue::Queue,
        current: &crate::queue::QueueScope,
    ) -> Result<(), crate::error::AppError> {
        let aliases = queue.verified_editor_journal_scopes(current)?;
        let current = crate::editor_health::scope_id(current);
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(crate::error::AppError::Queue)?;
        let merge = || -> Result<(), rusqlite::Error> {
            for alias in aliases {
                let old = crate::editor_health::scope_id(&alias);
                for (table, key, comparison) in [
                    (
                        "activity_inbox_v2",
                        "a.event_id=b.event_id AND a.revision=b.revision",
                        "a.payload!=b.payload OR a.wire_revision!=b.wire_revision",
                    ),
                    (
                        "activity_contract",
                        "a.event_id=b.event_id AND a.revision=b.revision",
                        "a.metadata!=b.metadata",
                    ),
                    (
                        "activity_adapter",
                        "a.event_id=b.event_id",
                        "a.adapter!=b.adapter OR a.surface!=b.surface",
                    ),
                    ("activity_cursor", "a.source=b.source", "a.cursor!=b.cursor"),
                    (
                        "activity_source_health",
                        "a.source=b.source",
                        "a.adapter!=b.adapter OR a.surface!=b.surface",
                    ),
                ] {
                    let conflicts:u64=tx.query_row(&format!("SELECT count(*) FROM {table} a JOIN {table} b ON {key} WHERE a.scope=?1 AND b.scope=?2 AND ({comparison})"),params![old,current],|row|row.get(0))?;
                    if conflicts > 0 {
                        return Err(rusqlite::Error::InvalidParameterName(
                            "capture_scope_rebind_conflict".into(),
                        ));
                    }
                }
                tx.execute("INSERT OR IGNORE INTO activity_inbox_v2 SELECT ?2,event_id,revision,wire_revision,payload,handed_off FROM activity_inbox_v2 WHERE scope=?1",params![old,current])?;
                // A proven already completed handoff wins over a pending copy.
                tx.execute("UPDATE activity_inbox_v2 AS current SET handed_off=1 WHERE scope=?2 AND EXISTS(SELECT 1 FROM activity_inbox_v2 old WHERE old.scope=?1 AND old.event_id=current.event_id AND old.revision=current.revision AND old.handed_off=1)",params![old,current])?;
                tx.execute("INSERT OR IGNORE INTO activity_contract SELECT ?2,event_id,revision,metadata FROM activity_contract WHERE scope=?1",params![old,current])?;
                tx.execute("INSERT OR IGNORE INTO activity_adapter SELECT ?2,event_id,adapter,surface FROM activity_adapter WHERE scope=?1",params![old,current])?;
                tx.execute("INSERT OR IGNORE INTO activity_cursor SELECT ?2,source,cursor FROM activity_cursor WHERE scope=?1",params![old,current])?;
                tx.execute("INSERT INTO activity_source_health SELECT ?2,source,adapter,surface,status,last_observed_at FROM activity_source_health WHERE scope=?1 ON CONFLICT(scope,source) DO UPDATE SET status=excluded.status,last_observed_at=excluded.last_observed_at WHERE excluded.last_observed_at>activity_source_health.last_observed_at",params![old,current])?;
                for table in [
                    "activity_source_health",
                    "activity_inbox_v2",
                    "activity_contract",
                    "activity_adapter",
                    "activity_cursor",
                ] {
                    tx.execute(&format!("DELETE FROM {table} WHERE scope=?1"), [&old])?;
                }
            }
            Ok(())
        };
        merge().map_err(crate::error::AppError::Queue)?;
        tx.commit().map_err(crate::error::AppError::Queue)
    }
    pub fn cursor(&self, scope: &str, source: &str) -> Result<ActivityCursor, rusqlite::Error> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT cursor FROM activity_cursor WHERE scope=?1 AND source=?2",
                params![scope, source],
                |r| r.get(0),
            )
            .optional()?;
        raw.map(|s| {
            serde_json::from_str(&s)
                .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
        })
        .transpose()
        .map(|v| v.unwrap_or_default())
    }
    pub fn commit(
        &self,
        scope: &str,
        source: &str,
        batch: &ActivityBatch,
    ) -> Result<(), rusqlite::Error> {
        self.commit_for_adapter(scope, source, batch, "codex", "cli")
    }
    pub fn commit_for_adapter(
        &self,
        scope: &str,
        source: &str,
        batch: &ActivityBatch,
        adapter: &str,
        surface: &str,
    ) -> Result<(), rusqlite::Error> {
        let tx = self.conn.unchecked_transaction()?;
        for e in &batch.events {
            let prior: Option<String> = tx
                .query_row(
                    "SELECT adapter FROM activity_adapter WHERE scope=?1 AND event_id=?2",
                    params![scope, e.event_id],
                    |r| r.get(0),
                )
                .optional()?;
            if prior.as_deref().is_some_and(|v| v != adapter) {
                return Err(rusqlite::Error::InvalidParameterName(
                    "activity_adapter_conflict".into(),
                ));
            }
            tx.execute(
                "INSERT OR IGNORE INTO activity_adapter VALUES(?1,?2,?3,?4)",
                params![scope, e.event_id, adapter, surface],
            )?;
            if let Some(contract) = batch.contracts.get(&(e.event_id.clone(), e.revision)) {
                if contract.adapter_id != adapter || contract.execution_surface != surface {
                    return Err(rusqlite::Error::InvalidParameterName(
                        "activity_contract_scope_conflict".into(),
                    ));
                }
                let metadata = serde_json::to_string(contract)
                    .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
                let previous:Option<String>=tx.query_row("SELECT metadata FROM activity_contract WHERE scope=?1 AND event_id=?2 AND revision=?3",params![scope,e.event_id,e.revision],|row|row.get(0)).optional()?;
                if previous.is_some_and(|previous| previous != metadata) {
                    return Err(rusqlite::Error::InvalidParameterName(
                        "activity_contract_revision_conflict".into(),
                    ));
                }
                tx.execute(
                    "INSERT OR IGNORE INTO activity_contract VALUES(?1,?2,?3,?4)",
                    params![scope, e.event_id, e.revision, metadata],
                )?;
            }
            let raw = serde_json::to_string(e)
                .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
            let existing: Option<String> = tx.query_row(
                "SELECT payload FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2 AND revision=?3",
                params![scope, e.event_id, e.revision],
                |r| r.get(0),
            ).optional()?;
            if existing.as_ref().is_some_and(|v| v != &raw) {
                return Err(rusqlite::Error::InvalidParameterName(
                    "activity_revision_conflict".into(),
                ));
            }
            // Evidence revisions order native over wrapper; transport revisions
            // are dense from zero and preserve every accepted correction. Keeping
            // each version prevents a crash during handoff from replacing a base.
            let latest: Option<u32> = tx.query_row(
                "SELECT max(revision) FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2",
                params![scope, e.event_id],
                |r| r.get(0),
            )?;
            if latest.is_none_or(|v| e.revision > v) {
                let wire: u32 = tx.query_row(
                    "SELECT count(*) FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2",
                    params![scope, e.event_id],
                    |r| r.get(0),
                )?;
                tx.execute("INSERT INTO activity_inbox_v2(scope,event_id,revision,wire_revision,payload) VALUES(?1,?2,?3,?4,?5)",params![scope,e.event_id,e.revision,wire,raw])?;
            }
        }
        let raw = serde_json::to_string(&batch.cursor)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        tx.execute("INSERT INTO activity_cursor VALUES(?1,?2,?3) ON CONFLICT(scope,source) DO UPDATE SET cursor=excluded.cursor",params![scope,source,raw])?;
        tx.execute("INSERT INTO activity_source_health VALUES(?1,?2,?3,?4,'observed',?5) ON CONFLICT(scope,source) DO UPDATE SET adapter=excluded.adapter,surface=excluded.surface,status=excluded.status,last_observed_at=excluded.last_observed_at",params![scope,source,adapter,surface,Utc::now().to_rfc3339()])?;
        tx.commit()
    }
    /// True when the last attempt on this source failed. Such a source must keep
    /// being retried even if its cursor already sits at the end of the file.
    pub fn source_failed(&self, scope: &str, source: &str) -> Result<bool, rusqlite::Error> {
        Ok(self
            .conn
            .query_row(
                "SELECT status FROM activity_source_health WHERE scope=?1 AND source=?2",
                params![scope, source],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .is_some_and(|status| status == "capture_failure"))
    }
    pub fn parser_failed(
        &self,
        scope: &str,
        source: &str,
        adapter: &str,
        surface: &str,
    ) -> Result<(), rusqlite::Error> {
        self.conn.execute("INSERT INTO activity_source_health VALUES(?1,?2,?3,?4,'capture_failure',?5) ON CONFLICT(scope,source) DO UPDATE SET adapter=excluded.adapter,surface=excluded.surface,status=excluded.status,last_observed_at=excluded.last_observed_at",params![scope,source,adapter,surface,Utc::now().to_rfc3339()])?;
        Ok(())
    }
    /// Metadata readback from committed cursors/inbox, never queue emptiness alone.
    pub fn pipeline_health(
        &self,
        scope: &str,
        version: &str,
    ) -> Result<Vec<crate::queue::PipelineStageHealth>, rusqlite::Error> {
        use crate::queue::PipelineStageHealth;
        let mut stages = Vec::new();
        let mut parser=self.conn.prepare("SELECT adapter,surface,count(*) FILTER(WHERE status='capture_failure'),min(last_observed_at) FILTER(WHERE status='capture_failure') FROM activity_source_health WHERE scope=?1 GROUP BY adapter,surface")?;
        for row in parser.query_map([scope], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, u32>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })? {
            let (adapter, surface, errors, failed_at) = row?;
            stages.push(PipelineStageHealth {
                adapter_id: adapter,
                execution_surface: surface,
                stage: "parser".into(),
                status: if errors > 0 {
                    "capture_failure"
                } else {
                    "observed"
                }
                .into(),
                pending: Some(0),
                failure_count: errors,
                last_observed_at: if errors > 0 {
                    failed_at
                        .as_deref()
                        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                        .map(|at| at.with_timezone(&Utc))
                } else {
                    Some(Utc::now())
                },
                oldest_pending_at: None,
                error_code: None,
                version: version.into(),
            });
        }
        let mut inbox=self.conn.prepare("SELECT a.adapter,a.surface,count(*) FILTER(WHERE i.handed_off=0),min(json_extract(i.payload,'$.occurred_at')) FILTER(WHERE i.handed_off=0) FROM activity_inbox_v2 i JOIN activity_adapter a USING(scope,event_id) WHERE i.scope=?1 GROUP BY a.adapter,a.surface")?;
        for row in inbox.query_map([scope], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, u32>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })? {
            let (adapter, surface, pending, oldest) = row?;
            for stage in ["inbox", "cli_handoff"] {
                stages.push(PipelineStageHealth {
                    adapter_id: adapter.clone(),
                    execution_surface: surface.clone(),
                    stage: stage.into(),
                    status: if stage == "cli_handoff" && pending > 0 {
                        "pending"
                    } else {
                        "observed"
                    }
                    .into(),
                    pending: Some(if stage == "inbox" { 0 } else { pending }),
                    failure_count: 0,
                    last_observed_at: Some(Utc::now()),
                    oldest_pending_at: if stage == "inbox" {
                        None
                    } else {
                        oldest
                            .as_deref()
                            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                            .map(|at| at.with_timezone(&Utc))
                    },
                    error_code: None,
                    version: version.into(),
                });
            }
        }
        Ok(stages)
    }
    pub fn adapter_for(&self, scope: &str, id: &str) -> Result<String, rusqlite::Error> {
        Ok(self
            .conn
            .query_row(
                "SELECT adapter FROM activity_adapter WHERE scope=?1 AND event_id=?2",
                params![scope, id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| "codex".into()))
    }
    pub fn contract_for(
        &self,
        scope: &str,
        id: &str,
        revision: u32,
    ) -> Result<Option<ActivityContract>, rusqlite::Error> {
        let raw:Option<String>=self.conn.query_row("SELECT metadata FROM activity_contract WHERE scope=?1 AND event_id=?2 AND revision=?3",params![scope,id,revision],|row|row.get(0)).optional()?;
        raw.map(|raw| {
            serde_json::from_str(&raw)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
        })
        .transpose()
    }
    pub fn pending(&self, scope: &str) -> Result<Vec<BrokerActivityEventV2>, rusqlite::Error> {
        let mut q=self.conn.prepare("SELECT payload FROM activity_inbox_v2 WHERE scope=?1 AND handed_off=0 ORDER BY event_id,wire_revision LIMIT 500")?;
        let result = q
            .query_map([scope], |r| r.get::<_, String>(0))?
            .map(|r| {
                r.and_then(|s| {
                    serde_json::from_str(&s)
                        .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
                })
            })
            .collect();
        result
    }
    pub fn evidence_revision(&self, scope: &str, id: &str) -> Result<Option<u32>, rusqlite::Error> {
        self.conn.query_row(
            "SELECT max(revision) FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2",
            params![scope, id],
            |r| r.get(0),
        )
    }
    pub fn evidence_at_revision(
        &self,
        scope: &str,
        id: &str,
        revision: u32,
    ) -> Result<Option<BrokerActivityEventV2>, rusqlite::Error> {
        let raw:Option<String>=self.conn.query_row("SELECT payload FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2 AND revision=?3",params![scope,id,revision],|row|row.get(0)).optional()?;
        raw.map(|raw| {
            serde_json::from_str(&raw)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
        })
        .transpose()
    }
    pub fn wire_revision(
        &self,
        scope: &str,
        id: &str,
        revision: u32,
    ) -> Result<u32, rusqlite::Error> {
        self.conn.query_row("SELECT wire_revision FROM activity_inbox_v2 WHERE scope=?1 AND event_id=?2 AND revision=?3",params![scope,id,revision],|r|r.get(0))
    }
    pub fn mark_handed_off(
        &self,
        scope: &str,
        id: &str,
        revision: u32,
    ) -> Result<(), rusqlite::Error> {
        self.conn.execute("UPDATE activity_inbox_v2 SET handed_off=1 WHERE scope=?1 AND event_id=?2 AND revision=?3",params![scope,id,revision])?;
        Ok(())
    }
    pub fn pending_count(&self, scope: &str) -> Result<u32, rusqlite::Error> {
        self.conn.query_row(
            "SELECT count(*) FROM activity_inbox_v2 WHERE scope=?1 AND handed_off=0",
            [scope],
            |r| r.get(0),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn file(rows: &[Value]) -> PathBuf {
        let path = std::env::temp_dir().join(format!("activity-{}.jsonl", uuid::Uuid::new_v4()));
        std::fs::write(
            &path,
            rows.iter().map(|r| format!("{r}\n")).collect::<String>(),
        )
        .unwrap();
        path
    }
    fn record(at: &str, kind: &str, payload: Value) -> Value {
        json!({"timestamp":at,"type":kind,"payload":payload})
    }
    fn meta() -> Value {
        record(
            "2026-10-06T17:00:00Z",
            "session_meta",
            json!({"id":"session-one","cwd":"/workspace/wakaclock","originator":"codex-desktop","base_instructions":"SECRET_PROMPT"}),
        )
    }
    fn native(at: &str, id: &str, start: i64, end: i64, typ: &str) -> Value {
        record(
            at,
            "event_msg",
            json!({"type":"item_completed","started_at_ms":start,"completed_at_ms":end,"item":{"type":typ,"id":id,"status":"failed","command":"SECRET_COMMAND","content":"SECRET_RESPONSE"}}),
        )
    }
    #[test]
    fn bounded_live_reader_resumes_exactly_after_one_hundred_input_records() {
        let at = Utc::now();
        let rows = vec![
            json!({"type":"session_meta","timestamp":at,"payload":{"id":"session","cwd":"/fixture"}});
            250
        ];
        let path = file(&rows);
        let mut cursor = ActivityCursor::default();
        for expected in [100, 100, 50, 0] {
            let (batch, blocked) =
                parse_shared_activity_bounded("codex", "unknown", false, &path, &cursor, at, 100)
                    .unwrap();
            assert!(blocked.is_none());
            assert_eq!(batch.records, expected);
            assert!(batch.cursor.offset >= cursor.offset);
            cursor = serde_json::from_slice(&serde_json::to_vec(&batch.cursor).unwrap()).unwrap();
        }
        assert_eq!(cursor.offset, std::fs::metadata(&path).unwrap().len());
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn real_gap_markers_and_tools_do_not_invent_task_or_reasoning_time() {
        let rows = vec![
            meta(),
            record(
                "2026-10-06T18:18:09.005Z",
                "event_msg",
                json!({"type":"task_started","turn_id":"turn-one"}),
            ),
            native(
                "2026-10-06T18:18:50.191Z",
                "read",
                1791307129883,
                1791307130191,
                "CommandExecution",
            ),
            record(
                "2026-10-06T18:19:59.850Z",
                "event_msg",
                json!({"type":"task_complete","turn_id":"turn-one"}),
            ),
            native(
                "2026-10-06T19:56:22.574Z",
                "write",
                1791312982500,
                1791312982574,
                "CommandExecution",
            ),
            native(
                "2026-10-06T19:56:30.674Z",
                "message",
                1791312990000,
                1791312990674,
                "AgentMessage",
            ),
            native(
                "2026-10-06T19:56:31Z",
                "thinking",
                1791312980000,
                1791312991000,
                "Reasoning",
            ),
        ];
        let path = file(&rows);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        assert_eq!(
            b.events
                .iter()
                .filter(|e| e.kind == ActivityKind::ToolEnd)
                .count(),
            2
        );
        assert!(b
            .events
            .iter()
            .filter(|e| matches!(
                e.kind,
                ActivityKind::TaskStart | ActivityKind::TaskEnd | ActivityKind::MessageComplete
            ))
            .all(|e| e.started_at.is_none()));
        assert!(!b
            .events
            .iter()
            .any(|e| e.tool.as_deref() == Some("Reasoning")));
        let raw =
            serde_json::to_string(&b.cursor).unwrap() + &serde_json::to_string(&b.events).unwrap();
        assert!(!raw.contains("SECRET"));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn file_change_and_native_children_suppress_outer_wrapper_measurement() {
        let start = DateTime::parse_from_rfc3339("2026-10-06T17:51:33.220Z")
            .unwrap()
            .timestamp_millis();
        let path = file(&[
            meta(),
            record(
                "2026-10-06T17:51:33.220Z",
                "response_item",
                json!({"type":"custom_tool_call","name":"exec","call_id":"outer","input":"SECRET_PATCH"}),
            ),
            native(
                "2026-10-06T17:51:33.276Z",
                "file-operation",
                start + 9,
                start + 56,
                "FileChange",
            ),
            native(
                "2026-10-06T17:51:39.702Z",
                "child",
                start + 700,
                start + 6482,
                "CommandExecution",
            ),
            record(
                "2026-10-06T17:51:40.140Z",
                "response_item",
                json!({"type":"custom_tool_call_output","call_id":"outer","output":"SECRET_OUTPUT"}),
            ),
        ]);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        assert_eq!(
            b.events
                .iter()
                .filter(|e| e.kind == ActivityKind::ToolEnd && e.started_at.is_some())
                .count(),
            1
        );
        assert_eq!(
            b.events
                .iter()
                .find(|e| e.kind == ActivityKind::ToolEnd && e.started_at.is_some())
                .unwrap()
                .tool
                .as_deref(),
            Some("exec_command")
        );
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn oversized_compaction_preserves_activity_and_cursor_without_adding_time() {
        let compaction = record(
            "2026-10-06T17:00:01Z",
            "compacted",
            json!({"replacement_history": ["x".repeat(4 * 1024 * 1024)]}),
        );
        let after = native(
            "2026-10-06T17:00:05Z",
            "after-compaction",
            1791306002000,
            1791306005000,
            "CommandExecution",
        );
        let baseline = file(&[meta(), after.clone()]);
        let path = file(&[meta(), compaction, after]);
        let now = Utc::now();
        let expected = parse_activity(&baseline, &ActivityCursor::default(), now).unwrap();
        let first = parse_activity_bounded(&path, &ActivityCursor::default(), now, 2).unwrap();
        assert_eq!(first.records, 2);
        assert!(first.events.is_empty());
        let resumed = parse_activity(&path, &first.cursor, now).unwrap();
        assert_eq!(resumed.events, expected.events);
        assert_eq!(resumed.cursor.offset, path.metadata().unwrap().len());
        assert!(parse_activity(&path, &resumed.cursor, now)
            .unwrap()
            .events
            .is_empty());
        std::fs::remove_file(baseline).unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn fork_skips_parent_replay_across_batches_until_own_thread_marker() {
        let row = |payload| record("2026-10-06T17:00:05Z", "event_msg", payload);
        let task = row(json!({"type":"task_started","turn_id":"turn"}));
        let path = file(&[
            record(
                "2026-10-06T17:00:00Z",
                "session_meta",
                json!({"id":"child","session_id":"parent","forked_from_id":"parent","cwd":"/project"}),
            ),
            meta(),
            row(json!({"type":"thread_settings_applied","thread_id":"parent"})),
            task.clone(),
            row(json!({"type":"thread_settings_applied","thread_id":"child"})),
            task,
        ]);
        let first =
            parse_activity_bounded(&path, &ActivityCursor::default(), Utc::now(), 4).unwrap();
        assert!(first.events.is_empty());
        let next = parse_activity(&path, &first.cursor, Utc::now()).unwrap();
        assert_eq!(next.events.len(), 1);
        assert_eq!(next.events[0].session_id, "child");
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn large_image_and_tool_output_resume_with_exact_call_duration() {
        let build = |size| {
            file(&[
                meta(),
                record(
                    "2026-10-06T17:00:00Z",
                    "response_item",
                    json!({"type":"message","role":"user","content":[{"type":"input_image","image_url":"x".repeat(size)}]}),
                ),
                record(
                    "2026-10-06T17:00:01Z",
                    "response_item",
                    json!({"type":"custom_tool_call","call_id":"test-call","name":"apply_patch"}),
                ),
                record(
                    "2026-10-06T17:00:04Z",
                    "response_item",
                    json!({"type":"custom_tool_call_output","call_id":"test-call","output":"x".repeat(size)}),
                ),
                record(
                    "2026-10-06T17:00:05Z",
                    "response_item",
                    json!({"type":"message","role":"assistant","id":"last"}),
                ),
            ])
        };
        let small = build(8);
        let large = build(5 * 1024 * 1024);
        let now = "2026-10-06T17:01:00Z".parse().unwrap();
        let expected = parse_activity(&small, &ActivityCursor::default(), now).unwrap();
        assert!(expected
            .events
            .iter()
            .any(|e| e.kind == ActivityKind::ToolEnd));
        let first = parse_activity_bounded(&large, &ActivityCursor::default(), now, 3).unwrap();
        let rest = parse_activity(&large, &first.cursor, now).unwrap();
        let mut events = first.events;
        events.extend(rest.events);
        assert_eq!(events, expected.events);
        assert_eq!(rest.cursor.offset, large.metadata().unwrap().len());
        assert!(parse_activity(&large, &rest.cursor, now)
            .unwrap()
            .events
            .is_empty());
        for path in [small, large] {
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn oversized_non_compaction_or_malformed_compaction_still_blocks() {
        let spoof = record(
            "2026-10-06T17:00:01Z",
            "response_item",
            json!({"type": "compacted", "output": "x".repeat(4 * 1024 * 1024)}),
        );
        let path = file(&[spoof]);
        assert_eq!(
            parse_activity(&path, &ActivityCursor::default(), Utc::now())
                .err()
                .as_deref(),
            Some("transcript_record_too_large"),
        );
        let malformed = format!(
            "{{\"type\":\"compacted\",\"payload\":\"{}\"\n",
            "x".repeat(4 * 1024 * 1024),
        );
        std::fs::write(&path, malformed).unwrap();
        assert_eq!(
            parse_activity(&path, &ActivityCursor::default(), Utc::now())
                .err()
                .as_deref(),
            Some("transcript_record_too_large"),
        );
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn alternate_output_id_measures_only_the_exact_pending_call_once() {
        let start = record(
            "2026-10-06T17:00:01Z",
            "response_item",
            json!({"type":"function_call","call_id":"call-1","name":"exec"}),
        );
        let output = |at, id| {
            record(
                at,
                "response_item",
                json!({"type":"function_call_output","id":id,"name":"exec","namespace":"functions","output":"SECRET_OUTPUT"}),
            )
        };
        let path = file(&[
            meta(),
            start.clone(),
            output("2026-10-06T17:00:02Z", "unrelated-output"),
            output("2026-10-06T17:00:04Z", "call-1"),
            output("2026-10-06T17:00:05Z", "call-1"),
        ]);
        let baseline = file(&[
            meta(),
            start,
            record(
                "2026-10-06T17:00:04Z",
                "response_item",
                json!({"type":"function_call_output","call_id":"call-1"}),
            ),
        ]);
        let now = "2026-10-06T17:01:00Z".parse().unwrap();
        let first = parse_activity_bounded(&path, &ActivityCursor::default(), now, 3).unwrap();
        assert!(first.events.iter().all(|e| e.kind != ActivityKind::ToolEnd));
        let mut actual = first.events;
        let resumed = parse_activity(&path, &first.cursor, now).unwrap();
        actual.extend(resumed.events);
        let expected = parse_activity(&baseline, &ActivityCursor::default(), now).unwrap();
        assert_eq!(actual, expected.events);
        assert_eq!(actual.iter().filter(|e| e.started_at.is_some()).count(), 1);
        assert!(parse_activity(&path, &resumed.cursor, now)
            .unwrap()
            .events
            .is_empty());
        std::fs::remove_file(baseline).unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn oversized_compacted_records_are_stepped_over_and_others_fail_closed() {
        let huge = "x".repeat(4 * 1024 * 1024 + 16);
        let compacted = format!(
            r#"{{"timestamp":"2026-10-06T18:00:00Z","ordinal":3,"type":"compacted","payload":{{"message":"","replacement_history":"{huge}"}}}}"#
        );
        let call = record(
            "2026-10-06T18:00:01Z",
            "response_item",
            json!({"type":"function_call","call_id":"after","name":"exec"}),
        );
        let path = file(&[meta()]);
        std::fs::write(&path, format!("{}\n{compacted}\n{call}\n", meta())).unwrap();
        let now = DateTime::parse_from_rfc3339("2026-10-06T18:00:40Z")
            .unwrap()
            .with_timezone(&Utc);
        let b = parse_activity(&path, &ActivityCursor::default(), now).unwrap();
        assert_eq!(b.cursor.offset, std::fs::metadata(&path).unwrap().len());
        assert!(b
            .events
            .iter()
            .any(|e| e.kind == ActivityKind::ToolStart && e.tool.as_deref() == Some("exec")));

        let other = compacted.replace(r#""type":"compacted""#, r#""type":"response_item""#);
        std::fs::write(&path, format!("{}\n{other}\n", meta())).unwrap();
        assert_eq!(
            parse_activity(&path, &ActivityCursor::default(), now)
                .err()
                .as_deref(),
            Some("transcript_record_too_large")
        );
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn ambient_outputs_with_only_an_item_id_complete_nothing() {
        let now = DateTime::parse_from_rfc3339("2026-10-06T18:00:40Z")
            .unwrap()
            .with_timezone(&Utc);
        let path = file(&[
            meta(),
            record(
                "2026-10-06T18:00:00Z",
                "response_item",
                json!({"type":"function_call_output","id":"fco_ambient","name":"browser_tabs","output":"SECRET_CONTEXT"}),
            ),
        ]);
        let b = parse_activity(&path, &ActivityCursor::default(), now).unwrap();
        assert!(b.events.is_empty());
        std::fs::write(
            &path,
            format!(
                "{}\n{}\n",
                meta(),
                record(
                    "2026-10-06T18:00:00Z",
                    "response_item",
                    json!({"type":"function_call_output","output":"x"}),
                )
            ),
        )
        .unwrap();
        assert_eq!(
            parse_activity(&path, &ActivityCursor::default(), now)
                .err()
                .as_deref(),
            Some("activity_operation_id_missing")
        );
        std::fs::remove_file(path).unwrap();
    }

    fn collab_wait_item(id: &str, tool: &str, status: &str) -> Value {
        let completed_at = "2026-10-06T18:00:02Z";
        record(
            completed_at,
            "event_msg",
            json!({
                "type": "item_completed",
                "started_at_ms": ms("2026-10-06T18:00:01Z"),
                "completed_at_ms": ms(completed_at),
                "item": {"type": "CollabAgentToolCall", "id": id, "tool": tool, "status": status}
            }),
        )
    }

    #[test]
    fn codex_collab_wait_leaves_wrapper_activity_unchanged_across_restart() {
        let started_at = "2026-10-06T18:00:01Z";
        let output_at = "2026-10-06T18:00:03Z";
        let wrapper = record(
            started_at,
            "response_item",
            json!({"type":"function_call","call_id":"call-wait","name":"wait_agent"}),
        );
        let native = collab_wait_item("call-wait", "wait", "completed");
        let output = record(
            output_at,
            "response_item",
            json!({"type":"function_call_output","call_id":"call-wait"}),
        );
        let later = record(
            "2026-10-06T18:00:04Z",
            "response_item",
            json!({"type":"message","role":"assistant","id":"later-message"}),
        );
        let after_native = format!("{}\n{wrapper}\n{native}\n", meta()).len() as u64;
        let path = file(&[
            meta(),
            wrapper.clone(),
            native,
            output.clone(),
            later.clone(),
        ]);
        let baseline = file(&[meta(), wrapper, output, later]);
        let now = instant(&json!("2026-10-06T18:00:40Z")).unwrap();

        let opened = parse_activity_bounded(&path, &ActivityCursor::default(), now, 2).unwrap();
        assert_eq!(opened.records, 2);
        let cursor = serde_json::from_slice(&serde_json::to_vec(&opened.cursor).unwrap()).unwrap();
        let skipped = parse_activity_bounded(&path, &cursor, now, 1).unwrap();
        assert_eq!(skipped.records, 1);
        assert_eq!(skipped.cursor.offset, after_native);
        assert!(skipped.events.is_empty());
        let resumed = parse_activity(&path, &skipped.cursor, now).unwrap();
        assert_eq!(resumed.records, 2);
        assert_eq!(resumed.cursor.offset, path.metadata().unwrap().len());

        let expected = parse_activity(&baseline, &ActivityCursor::default(), now).unwrap();
        let mut events = opened.events;
        events.extend(resumed.events);
        assert_eq!(events, expected.events);
        assert_eq!(events.len(), 3);
        let end = events
            .iter()
            .find(|event| event.kind == ActivityKind::ToolEnd)
            .unwrap();
        assert_eq!(end.tool.as_deref(), Some("wait_agent"));
        assert_eq!(end.started_at, instant(&json!(started_at)));
        assert_eq!(Some(end.occurred_at), instant(&json!(output_at)));
        assert!(parse_activity(&path, &resumed.cursor, now)
            .unwrap()
            .events
            .is_empty());
        std::fs::remove_file(baseline).unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn codex_collab_wait_requires_an_exact_open_wrapper() {
        let now = instant(&json!("2026-10-06T18:00:40Z")).unwrap();
        let wrapper = |kind, name| {
            record(
                "2026-10-06T18:00:00Z",
                "response_item",
                json!({"type":kind,"call_id":"call-wait","name":name}),
            )
        };
        let wait_wrapper = || wrapper("function_call", "wait_agent");
        let completed_wait = || collab_wait_item("call-wait", "wait", "completed");
        let output = record(
            "2026-10-06T18:00:01Z",
            "response_item",
            json!({"type":"function_call_output","call_id":"call-wait"}),
        );
        for mut rows in [
            vec![
                wait_wrapper(),
                collab_wait_item("wrong-id", "wait", "completed"),
            ],
            vec![
                wait_wrapper(),
                collab_wait_item("call-wait", "spawn", "completed"),
            ],
            vec![
                wait_wrapper(),
                collab_wait_item("call-wait", "wait", "failed"),
            ],
            vec![wrapper("function_call", "another_tool"), completed_wait()],
            vec![wrapper("custom_tool_call", "wait_agent"), completed_wait()],
            vec![wait_wrapper(), output, completed_wait()],
            vec![completed_wait()],
        ] {
            rows.insert(0, meta());
            let path = file(&rows);
            assert_eq!(
                parse_activity(&path, &ActivityCursor::default(), now)
                    .err()
                    .as_deref(),
                Some("unsupported_native_item"),
            );
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn wrapper_fallback_is_revised_when_native_arrives_late() {
        use std::io::Write;
        let start = DateTime::parse_from_rfc3339("2026-10-06T18:00:00Z")
            .unwrap()
            .timestamp_millis();
        let path = file(&[
            meta(),
            record(
                "2026-10-06T18:00:00Z",
                "response_item",
                json!({"type":"function_call","call_id":"outer","name":"exec"}),
            ),
            record(
                "2026-10-06T18:00:05Z",
                "response_item",
                json!({"type":"function_call_output","call_id":"outer"}),
            ),
        ]);
        let now = DateTime::parse_from_rfc3339("2026-10-06T18:00:40Z")
            .unwrap()
            .with_timezone(&Utc);
        let b = parse_activity(&path, &ActivityCursor::default(), now).unwrap();
        let fallback = b
            .events
            .iter()
            .find(|e| e.kind == ActivityKind::ToolEnd)
            .unwrap();
        assert!(fallback.started_at.is_some());
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(
            f,
            "{}",
            native(
                "2026-10-06T18:00:04Z",
                "child",
                start + 1000,
                start + 4000,
                "CommandExecution"
            )
        )
        .unwrap();
        let b2 = parse_activity(&path, &b.cursor, now).unwrap();
        let correction = b2
            .events
            .iter()
            .find(|e| e.event_id == fallback.event_id)
            .unwrap();
        assert!(correction.started_at.is_none());
        assert!(correction.revision > fallback.revision);
        std::fs::remove_file(path).unwrap();
    }
    fn ms(at: &str) -> i64 {
        DateTime::parse_from_rfc3339(at).unwrap().timestamp_millis()
    }
    fn turn(at: &str, kind: &str, turn: &str) -> Value {
        record(at, "event_msg", json!({"type":kind,"turn_id":turn}))
    }
    fn turn_tool(turn: &str, id: &str, start: &str, end: &str) -> Value {
        let mut row = native(end, id, ms(start), ms(end), "CommandExecution");
        row["payload"]["turn_id"] = json!(turn);
        row
    }
    fn tool_end(batch: &ActivityBatch) -> BrokerActivityEventV2 {
        let mut ends = batch
            .events
            .iter()
            .filter(|e| e.kind == ActivityKind::ToolEnd);
        let end = ends.next().unwrap().clone();
        assert!(ends.next().is_none());
        end
    }
    #[test]
    fn a_tool_outliving_its_turn_ends_with_the_turn() {
        for (kind, start, end, want_end, want_revision) in [
            // Finished inside the turn: untouched.
            ("task_complete", "18:00:05", "18:00:30", "18:00:30", 2),
            // A dev server killed hours later.
            ("task_complete", "18:00:05", "23:59:00", "18:01:00", 4),
            ("turn_aborted", "18:00:05", "23:59:00", "18:01:00", 4),
            // Started after the turn ended: a marker with no duration.
            ("task_complete", "18:02:00", "18:30:00", "18:02:00", 4),
        ] {
            let day = |time: &str| format!("2026-10-06T{time}Z");
            let path = file(&[
                meta(),
                turn(&day("18:00:00"), "task_started", "one"),
                turn(&day("18:01:00"), kind, "one"),
                // A later turn must not extend or shorten the first one's tools.
                turn(&day("18:01:30"), "task_started", "two"),
                turn(&day("18:01:40"), "task_complete", "two"),
                turn_tool("one", "server", &day(start), &day(end)),
            ]);
            let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
            let tool = tool_end(&b);
            assert_eq!(tool.occurred_at.timestamp_millis(), ms(&day(want_end)));
            assert_eq!(tool.started_at.unwrap().timestamp_millis(), ms(&day(start)));
            assert_eq!(tool.revision, want_revision);
            assert_eq!(
                b.events
                    .iter()
                    .filter(|e| e.kind == ActivityKind::TaskEnd)
                    .count(),
                if kind == "turn_aborted" { 1 } else { 2 }
            );
            std::fs::remove_file(path).unwrap();
        }
    }
    #[test]
    fn a_tool_without_a_known_turn_end_keeps_its_measured_time() {
        let mut unidentified = turn_tool(
            "one",
            "server",
            "2026-10-06T18:00:05Z",
            "2026-10-06T20:00:00Z",
        );
        unidentified["payload"]
            .as_object_mut()
            .unwrap()
            .remove("turn_id");
        for (ended, tool) in [
            (
                "other",
                turn_tool(
                    "one",
                    "server",
                    "2026-10-06T18:00:05Z",
                    "2026-10-06T20:00:00Z",
                ),
            ),
            ("one", unidentified),
        ] {
            let path = file(&[
                meta(),
                turn("2026-10-06T18:01:00Z", "task_complete", ended),
                tool,
            ]);
            let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
            let tool = tool_end(&b);
            assert_eq!(
                tool.occurred_at.timestamp_millis(),
                ms("2026-10-06T20:00:00Z")
            );
            assert_eq!(tool.revision, 2);
            std::fs::remove_file(path).unwrap();
        }
    }
    #[test]
    fn turn_ends_survive_restart_stay_bounded_and_default_for_old_cursors() {
        let path = file(&[
            meta(),
            turn("2026-10-06T18:01:00Z", "task_complete", "one"),
            turn_tool(
                "one",
                "server",
                "2026-10-06T18:00:05Z",
                "2026-10-06T20:00:00Z",
            ),
        ]);
        // One record per batch, with the cursor persisted between batches.
        let mut cursor = ActivityCursor::default();
        let mut last = None;
        for _ in 0..3 {
            let b = parse_activity_bounded(&path, &cursor, Utc::now(), 1).unwrap();
            cursor = serde_json::from_slice(&serde_json::to_vec(&b.cursor).unwrap()).unwrap();
            last = Some(b);
        }
        assert_eq!(
            tool_end(&last.unwrap()).occurred_at.timestamp_millis(),
            ms("2026-10-06T18:01:00Z")
        );
        std::fs::remove_file(path).unwrap();

        let mut old = serde_json::to_value(&cursor).unwrap();
        old["context"]
            .as_object_mut()
            .unwrap()
            .remove("ended_turns");
        let old: ActivityCursor = serde_json::from_value(old).unwrap();
        assert!(old.context.ended_turns.is_empty());

        let mut context = ActivityContext::default();
        for i in 0..600 {
            context.remember_turn_end(&format!("turn-{i}"), Utc::now());
        }
        context.remember_turn_end("turn-599", Utc::now());
        context.remember_turn_end("", Utc::now());
        assert_eq!(context.ended_turns.len(), 512);
        assert_eq!(context.ended_turns[0].0, "turn-88");
    }
    #[test]
    fn replay_corrects_an_end_accepted_before_clipping() {
        let path = file(&[
            meta(),
            turn("2026-10-06T18:01:00Z", "task_complete", "one"),
            turn_tool(
                "one",
                "server",
                "2026-10-06T18:00:05Z",
                "2026-10-06T20:00:00Z",
            ),
        ]);
        let replay = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        let clipped = tool_end(&replay);
        // What the previous binary stored for the same operation.
        let mut before = clipped.clone();
        before.revision = 2;
        before.occurred_at = DateTime::from_timestamp_millis(ms("2026-10-06T20:00:00Z")).unwrap();
        let db = std::env::temp_dir().join(format!("clip-{}.db", uuid::Uuid::new_v4()));
        let store = ActivityStore::open(&db).unwrap();
        store
            .commit(
                "scope",
                "source",
                &ActivityBatch {
                    events: vec![before],
                    cursor: ActivityCursor::default(),
                    records: 1,
                    contracts: BTreeMap::new(),
                },
            )
            .unwrap();
        // Twice: the correction itself must also be idempotent.
        store.commit("scope", "source", &replay).unwrap();
        store.commit("scope", "source", &replay).unwrap();
        assert_eq!(
            store.evidence_revision("scope", &clipped.event_id).unwrap(),
            Some(4)
        );
        assert_eq!(
            store
                .wire_revision("scope", &clipped.event_id, clipped.revision)
                .unwrap(),
            1
        );
        let sent: Vec<_> = store
            .pending("scope")
            .unwrap()
            .into_iter()
            .filter(|e| e.event_id == clipped.event_id)
            .collect();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1], clipped);
        drop(store);
        std::fs::remove_file(db).unwrap();
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn partial_append_restart_rotation_and_malformed_json_preserve_cursor() {
        use std::io::Write;
        let path = file(&[meta()]);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        write!(f, "{{\"timestamp\":").unwrap();
        let partial = parse_activity(&path, &b.cursor, Utc::now()).unwrap();
        assert_eq!(partial.cursor.offset, b.cursor.offset);
        writeln!(f,"\"2026-10-06T18:00:00Z\",\"type\":\"event_msg\",\"payload\":{{\"type\":\"task_started\",\"turn_id\":\"t\"}}}}").unwrap();
        let next = parse_activity(&path, &partial.cursor, Utc::now()).unwrap();
        assert_eq!(next.events.len(), 1);
        writeln!(f, "invalid json").unwrap();
        assert!(parse_activity(&path, &next.cursor, Utc::now()).is_err());
        drop(f);
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, format!("{}\n", meta())).unwrap();
        let rotated = parse_activity(&path, &next.cursor, Utc::now()).unwrap();
        assert_eq!(rotated.records, 1);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn waiting_for_user_is_a_marker_never_measured_time() {
        let start = DateTime::parse_from_rfc3339("2026-10-07T01:00:00Z")
            .unwrap()
            .timestamp_millis();
        let path = file(&[
            meta(),
            record(
                "2026-10-07T01:00:00Z",
                "response_item",
                json!({"type":"function_call","call_id":"ask","name":"request_user_input"}),
            ),
            record(
                "2026-10-07T01:30:00Z",
                "event_msg",
                json!({"type":"item_completed","started_at_ms":start,"completed_at_ms":start+1800000,"item":{"type":"McpToolCall","id":"ask","tool":"request_user_input","status":"completed"}}),
            ),
        ]);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        assert!(b.events.iter().all(|e| e.started_at.is_none()));
        assert!(b.events.iter().any(|e| e.kind == ActivityKind::ToolEnd));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn sqlite_transaction_scope_dedup_and_write_failure_are_recoverable() {
        let path = file(&[
            meta(),
            record(
                "2026-10-06T18:00:00Z",
                "event_msg",
                json!({"type":"task_started","turn_id":"turn"}),
            ),
        ]);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        let db = path.with_extension("db");
        let store = ActivityStore::open(&db).unwrap();
        store.commit("account-one", "source", &b).unwrap();
        store.commit("account-one", "source", &b).unwrap();
        assert_eq!(store.pending_count("account-one").unwrap(), 1);
        assert_eq!(store.pending_count("account-two").unwrap(), 0);
        let event = store.pending("account-one").unwrap().pop().unwrap();
        store
            .mark_handed_off("account-one", &event.event_id, event.revision)
            .unwrap();
        store.commit("account-one", "source", &b).unwrap();
        assert_eq!(store.pending_count("account-one").unwrap(), 0);
        store.conn.execute_batch("PRAGMA query_only=ON;").unwrap();
        assert!(store.commit("account-two", "source", &b).is_err());
        assert_eq!(store.cursor("account-two", "source").unwrap().offset, 0);
        drop(store);
        let reopened = ActivityStore::open(&db).unwrap();
        assert_eq!(
            reopened.cursor("account-one", "source").unwrap().offset,
            b.cursor.offset
        );
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(db).unwrap();
    }
    #[test]
    fn native_same_id_overrides_wrapper_start_and_wire_rejects_contents() {
        let start = DateTime::parse_from_rfc3339("2026-10-06T18:00:00Z")
            .unwrap()
            .timestamp_millis();
        let path = file(&[
            meta(),
            record(
                "2026-10-06T18:00:00Z",
                "response_item",
                json!({"type":"function_call","name":"mcp","call_id":"operation"}),
            ),
            native(
                "2026-10-06T18:00:02Z",
                "operation",
                start + 10,
                start + 2000,
                "McpToolCall",
            ),
        ]);
        let b = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        let db = path.with_extension("db");
        let store = ActivityStore::open(&db).unwrap();
        store.commit("scope", "source", &b).unwrap();
        let events = store.pending("scope").unwrap();
        let start = events
            .iter()
            .find(|e| e.kind == ActivityKind::ToolStart)
            .unwrap();
        let latest = events
            .iter()
            .filter(|e| e.kind == ActivityKind::ToolStart)
            .max_by_key(|e| e.revision)
            .unwrap();
        assert_eq!(latest.provenance, "native");
        assert_eq!(events.len(), 3);
        assert_eq!(
            store
                .wire_revision("scope", &start.event_id, start.revision)
                .unwrap(),
            0
        );
        assert_eq!(
            store
                .wire_revision("scope", &latest.event_id, latest.revision)
                .unwrap(),
            1
        );
        let mut raw = serde_json::to_value(start).unwrap();
        raw["prompt"] = json!("secret");
        assert!(serde_json::from_value::<BrokerActivityEventV2>(raw).is_err());
        drop(store);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(db).unwrap();
    }
    #[test]
    fn unsupported_activity_retains_cursor_and_exposes_only_static_error() {
        let path = file(&[
            meta(),
            record(
                "2026-10-06T18:00:00Z",
                "event_msg",
                json!({"type":"task_started","turn_id":"turn"}),
            ),
        ]);
        let store = ActivityStore::open(&path.with_extension("db")).unwrap();
        let batch = parse_activity(&path, &ActivityCursor::default(), Utc::now()).unwrap();
        store.commit("scope", "source", &batch).unwrap();
        let before = store.cursor("scope", "source").unwrap();
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(
            f,
            "{}",
            native(
                "2026-10-06T18:01:00Z",
                "private-id",
                0,
                0,
                "FuturePrivateTool"
            )
        )
        .unwrap();
        assert_eq!(
            parse_activity(&path, &before, Utc::now()).err().unwrap(),
            "unsupported_native_item"
        );
        assert_eq!(
            store.cursor("scope", "source").unwrap().offset,
            before.offset
        );
        assert_eq!(store.pending("scope").unwrap().len(), 1);
    }

    #[test]
    fn compatibility_guard_respects_replay_window_and_known_non_activity() {
        let start = instant(&json!("2026-10-06T18:00:00Z")).unwrap();
        let rows = [
            meta(),
            native("2026-10-06T17:59:00Z", "old", 0, 0, "FutureTool"),
            native("2026-10-06T18:00:01Z", "reasoning", 0, 0, "Reasoning"),
            native("2026-10-06T18:00:02Z", "plan", 0, 0, "Plan"),
            native("2026-10-06T18:00:03Z", "compact", 0, 0, "ContextCompaction"),
            native("2026-10-06T18:00:04Z", "subagent", 0, 0, "SubAgentActivity"),
            record(
                "2026-10-06T18:00:05Z",
                "response_item",
                json!({"type":"additional_tools","id":"tools-1","role":"developer","tools":[]}),
            ),
            native("2026-10-06T18:01:00Z", "later", 0, 0, "FutureTool"),
        ];
        let path = file(&rows);
        let cursor = ActivityCursor {
            capture_since: Some(start),
            capture_until: Some(start + chrono::Duration::minutes(1)),
            ..Default::default()
        };
        let batch = parse_activity(&path, &cursor, Utc::now()).unwrap();
        assert!(batch.events.is_empty());
        assert_eq!(batch.cursor.capture_until, cursor.capture_until);
        for typ in ["remote_tool_call", "function_call"] {
            let payload = if typ == "function_call" {
                json!({"type":typ,"name":"exec"})
            } else {
                json!({"type":typ,"input":"PRIVATE_INPUT"})
            };
            let path = file(&[
                meta(),
                record("2026-10-06T18:00:01Z", "response_item", payload),
            ]);
            let code = parse_activity(&path, &cursor, Utc::now()).err().unwrap();
            assert_eq!(
                code,
                if typ == "function_call" {
                    "activity_tool_metadata_missing"
                } else {
                    "unsupported_tool_record"
                }
            );
        }
    }

    #[test]
    fn claude_activity_skips_known_metadata_records_and_rejects_unknown_schema() {
        let mut ctx = ActivityContext::default();
        for kind in [
            "attachment",
            "atis-latch",
            "api-request",
            "api-request-blob",
            "api-request-shape",
            "api-request-route",
            "data-flow-records",
            "data-flow-incomplete",
            "relocated",
            "mode",
            "permission-mode",
            "pr-link",
            "frame-link",
            "bridge-session",
            "file-history-delta",
            "ai-title",
            "tools-used",
            "cost-state",
            "artifact-autoreact-ledger",
            "artifact-comment-monitor",
            "derived-from",
            "session-owner",
            "denial-counts",
            "call-started",
        ] {
            let events =
                claude_activity_record(&json!({"type": kind, "sessionId": "s1"}), &mut ctx, "cli")
                    .unwrap();
            assert!(events.is_empty(), "expected no activity for {kind}");
        }
        // The shape Claude Code writes: it names the call but must neither add a second
        // marker for it nor block the records after it.
        let started = json!({"type":"call-started","sessionId":"s1","toolUseId":"toolu_1",
            "name":"Bash","input":{"command":"SENSITIVE"},"promptUuid":"p","lastRowUuid":"r",
            "timestamp":"2026-12-08T10:00:00Z"});
        let skipped = claude_activity_record(&started, &mut ctx, "cli").unwrap();
        assert!(skipped.is_empty());
        let assistant = claude_activity_record(
            &json!({
                "type": "assistant",
                "sessionId": "s1",
                "cwd": "/repo",
                "timestamp": "2026-12-08T10:00:00Z",
                "message": {
                    "id": "msg-1",
                    "stop_reason": "end_turn",
                    "content": [{"type": "tool_use", "id": "toolu_1", "name": "Read"}]
                }
            }),
            &mut ctx,
            "cli",
        )
        .unwrap();
        assert_eq!(assistant.len(), 2);
        // Future benign Claude session-metadata records skip cleanly...
        let future_meta = claude_activity_record(
            &json!({"type": "rate-limit-state", "provider": "customEndpoint", "sessionId": "s1"}),
            &mut ctx,
            "cli",
        )
        .unwrap();
        assert!(future_meta.is_empty());
        // ...while unrecognized schemas without sessionId, with activity fields,
        // or with tool/message/activity type names still fail loud.
        for bad in [
            json!({"type": "future-unknown-record"}),
            json!({"type": "future-tool-call", "sessionId": "s1"}),
            json!({"type": "future-turn-event", "sessionId": "s1"}),
            json!({"type": "future-envelope", "sessionId": "s1", "message": {"role": "assistant"}}),
            json!({"type": "future-envelope", "sessionId": "s1", "content": [{"type": "tool_use"}]}),
        ] {
            let err = claude_activity_record(&bad, &mut ctx, "cli").unwrap_err();
            assert_eq!(err, "activity_unknown_schema", "expected failure for {bad}");
        }
    }

    #[test]
    fn oversized_claude_metadata_advances_only_after_a_complete_line() {
        use std::io::Write;

        let now = Utc::now();
        let initial = ActivityCursor::default();
        let assistant = json!({
            "type": "assistant",
            "sessionId": "s1",
            "cwd": "/repo",
            "timestamp": now,
            "message": {
                "id": "msg-1",
                "stop_reason": "end_turn",
                "content": [{"type": "tool_use", "id": "toolu_1", "name": "Read"}]
            }
        });
        let baseline = file(std::slice::from_ref(&assistant));
        let path = file(&[]);
        let large = "x".repeat(2 * 1024 * 1024);
        let metadata =
            format!(r#"{{"type":"api-request-blob","sessionId":"s1","body":"{large}"}}"#);
        std::fs::write(&path, &metadata).unwrap();

        let (partial, blocked) =
            parse_shared_activity_bounded("claude-code", "cli", false, &path, &initial, now, 1)
                .unwrap();
        assert!(blocked.is_none());
        assert_eq!(partial.records, 0);
        assert_eq!(partial.cursor.offset, 0);
        assert!(partial.events.is_empty());
        let mut transcript = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(transcript, "\n{assistant}").unwrap();

        let (skipped, blocked) = parse_shared_activity_bounded(
            "claude-code",
            "cli",
            false,
            &path,
            &partial.cursor,
            now,
            1,
        )
        .unwrap();
        assert!(blocked.is_none());
        assert_eq!(skipped.records, 1);
        assert_eq!(skipped.cursor.offset, metadata.len() as u64 + 1);
        assert!(skipped.events.is_empty());
        assert!(skipped.contracts.is_empty());

        let (expected, blocked) =
            parse_shared_activity("claude-code", "cli", false, &baseline, &initial, now).unwrap();
        assert!(blocked.is_none());
        assert_eq!(expected.events.len(), 2);
        let (resumed, blocked) =
            parse_shared_activity("claude-code", "cli", false, &path, &skipped.cursor, now)
                .unwrap();
        assert!(blocked.is_none());
        assert_eq!(resumed.records, 1);
        assert_eq!(resumed.events, expected.events);
        assert_eq!(resumed.contracts, expected.contracts);
        assert_eq!(resumed.cursor.offset, path.metadata().unwrap().len());

        let (eof, blocked) =
            parse_shared_activity("claude-code", "cli", false, &path, &resumed.cursor, now)
                .unwrap();
        assert!(blocked.is_none());
        assert_eq!(eof.records, 0);
        assert!(eof.events.is_empty());
        std::fs::remove_file(baseline).unwrap();
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn oversized_claude_skip_requires_the_native_source_and_a_known_type() {
        let path = file(&[]);
        let large = "x".repeat(2 * 1024 * 1024);
        let now = Utc::now();
        let initial = ActivityCursor::default();
        for (adapter, metadata_contract, prefix) in [
            ("claude-code", false, r#"{"type":"assistant","body":"#),
            // Known type, but not valid JSON.
            (
                "claude-code",
                false,
                r#"{"type":"api-request-blob","broken":,"body":"#,
            ),
            ("claude-code", false, r#"{"type":"user","body":"#),
            (
                "claude-code",
                false,
                r#"{"type":"rate-limit-state","sessionId":"s1","body":"#,
            ),
            (
                "claude-code",
                false,
                r#"{"type":"api-request-blob-extra","body":"#,
            ),
            (
                "claude-code",
                false,
                r#"{"payload":{"type":"api-request-blob"},"body":"#,
            ),
            ("claude-code", true, r#"{"type":"api-request-blob","body":"#),
            (
                "antigravity",
                false,
                r#"{"type":"api-request-blob","body":"#,
            ),
        ] {
            std::fs::write(&path, format!("{prefix}\"{large}\"}}\n")).unwrap();
            let (batch, blocked) =
                parse_shared_activity(adapter, "cli", metadata_contract, &path, &initial, now)
                    .unwrap();
            assert_eq!(blocked.as_deref(), Some("activity_record_too_large"));
            assert_eq!(batch.records, 0);
            assert_eq!(batch.cursor.offset, 0);
            assert!(batch.events.is_empty());
            assert!(batch.contracts.is_empty());
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn duplicate_message_complete_chunks_commit_once_without_revision_conflict() {
        // Claude Code 2.1.x can emit two consecutive `end_turn` lines for the
        // same message.id with timestamps milliseconds apart.
        let mut ctx = ActivityContext::default();
        let first = claude_activity_record(
            &json!({
                "type": "assistant",
                "sessionId": "s1",
                "cwd": "/repo",
                "timestamp": "2026-12-07T10:05:25.677Z",
                "message": {"id": "msg-dup", "stop_reason": "end_turn", "content": [{"type": "thinking"}]}
            }),
            &mut ctx,
            "cli",
        )
        .unwrap();
        let second = claude_activity_record(
            &json!({
                "type": "assistant",
                "sessionId": "s1",
                "cwd": "/repo",
                "timestamp": "2026-12-07T10:05:25.727Z",
                "message": {"id": "msg-dup", "stop_reason": "end_turn", "content": [{"type": "thinking"}]}
            }),
            &mut ctx,
            "cli",
        )
        .unwrap();
        assert_eq!(first.len(), 1);
        assert!(second.is_empty());

        // Codex can emit repeated `AgentMessage` item_completed records with the
        // same item.id and different timestamps; across batches too.
        let path = file(&[
            meta(),
            native(
                "2026-10-06T18:00:01Z",
                "agent-msg-1",
                0,
                1791309601000,
                "AgentMessage",
            ),
            native(
                "2026-10-06T18:00:15Z",
                "agent-msg-1",
                0,
                1791309615000,
                "AgentMessage",
            ),
        ]);
        let db = path.with_extension("db");
        let store = ActivityStore::open(&db).unwrap();
        let b1 = parse_activity_bounded(&path, &ActivityCursor::default(), Utc::now(), 2).unwrap();
        assert_eq!(b1.events.len(), 1);
        store.commit("scope", "source", &b1).unwrap();
        let b2 = parse_activity_bounded(&path, &b1.cursor, Utc::now(), 2).unwrap();
        assert!(b2.events.is_empty());
        store.commit("scope", "source", &b2).unwrap();
        drop(store);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(db).unwrap();
    }
}
