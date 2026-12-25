//! GitHub Copilot adapter (VS Code chat/agent and Copilot CLI).
//!
//! Sources, all under the single agent ID `copilot` with `producer_surface` `vscode` or
//! `cli`:
//!
//! - CLI `~/.copilot/session-state/<id>/events.jsonl`, an append-only event log
//!   (`{type, id, timestamp, data}`): edits, activity points and usage.
//! - VS Code `workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/*.jsonl`, the same
//!   envelope: token usage only. It has been seen to miss prompts and replies that the
//!   chat panel's storage has.
//! - VS Code `chatSessions` (plus `globalStorage/emptyWindowChatSessions`): activity
//!   points. See [`crate::ai::vscode_workspace`].
//! - VS Code `chatEditingSessions/<id>/state.json`: edits, timed by their request.
//!
//! A CLI file edit is emitted only when a tool request that names a file is followed by
//! a successful completion for the same tool call; a model saying it edited a file is
//! not evidence. The record shapes for tool execution and for edit timelines were not
//! observed in real local data when this was written, so field names are matched
//! tolerantly and an unknown shape yields no edit rather than a guessed one. Copilot is
//! a new runtime, so its edits stay local dry-run evidence
//! (`AdapterRuntime::emits_edit_heartbeats`).
//!
//! Prompt text, assistant content, reasoning, file contents and tool arguments other
//! than a file path are never kept: prompts contribute only a count and a character
//! length.

use crate::ai::event::{opaque_file_event_id, AiConfidence, AiEditEvent, AiEventSource};
use crate::ai::jsonl::JsonlCursorReader;
use crate::ai::parser::{
    history_floor, keep_history_floor, ActivityPoint, ActivityPointKind, AiActivityParser,
    AiParseError, DiscoveryContext, DiscoveryResult, DiscoveryState, ParseBatch, ParseContext,
    ParseWarning, ParserContext, ParserCursor, ParserTurnContext,
};
use crate::ai::snapshot_source::{read_if_changed, SnapshotRead};
use crate::ai::source::{FileFingerprint, SourceCheckpoint};
use crate::ai::usage::{AiUsageRecord, TokenSource};
use crate::ai::vscode_workspace::{
    parse_chat_session, parse_edit_state, workspace_folder, ChatSession, FileEdit,
};
use crate::ai::{normalize_identity_model, normalize_identity_provider};
use crate::broker::BrokerChangeKind;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const AGENT: &str = "copilot";
const SESSION_TURN_ID: &str = "copilot-session";
/// A tool request whose completion has not arrived yet holds the cursor back so the
/// completion can be paired on the next pass. A request older than this never
/// completed (cancelled or crashed) and stops holding the cursor.
const PENDING_REQUEST_WINDOW_SECONDS: i64 = 10 * 60;
const EDIT_WORDS: [&str; 8] = [
    "edit",
    "write",
    "create",
    "replace",
    "insert",
    "apply_patch",
    "patch",
    "str_replace",
];
const READ_ONLY_WORDS: [&str; 6] = ["read", "view", "list", "search", "grep", "find"];
/// An edit timeline written before its request finished may still be missing edits, so
/// it waits for a later write. After this long no later write is expected.
const EDIT_STATE_SETTLE_SECONDS: i64 = 10 * 60;
/// How far into a CLI log `session.start` is looked for.
const SESSION_HEAD_LINES: usize = 20;
const FILE_READ_WORDS: [&str; 2] = ["read", "view"];
const EDITOR_DIRS: [&str; 3] = ["Code", "Code - Insiders", "VSCodium"];

pub struct CopilotParser;

impl CopilotParser {
    pub fn new() -> Self {
        Self
    }

    /// Directories that hold Copilot transcripts for this platform, most specific first.
    fn roots(context: &DiscoveryContext) -> Vec<(PathBuf, Surface)> {
        if let Some(root) = &context.config_override {
            return vec![(root.clone(), Surface::from_path(root))];
        }
        let home = &context.home_dir;
        let user_dirs: Vec<PathBuf> = EDITOR_DIRS
            .iter()
            .map(|editor| {
                if cfg!(target_os = "macos") {
                    home.join("Library/Application Support").join(editor)
                } else if cfg!(target_os = "windows") {
                    home.join("AppData/Roaming").join(editor)
                } else {
                    home.join(".config").join(editor)
                }
            })
            .map(|dir| dir.join("User"))
            .collect();
        let mut roots: Vec<(PathBuf, Surface)> = user_dirs
            .into_iter()
            .flat_map(|user| {
                [
                    user.join("workspaceStorage"),
                    user.join("globalStorage").join("emptyWindowChatSessions"),
                ]
            })
            .map(|dir| (dir, Surface::VsCode))
            .collect();
        roots.push((home.join(".copilot").join("session-state"), Surface::Cli));
        roots
    }

    fn transcripts(context: &DiscoveryContext) -> (bool, Vec<PathBuf>) {
        let mut any_root = false;
        let mut files = Vec::new();
        for (root, _) in Self::roots(context) {
            if !root.exists() {
                continue;
            }
            any_root = true;
            collect_transcripts(&root, 0, &mut files);
        }
        files.sort();
        (any_root, files)
    }
}

impl Default for CopilotParser {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Surface {
    VsCode,
    Cli,
}

impl Surface {
    /// VS Code paths contain `GitHub.copilot-chat`, which also contains the text
    /// `.copilot`, so the CLI is recognised by whole path components only.
    fn from_path(path: &Path) -> Self {
        let is_component = |name: &str| path.components().any(|part| part.as_os_str() == name);
        if path.to_string_lossy().contains("GitHub.copilot-chat") {
            Self::VsCode
        } else if is_component(".copilot") || is_component("session-state") {
            Self::Cli
        } else {
            Self::VsCode
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::VsCode => "vscode",
            Self::Cli => "cli",
        }
    }
}

/// What a discovered file is. Each kind is read and checkpointed differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceFile {
    Transcript,
    CliEvents,
    ChatSession,
    EditState,
}

impl SourceFile {
    fn of(path: &Path) -> Option<Self> {
        let name = path.file_name()?;
        let parent = path.parent()?;
        let extension = path.extension().and_then(|extension| extension.to_str());
        if parent.ends_with("chatSessions") || parent.ends_with("emptyWindowChatSessions") {
            return matches!(extension, Some("json" | "jsonl")).then_some(Self::ChatSession);
        }
        if name == "state.json"
            && parent
                .parent()
                .is_some_and(|dir| dir.ends_with("chatEditingSessions"))
        {
            return Some(Self::EditState);
        }
        if extension != Some("jsonl") {
            None
        } else if parent.ends_with("GitHub.copilot-chat/transcripts") {
            Some(Self::Transcript)
        } else {
            (name == "events.jsonl").then_some(Self::CliEvents)
        }
    }

    /// Whether the file is rewritten or patched as a whole, so byte offsets mean
    /// nothing and it is checkpointed by fingerprint.
    fn is_snapshot(path: &Path) -> bool {
        matches!(Self::of(path), Some(Self::ChatSession | Self::EditState))
    }
}

/// Collect every Copilot source below `dir`. Depth is bounded; unreadable directories
/// are skipped.
fn collect_transcripts(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_transcripts(&path, depth + 1, out);
        } else if SourceFile::of(&path).is_some() {
            out.push(path);
        }
    }
}

impl AiActivityParser for CopilotParser {
    fn id(&self) -> &'static str {
        AGENT
    }

    fn discover(&self, context: &DiscoveryContext) -> DiscoveryResult {
        let (any_root, files) = Self::transcripts(context);
        let newest = files.into_iter().max_by_key(|path| {
            fs::metadata(path)
                .and_then(|metadata| metadata.modified())
                .ok()
        });
        DiscoveryResult {
            state: match (any_root, newest) {
                (false, _) => DiscoveryState::NotInstalled,
                (true, Some(path)) => DiscoveryState::TranscriptFound { path },
                (true, None) => DiscoveryState::InstalledNoTranscript,
            },
        }
    }

    fn discover_sources(&self, context: &DiscoveryContext) -> Vec<DiscoveryResult> {
        let (any_root, files) = Self::transcripts(context);
        if !any_root {
            return vec![DiscoveryResult {
                state: DiscoveryState::NotInstalled,
            }];
        }
        if files.is_empty() {
            return vec![DiscoveryResult {
                state: DiscoveryState::InstalledNoTranscript,
            }];
        }
        files
            .into_iter()
            .map(|path| DiscoveryResult {
                state: DiscoveryState::TranscriptFound { path },
            })
            .collect()
    }

    fn parse_since(
        &self,
        context: &ParseContext,
        cursor: Option<&ParserCursor>,
    ) -> Result<ParseBatch, AiParseError> {
        let cursor = cursor.ok_or_else(|| AiParseError::NotFound {
            path: "<no cursor: call discover() first and seed a cursor from its path>".to_string(),
        })?;
        let path = PathBuf::from(&cursor.source_path);
        // A file that cannot be read as a whole must not stop the other sources, so
        // these two report warnings rather than errors.
        match SourceFile::of(&path) {
            Some(SourceFile::ChatSession) => return Ok(chat_session_batch(context, cursor, &path)),
            Some(SourceFile::EditState) => {
                return Ok(edit_state_batch(context, cursor, &path, Utc::now()))
            }
            Some(SourceFile::Transcript | SourceFile::CliEvents) | None => {}
        }
        let surface = Surface::from_path(&path);
        // Only a VS Code transcript's edits are reported elsewhere.
        let edits_here = SourceFile::of(&path) != Some(SourceFile::Transcript);
        let mut reader = open_reader(cursor)?;
        let mut session = SessionState::for_pass(context, cursor, &path);
        let mut pending: HashMap<String, PendingRequest> = HashMap::new();
        let mut events = Vec::new();
        let mut warnings = Vec::new();
        let mut offset = cursor.byte_offset;
        let mut last_id = cursor.last_record_id.clone();
        let mut last_time = cursor.last_record_time;
        let mut newest_record: Option<DateTime<Utc>> = None;
        let floor = history_floor(Some(cursor), Utc::now());

        while events.len() < context.max_batch_records {
            let Some(line) = reader
                .next_line(context.max_record_bytes)
                .map_err(AiParseError::Io)?
            else {
                break;
            };
            offset = line.offset_after;
            if line.too_large {
                warnings.push(ParseWarning {
                    record_id: None,
                    message: "skipped oversized copilot transcript record".to_string(),
                });
                continue;
            }
            let Ok(record) = serde_json::from_str::<Value>(&line.text) else {
                warnings.push(ParseWarning {
                    record_id: None,
                    message: "skipped malformed copilot transcript record".to_string(),
                });
                continue;
            };
            let record_type = string_at(&record, &["type"]).unwrap_or_default();
            let data = record.get("data").unwrap_or(&Value::Null);
            let occurred_at = timestamp(&record);
            newest_record = newest_record.max(occurred_at);
            session.observe(&record_type, data);
            for request in tool_requests(&record_type, data) {
                pending.insert(
                    request.call_id.clone(),
                    PendingRequest {
                        request,
                        offset_before: line.offset_before,
                        occurred_at,
                    },
                );
            }
            let Some(completion) = tool_completion(&record_type, data) else {
                continue;
            };
            let Some(pending_request) = pending.remove(&completion.call_id) else {
                continue;
            };
            // The chat panel's own storage reports VS Code edits; taking them from
            // the transcript too would count each one twice. A completion without a
            // time cannot be placed, and one before the floor is old history.
            let Some(occurred_at) =
                occurred_at.filter(|at| edits_here && completion.success && *at >= floor)
            else {
                continue;
            };
            if let Some(event) = edit_event(
                &pending_request.request,
                &completion,
                &session,
                surface,
                occurred_at,
            ) {
                last_id = Some(event.event_id.clone());
                last_time = Some(event.occurred_at);
                events.push(event);
            }
        }

        // Hold the cursor at the oldest request still waiting for its completion, so
        // the pair is found next pass. Re-emitted events keep the same ID. A request the
        // log has moved well past is treated as abandoned, measured against the newest
        // record read rather than the wall clock so replaying old logs behaves the same.
        if let Some(rewind) = pending
            .values()
            .filter(|waiting| {
                edits_here
                    && (waiting.request.edits_a_file() || waiting.request.reads_a_file())
                    && newest_record
                        .zip(waiting.occurred_at)
                        .is_some_and(|(newest, at)| {
                            (newest - at).num_seconds() < PENDING_REQUEST_WINDOW_SECONDS
                        })
            })
            .map(|waiting| waiting.offset_before)
            .min()
        {
            offset = offset.min(rewind);
        }

        Ok(ParseBatch {
            events,
            next_cursor: ParserCursor {
                source_path: cursor.source_path.clone(),
                file_identity: cursor.file_identity.clone(),
                byte_offset: offset,
                last_record_id: last_id,
                last_record_time: last_time,
                context: Some({
                    let mut next = session.into_context(cursor.context.as_ref());
                    if edits_here {
                        keep_history_floor(&mut next, cursor, Utc::now());
                    }
                    next
                }),
            },
            warnings,
        })
    }

    fn parse_points(
        &self,
        context: &ParseContext,
        cursor: Option<&ParserCursor>,
    ) -> Result<Vec<ActivityPoint>, AiParseError> {
        let Some(cursor) = cursor else {
            return Ok(Vec::new());
        };
        let path = PathBuf::from(&cursor.source_path);
        let floor = history_floor(Some(cursor), Utc::now());
        let mut points = match SourceFile::of(&path) {
            Some(SourceFile::ChatSession) => chat_points(context, cursor, &path),
            Some(SourceFile::CliEvents) => cli_points(context, cursor, &path)?,
            Some(SourceFile::Transcript | SourceFile::EditState) | None => Vec::new(),
        };
        points.retain(|point| point.occurred_at >= floor);
        Ok(points)
    }

    fn cursor_is_reusable(&self, cursor: &ParserCursor, source_len: u64) -> bool {
        SourceFile::is_snapshot(Path::new(&cursor.source_path)) || cursor.byte_offset <= source_len
    }

    /// Skip what is already there: by offset for event logs, and by moving the history
    /// floor to now, which is the only thing that works for rewritten documents.
    fn seed_at_head(&self, cursor: &ParserCursor, source_len: u64) -> ParserCursor {
        let mut seeded = cursor.clone();
        seeded.byte_offset = source_len;
        let mut context = seeded.context.clone().unwrap_or_default();
        context.history_floor_ms = Some(Utc::now().timestamp_millis());
        seeded.context = Some(context);
        seeded
    }

    fn parse_usage(
        &self,
        source: &Path,
        _cursor: Option<&ParserCursor>,
    ) -> std::io::Result<Vec<AiUsageRecord>> {
        if SourceFile::is_snapshot(source) {
            return Ok(Vec::new());
        }
        let contents = fs::read_to_string(source)?;
        Ok(parse_copilot_usage_str(&contents))
    }
}

fn open_reader(cursor: &ParserCursor) -> Result<JsonlCursorReader, AiParseError> {
    JsonlCursorReader::open(Path::new(&cursor.source_path), cursor.byte_offset).map_err(|error| {
        match error.kind() {
            std::io::ErrorKind::NotFound => AiParseError::NotFound {
                path: cursor.source_path.clone(),
            },
            std::io::ErrorKind::PermissionDenied => AiParseError::PermissionDenied {
                path: cursor.source_path.clone(),
            },
            _ => AiParseError::Io(error),
        }
    })
}

fn warning(message: &str) -> ParseWarning {
    ParseWarning {
        record_id: None,
        message: message.to_string(),
    }
}

fn previous_fingerprint(cursor: &ParserCursor) -> Option<FileFingerprint> {
    match cursor.context.as_ref()?.source.as_ref()? {
        SourceCheckpoint::JsonSnapshot { fingerprint, .. } => *fingerprint,
        SourceCheckpoint::Sqlite { .. } => None,
    }
}

/// The batch of a rewritten source. `byte_offset` only feeds lag reporting, and
/// `fingerprint` is `None` to make the next pass read again.
fn snapshot_batch(
    cursor: &ParserCursor,
    fingerprint: Option<FileFingerprint>,
    byte_offset: u64,
    events: Vec<AiEditEvent>,
    warnings: Vec<ParseWarning>,
) -> ParseBatch {
    let mut context = cursor.context.clone().unwrap_or_default();
    context.source = Some(SourceCheckpoint::JsonSnapshot {
        fingerprint,
        seen_through_ms: None,
    });
    keep_history_floor(&mut context, cursor, Utc::now());
    ParseBatch {
        next_cursor: ParserCursor {
            source_path: cursor.source_path.clone(),
            file_identity: cursor.file_identity.clone(),
            byte_offset,
            last_record_id: events
                .last()
                .map(|event| event.event_id.clone())
                .or_else(|| cursor.last_record_id.clone()),
            last_record_time: events
                .last()
                .map(|event| event.occurred_at)
                .or(cursor.last_record_time),
            context: Some(context),
        },
        events,
        warnings,
    }
}

fn file_stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// The chat session in `path` if it changed since `cursor`, with its fingerprint and
/// the warning to report. The size limit applies to the whole file: one line of a
/// patch log can hold the entire session, so a per-record limit would drop it.
fn changed_chat_session(
    context: &ParseContext,
    cursor: &ParserCursor,
    path: &Path,
) -> (
    Option<ChatSession>,
    Option<FileFingerprint>,
    Option<&'static str>,
) {
    let previous = previous_fingerprint(cursor);
    match read_if_changed(path, previous.as_ref(), context.max_read_bytes) {
        Ok(SnapshotRead::Changed { fingerprint, bytes }) => {
            let patch_log = path.extension().is_some_and(|ext| ext == "jsonl");
            match parse_chat_session(&bytes, patch_log) {
                Some((session, damaged)) => (
                    Some(session),
                    Some(fingerprint),
                    damaged.then_some("copilot chat session is partly malformed"),
                ),
                None => (
                    None,
                    Some(fingerprint),
                    Some("skipped unrecognised copilot chat session"),
                ),
            }
        }
        Ok(SnapshotRead::TooLarge { .. }) => (
            None,
            previous,
            Some("skipped oversized copilot chat session"),
        ),
        Ok(SnapshotRead::Missing | SnapshotRead::Unchanged) => (None, previous, None),
        Err(_) => (None, previous, Some("unreadable copilot chat session")),
    }
}

fn chat_session_batch(context: &ParseContext, cursor: &ParserCursor, path: &Path) -> ParseBatch {
    let (_, fingerprint, problem) = changed_chat_session(context, cursor, path);
    let size = fingerprint.map_or(cursor.byte_offset, |fingerprint| fingerprint.size);
    snapshot_batch(
        cursor,
        fingerprint,
        size,
        Vec::new(),
        problem.into_iter().map(warning).collect(),
    )
}

/// Stable ID of one point: it depends only on the session, the record and the kind.
fn point(
    kind: ActivityPointKind,
    session: &str,
    record: &str,
    occurred_at: DateTime<Utc>,
    model: Option<String>,
    session_id: String,
    project_root: Option<PathBuf>,
) -> ActivityPoint {
    let label = match kind {
        ActivityPointKind::Prompt => "prompt",
        ActivityPointKind::Reply => "reply",
        ActivityPointKind::FileRead => "file-read",
    };
    let digest = format!(
        "{:x}",
        Sha256::digest(format!("{session}\0{record}\0{label}").as_bytes())
    );
    ActivityPoint {
        point_id: format!("copilot-point-v1-{}", &digest[..32]),
        agent: AGENT.to_string(),
        kind,
        provider: normalize_identity_provider(Some("github")),
        model,
        session_id: Some(session_id),
        occurred_at,
        project_root,
    }
}

fn chat_points(context: &ParseContext, cursor: &ParserCursor, path: &Path) -> Vec<ActivityPoint> {
    let (Some(session), _, _) = changed_chat_session(context, cursor, path) else {
        return Vec::new();
    };
    let project = path
        .parent()
        .and_then(Path::parent)
        .and_then(workspace_folder)
        .filter(|folder| folder.is_absolute());
    let stem = file_stem(path);
    let session_id = session.session_id.clone().unwrap_or_else(|| stem.clone());
    let mut points = Vec::new();
    for (index, request) in session.requests.iter().enumerate() {
        let mut add = |kind, at| {
            points.push(point(
                kind,
                &stem,
                &request.id,
                at,
                normalize_identity_model(request.model.as_deref()),
                session_id.clone(),
                project.clone(),
            ));
        };
        if request.has_prompt {
            add(ActivityPointKind::Prompt, request.time);
        }
        if request.reads_files {
            add(ActivityPointKind::FileRead, request.time);
        }
        if let Some(at) = session.replied_at(index) {
            add(ActivityPointKind::Reply, at);
        }
    }
    points
}

/// Points in a CLI log from the cursor to its end. There is no count limit: stopping
/// before the offset `parse_since` saves would lose the rest.
fn cli_points(
    context: &ParseContext,
    cursor: &ParserCursor,
    path: &Path,
) -> Result<Vec<ActivityPoint>, AiParseError> {
    let mut reader = open_reader(cursor)?;
    let mut session = SessionState::for_pass(context, cursor, path);
    let directory = path
        .parent()
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut reads: HashSet<String> = HashSet::new();
    let mut points = Vec::new();
    while let Some(line) = reader
        .next_line(context.max_record_bytes)
        .map_err(AiParseError::Io)?
    {
        if line.too_large {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(&line.text) else {
            continue;
        };
        let record_type = string_at(&record, &["type"]).unwrap_or_default();
        let data = record.get("data").unwrap_or(&Value::Null);
        session.observe(&record_type, data);
        for request in tool_requests(&record_type, data) {
            if request.reads_a_file() {
                reads.insert(request.call_id);
            }
        }
        let kind = match record_type.as_str() {
            "user.message" if string_at(data, &["content", "message"]).is_some() => {
                ActivityPointKind::Prompt
            }
            "assistant.message" => ActivityPointKind::Reply,
            _ => match tool_completion(&record_type, data) {
                Some(done) if reads.remove(&done.call_id) && done.success => {
                    ActivityPointKind::FileRead
                }
                _ => continue,
            },
        };
        let Some(occurred_at) = timestamp(&record) else {
            continue;
        };
        let record_id =
            string_at(&record, &["id"]).unwrap_or_else(|| format!("offset:{}", line.offset_before));
        points.push(point(
            kind,
            &directory,
            &record_id,
            occurred_at,
            session.model.clone(),
            session
                .session_id
                .clone()
                .unwrap_or_else(|| directory.clone()),
            session.cwd.clone().map(PathBuf::from),
        ));
    }
    Ok(points)
}

/// Size and newest modification time of an edit timeline together with the chat
/// sessions that time its edits, so that either changing triggers a read. Also returns
/// the timeline's own fingerprint and the session files.
fn edit_fingerprint(state: &Path) -> Option<(FileFingerprint, FileFingerprint, Vec<PathBuf>)> {
    let own = FileFingerprint::of(state).ok()??;
    let edit_session = state.parent()?;
    let chats = edit_session.parent()?.parent()?.join("chatSessions");
    let mut sessions: Vec<PathBuf> = fs::read_dir(chats)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| SourceFile::of(path) == Some(SourceFile::ChatSession))
        .collect();
    // The chat session with the editing session's ID is the likely owner.
    let name = edit_session.file_name()?.to_string_lossy().into_owned();
    sessions.sort_by_key(|path| (file_stem(path) != name, path.clone()));
    let mut combined = own;
    for session in &sessions {
        if let Ok(Some(other)) = FileFingerprint::of(session) {
            combined.size = combined.size.saturating_add(other.size);
            combined.modified_nanos = combined.modified_nanos.max(other.modified_nanos);
        }
    }
    Some((combined, own, sessions))
}

/// Edits of one timeline whose request has finished. A request is reported once, since
/// downstream delivers each ID once: a count taken while it runs would stick.
fn edit_state_batch(
    context: &ParseContext,
    cursor: &ParserCursor,
    path: &Path,
    now: DateTime<Utc>,
) -> ParseBatch {
    let previous = previous_fingerprint(cursor);
    let keep = |fingerprint, problem: Option<&str>| {
        snapshot_batch(
            cursor,
            fingerprint,
            cursor.byte_offset,
            Vec::new(),
            problem.map(warning).into_iter().collect(),
        )
    };
    let Some((combined, own, sessions)) = edit_fingerprint(path) else {
        return keep(previous, None);
    };
    if previous == Some(combined) {
        return keep(previous, None);
    }
    if own.size > context.max_read_bytes {
        return keep(previous, Some("skipped oversized copilot edit timeline"));
    }
    let Some(edits) = fs::read(path)
        .ok()
        .and_then(|bytes| parse_edit_state(&bytes))
    else {
        return keep(
            Some(combined),
            Some("skipped malformed copilot edit timeline"),
        );
    };

    let floor = history_floor(Some(cursor), now);
    let project = path
        .ancestors()
        .nth(3)
        .and_then(workspace_folder)
        .filter(|folder| folder.is_absolute());
    let edit_session = path
        .parent()
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut wanted: HashSet<&str> = edits.iter().map(|edit| edit.request_id.as_str()).collect();
    // Request ID to (session ID, sent, finished, model).
    let mut requests = HashMap::new();
    let mut read = 0u64;
    for file in &sessions {
        if wanted.is_empty() {
            break;
        }
        let size = fs::metadata(file)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        read = read.saturating_add(size);
        if read > context.max_read_bytes {
            break;
        }
        let patch_log = file.extension().is_some_and(|ext| ext == "jsonl");
        let Some((session, _)) = fs::read(file)
            .ok()
            .and_then(|bytes| parse_chat_session(&bytes, patch_log))
        else {
            continue;
        };
        let session_id = session
            .session_id
            .clone()
            .unwrap_or_else(|| file_stem(file));
        for (index, request) in session.requests.iter().enumerate() {
            if wanted.remove(request.id.as_str()) {
                requests.insert(
                    request.id.clone(),
                    (
                        session_id.clone(),
                        request.time,
                        session.finished_at(index),
                        request.model.clone(),
                    ),
                );
            }
        }
    }

    let mut waiting = false;
    let mut events = Vec::new();
    for edit in &edits {
        let Some((session_id, sent, finished, model)) = requests.get(&edit.request_id) else {
            continue;
        };
        let Some(finished) = *finished else {
            continue;
        };
        if *sent < floor {
            continue;
        }
        let written_after = own
            .modified_nanos
            .zip(finished.timestamp_nanos_opt())
            .is_some_and(|(written, done)| written >= done);
        if !written_after && (now - finished).num_seconds() < EDIT_STATE_SETTLE_SECONDS {
            waiting = true;
            continue;
        }
        events.push(chat_edit_event(
            edit,
            &edit_session,
            session_id,
            *sent,
            model.as_deref(),
            project.as_deref(),
        ));
    }
    events.sort_by_key(|event| event.occurred_at);
    snapshot_batch(
        cursor,
        // Waiting ends by time, not by a file change, so look again next pass.
        (!waiting).then_some(combined),
        own.size,
        events,
        Vec::new(),
    )
}

fn chat_edit_event(
    edit: &FileEdit,
    edit_session: &str,
    session_id: &str,
    occurred_at: DateTime<Utc>,
    model: Option<&str>,
    project: Option<&Path>,
) -> AiEditEvent {
    let path = edit.path.to_string_lossy();
    let inside = project.filter(|folder| {
        edit.path.starts_with(folder)
            && !edit
                .path
                .components()
                .any(|part| part == std::path::Component::ParentDir)
    });
    AiEditEvent {
        event_id: opaque_file_event_id(
            "copilot-edit-v1",
            &format!("{edit_session}:{}", edit.request_id),
            &path,
        ),
        agent: AGENT.to_string(),
        provider: normalize_identity_provider(Some("github")),
        model: normalize_identity_model(model),
        session_id: Some(session_id.to_string()),
        turn_id: None,
        identity_message_id: None,
        identity_status: None,
        identity_reason: None,
        identity_source: Some(AiEventSource::Transcript.as_str().to_string()),
        tool_event_id: Some(edit.request_id.clone()),
        producer_surface: Some(Surface::VsCode.label().to_string()),
        occurred_at,
        entity: edit.path.clone(),
        project_root: inside.map(Path::to_path_buf),
        change_kind: if edit.created {
            BrokerChangeKind::Create
        } else {
            BrokerChangeKind::Modify
        },
        previous_entity: None,
        lines_added: edit.lines.map(|(added, _)| added),
        lines_deleted: edit.lines.map(|(_, deleted)| deleted),
        input_tokens: None,
        output_tokens: None,
        source: AiEventSource::Transcript,
        confidence: AiConfidence::Verified,
    }
}

/// Session facts carried across parse passes: the session ID, the project folder and
/// the latest model.
struct SessionState {
    session_id: Option<String>,
    cwd: Option<String>,
    model: Option<String>,
}

impl SessionState {
    fn from_cursor(cursor: &ParserCursor) -> Self {
        let context = cursor.context.as_ref();
        Self {
            session_id: context.and_then(|context| context.session_id.clone()),
            cwd: context.and_then(|context| context.session_cwd.clone()),
            model: context.and_then(|context| {
                context
                    .turns
                    .iter()
                    .find(|turn| turn.id == SESSION_TURN_ID)
                    .and_then(|turn| turn.model.clone())
            }),
        }
    }

    /// The saved facts, completed from the head of the log when a pass starts past it
    /// without them (a seeded cursor, or one saved by an older build).
    fn for_pass(context: &ParseContext, cursor: &ParserCursor, path: &Path) -> Self {
        let mut session = Self::from_cursor(cursor);
        if cursor.byte_offset == 0 || (session.session_id.is_some() && session.cwd.is_some()) {
            return session;
        }
        let Ok(mut reader) = JsonlCursorReader::open(path, 0) else {
            return session;
        };
        for _ in 0..SESSION_HEAD_LINES {
            let Ok(Some(line)) = reader.next_line(context.max_record_bytes) else {
                break;
            };
            let Ok(record) = serde_json::from_str::<Value>(&line.text) else {
                continue;
            };
            if string_at(&record, &["type"]).as_deref() == Some("session.start") {
                let data = record.get("data").unwrap_or(&Value::Null);
                session.session_id = session
                    .session_id
                    .or_else(|| string_at(data, &["sessionId", "session_id"]));
                session.cwd = session.cwd.or_else(|| session_folder(data));
                break;
            }
        }
        session
    }

    fn observe(&mut self, record_type: &str, data: &Value) {
        if record_type == "session.start" {
            if let Some(folder) = session_folder(data) {
                self.cwd = Some(folder);
            }
        }
        if let Some(session_id) = string_at(data, &["sessionId", "session_id"]) {
            if record_type == "session.start" || self.session_id.is_none() {
                self.session_id = Some(session_id);
            }
        }
        if let Some(model) = string_at(
            data,
            &[
                "newModel",
                "selectedModel",
                "model",
                "modelId",
                "resolvedModel",
            ],
        ) {
            self.model = normalize_identity_model(Some(&model));
        }
    }

    fn into_context(self, previous: Option<&ParserContext>) -> ParserContext {
        let mut context = previous.cloned().unwrap_or_default();
        context.session_id = self.session_id;
        context.session_cwd = self.cwd;
        context.turns.retain(|turn| turn.id != SESSION_TURN_ID);
        context.turns.push(ParserTurnContext {
            id: SESSION_TURN_ID.to_string(),
            cwd: None,
            model: self.model,
            identity_reason: None,
            identity_conflict: false,
        });
        context
    }
}

/// The project folder a CLI session started in.
fn session_folder(data: &Value) -> Option<String> {
    let context = data.get("context")?;
    ["gitRoot", "cwd"]
        .iter()
        .filter_map(|key| string_at(context, &[key]))
        .find(|folder| Path::new(folder).is_absolute())
}

#[derive(Debug, Clone)]
struct ToolRequest {
    call_id: String,
    name: String,
    path: Option<String>,
}

impl ToolRequest {
    fn edits_a_file(&self) -> bool {
        let name = self.name.to_ascii_lowercase();
        self.path.is_some()
            && EDIT_WORDS.iter().any(|word| name.contains(word))
            && !READ_ONLY_WORDS.iter().any(|word| name.contains(word))
    }

    fn reads_a_file(&self) -> bool {
        let name = self.name.to_ascii_lowercase();
        self.path.is_some()
            && FILE_READ_WORDS.iter().any(|word| name.contains(word))
            && !EDIT_WORDS.iter().any(|word| name.contains(word))
    }

    fn change_kind(&self) -> BrokerChangeKind {
        if self.name.to_ascii_lowercase().contains("create") {
            BrokerChangeKind::Create
        } else {
            BrokerChangeKind::Modify
        }
    }
}

struct PendingRequest {
    request: ToolRequest,
    offset_before: u64,
    occurred_at: Option<DateTime<Utc>>,
}

struct ToolCompletion {
    call_id: String,
    success: bool,
    lines_added: Option<u32>,
    lines_deleted: Option<u32>,
}

/// Tool requests announced by this record: the `toolRequests` of an assistant message,
/// or a `tool.execution_start` event.
fn tool_requests(record_type: &str, data: &Value) -> Vec<ToolRequest> {
    let mut requests = Vec::new();
    if let Some(list) = data.get("toolRequests").and_then(Value::as_array) {
        requests.extend(list.iter().filter_map(tool_request));
    }
    if record_type == "tool.execution_start" {
        requests.extend(tool_request(data));
    }
    requests
}

fn tool_request(value: &Value) -> Option<ToolRequest> {
    let call_id = string_at(value, &["toolCallId", "callId", "id"])?;
    let name = string_at(value, &["name", "toolName", "tool"])?;
    let arguments = match value.get("arguments").or_else(|| value.get("input")) {
        Some(Value::String(text)) => serde_json::from_str::<Value>(text).unwrap_or(Value::Null),
        Some(other) => other.clone(),
        None => Value::Null,
    };
    let path = string_at(&arguments, &["filePath", "file_path", "path", "uri"]).map(|raw| {
        raw.strip_prefix("file://")
            .map(str::to_string)
            .unwrap_or(raw)
    });
    Some(ToolRequest {
        call_id,
        name,
        path,
    })
}

fn tool_completion(record_type: &str, data: &Value) -> Option<ToolCompletion> {
    if !matches!(
        record_type,
        "tool.execution_complete" | "tool.execution_end" | "tool.result"
    ) {
        return None;
    }
    let call_id = string_at(data, &["toolCallId", "callId", "id"])?;
    let result_type = string_at(data, &["resultType", "status"])
        .or_else(|| {
            data.get("result")
                .and_then(|result| string_at(result, &["resultType", "status"]))
        })
        .map(|value| value.to_ascii_lowercase());
    let failed = data.get("success").and_then(Value::as_bool) == Some(false)
        || data.get("error").is_some_and(|error| !error.is_null())
        || result_type.as_deref().is_some_and(|value| {
            [
                "failure",
                "failed",
                "error",
                "rejected",
                "cancelled",
                "denied",
            ]
            .contains(&value)
        });
    Some(ToolCompletion {
        call_id,
        success: !failed,
        lines_added: find_count(
            data,
            &["linesAdded", "addedLines", "lines_added", "linesInserted"],
            3,
        ),
        lines_deleted: find_count(
            data,
            &[
                "linesRemoved",
                "removedLines",
                "lines_removed",
                "linesDeleted",
                "deletedLines",
            ],
            3,
        ),
    })
}

fn edit_event(
    request: &ToolRequest,
    completion: &ToolCompletion,
    session: &SessionState,
    surface: Surface,
    occurred_at: DateTime<Utc>,
) -> Option<AiEditEvent> {
    if !request.edits_a_file() {
        return None;
    }
    let path = request.path.as_deref()?;
    let session_id = session.session_id.clone();
    let operation = format!(
        "{}:{}",
        session_id.as_deref().unwrap_or("unknown-session"),
        request.call_id
    );
    Some(AiEditEvent {
        event_id: opaque_file_event_id("copilot-v1", &operation, path),
        agent: AGENT.to_string(),
        provider: normalize_identity_provider(Some("github")),
        model: session.model.clone(),
        session_id,
        turn_id: None,
        identity_message_id: None,
        identity_status: None,
        identity_reason: None,
        identity_source: Some(AiEventSource::Transcript.as_str().to_string()),
        tool_event_id: Some(request.call_id.clone()),
        producer_surface: Some(surface.label().to_string()),
        occurred_at,
        entity: PathBuf::from(path),
        project_root: None,
        change_kind: request.change_kind(),
        previous_entity: None,
        lines_added: completion.lines_added,
        lines_deleted: completion.lines_deleted,
        input_tokens: None,
        output_tokens: None,
        source: AiEventSource::Transcript,
        confidence: AiConfidence::Verified,
    })
}

/// Token usage reported by Copilot events, with the prompts submitted since the
/// previous usage record. Only counts and lengths leave this function.
pub fn parse_copilot_usage_str(contents: &str) -> Vec<AiUsageRecord> {
    let mut session_id = "unknown-session".to_string();
    let mut model: Option<String> = None;
    let mut pending_prompts = 0u32;
    let mut pending_chars = 0u64;
    let mut records = Vec::new();
    for line in contents.lines() {
        let Ok(record) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let record_type = string_at(&record, &["type"]).unwrap_or_default();
        let data = record.get("data").unwrap_or(&Value::Null);
        if let Some(id) = string_at(data, &["sessionId", "session_id"]) {
            session_id = id;
        }
        if let Some(name) = string_at(
            data,
            &[
                "newModel",
                "selectedModel",
                "model",
                "modelId",
                "resolvedModel",
            ],
        ) {
            model = normalize_identity_model(Some(&name));
        }
        if record_type == "user.message" {
            pending_prompts += 1;
            pending_chars += data
                .get("content")
                .and_then(Value::as_str)
                .map(|text| text.chars().count() as u64)
                .unwrap_or(0);
            continue;
        }
        let usage = data.get("usage").unwrap_or(data);
        let input = find_count(
            usage,
            &[
                "inputTokens",
                "input_tokens",
                "promptTokens",
                "prompt_tokens",
            ],
            1,
        );
        let output = find_count(
            usage,
            &[
                "outputTokens",
                "output_tokens",
                "completionTokens",
                "completion_tokens",
            ],
            1,
        );
        let cache_read = find_count(
            usage,
            &["cacheReadTokens", "cache_read_tokens", "cachedTokens"],
            1,
        );
        let cache_write = find_count(usage, &["cacheWriteTokens", "cache_write_tokens"], 1);
        if input.is_none() && output.is_none() && cache_read.is_none() && cache_write.is_none() {
            continue;
        }
        let (Some(event_id), Some(occurred_at)) = (string_at(&record, &["id"]), timestamp(&record))
        else {
            continue;
        };
        records.push(AiUsageRecord {
            usage_event_id: format!("copilot-usage-v1:{event_id}"),
            ai_session_id: session_id.clone(),
            collector_id: None,
            occurred_at,
            agent: AGENT.to_string(),
            provider: normalize_identity_provider(Some("github")),
            model: model.clone(),
            prompt_count: pending_prompts,
            prompt_character_count: (pending_chars > 0).then_some(pending_chars),
            input_tokens: input.map(u64::from),
            output_tokens: output.map(u64::from),
            cache_read_tokens: cache_read.map(u64::from),
            cache_write_tokens: cache_write.map(u64::from),
            cache_write_1h_tokens: None,
            token_source: TokenSource::Transcript,
            project_hint: None,
        });
        pending_prompts = 0;
        pending_chars = 0;
    }
    records
}

fn string_at(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        value
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    })
}

fn timestamp(record: &Value) -> Option<DateTime<Utc>> {
    let raw = record.get("timestamp")?;
    if let Some(text) = raw.as_str() {
        return DateTime::parse_from_rfc3339(text)
            .ok()
            .map(|time| time.with_timezone(&Utc));
    }
    raw.as_i64()
        .and_then(DateTime::<Utc>::from_timestamp_millis)
}

/// A non-negative integer under one of `keys`, searched in `value` and up to
/// `max_depth` levels of nested objects (telemetry is often nested).
fn find_count(value: &Value, keys: &[&str], max_depth: usize) -> Option<u32> {
    let object = value.as_object()?;
    for key in keys {
        if let Some(count) = object.get(*key).and_then(Value::as_u64) {
            return u32::try_from(count).ok();
        }
    }
    if max_depth == 0 {
        return None;
    }
    object
        .values()
        .filter(|nested| nested.is_object())
        .find_map(|nested| find_count(nested, keys, max_depth - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("fixtures/copilot/agent_edit_session.jsonl");
    const SECRET: &str = "SECRET-MARKER-7f3a";

    fn temp_root(name: &str) -> PathBuf {
        let nonce = Utc::now().timestamp_nanos_opt().unwrap_or_default();
        std::env::temp_dir().join(format!("wakaclock-copilot-{name}-{nonce}"))
    }

    fn cli_log(root: &Path, contents: &str) -> PathBuf {
        let dir = root.join(".copilot").join("session-state").join("sess-1");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("events.jsonl");
        fs::write(&path, contents).unwrap();
        path
    }

    fn vscode_transcript(root: &Path, contents: &str) -> PathBuf {
        let dir = root
            .join("ws-hash")
            .join("GitHub.copilot-chat")
            .join("transcripts");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session-1.jsonl");
        fs::write(&path, contents).unwrap();
        path
    }

    fn cursor_for(path: &Path, offset: u64) -> ParserCursor {
        ParserCursor {
            source_path: path.to_string_lossy().into_owned(),
            file_identity: None,
            byte_offset: offset,
            last_record_id: None,
            last_record_time: None,
            context: None,
        }
    }

    /// Without a history floor, since the fixture's times are fixed.
    fn parse(path: &Path, offset: u64) -> ParseBatch {
        let mut cursor = cursor_for(path, offset);
        cursor.context = Some(ParserContext {
            history_floor_ms: Some(0),
            ..ParserContext::default()
        });
        CopilotParser::new()
            .parse_since(&ParseContext::default(), Some(&cursor))
            .unwrap()
    }

    #[test]
    fn successful_file_edits_become_events_and_others_do_not() {
        let root = temp_root("edits");
        let path = cli_log(&root, FIXTURE);
        let batch = parse(&path, 0);
        // The fixture has: an edit that succeeds, a file creation that succeeds, a read,
        // an edit that fails, and a request with no completion yet.
        let entities: Vec<String> = batch
            .events
            .iter()
            .map(|event| event.entity.to_string_lossy().into_owned())
            .collect();
        assert_eq!(entities, vec!["/repo/src/app.ts", "/repo/src/new.ts"]);
        let edit = &batch.events[0];
        assert_eq!(edit.agent, "copilot");
        assert_eq!(edit.producer_surface.as_deref(), Some("cli"));
        assert_eq!(edit.session_id.as_deref(), Some("sess-1"));
        assert_eq!(edit.model.as_deref(), Some("gpt-4.1"));
        assert_eq!((edit.lines_added, edit.lines_deleted), (Some(3), Some(1)));
        assert_eq!(batch.events[1].change_kind, BrokerChangeKind::Create);
        assert_eq!(batch.events[1].lines_added, None);
    }

    #[test]
    fn a_request_without_its_completion_holds_the_cursor_back() {
        let root = temp_root("pending");
        let path = cli_log(&root, FIXTURE);
        let batch = parse(&path, 0);
        let file_len = fs::metadata(&path).unwrap().len();
        assert!(batch.next_cursor.byte_offset < file_len);

        // Once the completion is appended, the next pass pairs it and re-emits the
        // earlier events with the same IDs.
        let completion = format!(
            "{}\n",
            serde_json::json!({"type":"tool.execution_complete","id":"e9","timestamp":"2026-10-26T10:00:09Z","data":{"toolCallId":"call-5","success":true}})
        );
        let mut contents = FIXTURE.to_string();
        contents.push_str(&completion);
        fs::write(&path, contents).unwrap();
        let next = CopilotParser::new()
            .parse_since(&ParseContext::default(), Some(&batch.next_cursor))
            .unwrap();
        assert!(next
            .events
            .iter()
            .any(|event| event.entity == Path::new("/repo/src/late.ts")));
        assert_eq!(
            next.next_cursor.byte_offset,
            fs::metadata(&path).unwrap().len()
        );
    }

    #[test]
    fn session_and_model_survive_a_resumed_pass() {
        let root = temp_root("resume");
        let path = cli_log(&root, FIXTURE);
        let first = parse(&path, 0);
        let context = first.next_cursor.context.clone().unwrap();
        assert_eq!(context.session_id.as_deref(), Some("sess-1"));
        let state = SessionState::from_cursor(&first.next_cursor);
        assert_eq!(state.model.as_deref(), Some("gpt-4.1"));
    }

    #[test]
    fn a_vscode_path_is_not_mistaken_for_the_cli() {
        let vscode = Path::new(
            "/u/Library/Application Support/Code/User/workspaceStorage/h/GitHub.copilot-chat/transcripts/s.jsonl",
        );
        assert_eq!(Surface::from_path(vscode), Surface::VsCode);
        let cli = Path::new("/u/.copilot/session-state/abc/events.jsonl");
        assert_eq!(Surface::from_path(cli), Surface::Cli);
    }

    #[test]
    fn cli_events_are_labelled_cli() {
        let root = temp_root("cli");
        let dir = root.join(".copilot").join("session-state").join("abc");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("events.jsonl");
        fs::write(&path, FIXTURE).unwrap();
        let batch = parse(&path, 0);
        assert!(batch
            .events
            .iter()
            .all(|event| event.producer_surface.as_deref() == Some("cli")));
    }

    #[test]
    fn discovery_finds_both_surfaces_under_an_override_root() {
        let root = temp_root("discover");
        let vscode = vscode_transcript(&root, FIXTURE);
        let cli_dir = root.join("session-state").join("abc");
        fs::create_dir_all(&cli_dir).unwrap();
        fs::write(cli_dir.join("events.jsonl"), FIXTURE).unwrap();
        fs::write(root.join("unrelated.jsonl"), "{}\n").unwrap();
        let context = DiscoveryContext {
            home_dir: root.clone(),
            config_override: Some(root.clone()),
        };
        let found: Vec<PathBuf> = CopilotParser::new()
            .discover_sources(&context)
            .into_iter()
            .filter_map(|result| match result.state {
                DiscoveryState::TranscriptFound { path } => Some(path),
                _ => None,
            })
            .collect();
        assert_eq!(found.len(), 2);
        assert!(found.contains(&vscode));
        let missing = DiscoveryContext {
            home_dir: root.join("nobody"),
            config_override: Some(root.join("nobody")),
        };
        assert_eq!(
            CopilotParser::new().discover(&missing).state,
            DiscoveryState::NotInstalled
        );
    }

    #[test]
    fn usage_counts_prompts_and_tokens_without_content() {
        let records = parse_copilot_usage_str(FIXTURE);
        assert_eq!(records.len(), 1);
        let usage = &records[0];
        assert_eq!(usage.agent, "copilot");
        assert_eq!(usage.ai_session_id, "sess-1");
        assert_eq!(usage.prompt_count, 1);
        assert_eq!(
            usage.prompt_character_count,
            Some(SECRET.chars().count() as u64 + 11)
        );
        assert_eq!(
            (usage.input_tokens, usage.output_tokens),
            (Some(1200), Some(340))
        );
        usage.validate().unwrap();
    }

    #[test]
    fn no_prompt_reasoning_or_argument_text_leaves_the_parser() {
        let root = temp_root("privacy");
        let path = cli_log(&root, FIXTURE);
        let batch = parse(&path, 0);
        let rendered = format!(
            "{:?}{:?}{:?}",
            batch.events,
            batch.next_cursor,
            parse_copilot_usage_str(FIXTURE)
        );
        assert!(FIXTURE.contains(SECRET));
        assert!(!rendered.contains(SECRET), "prompt/argument text leaked");
        assert!(!rendered.contains("private reasoning"));
    }

    #[test]
    fn a_line_still_being_written_is_left_for_the_next_pass() {
        let root = temp_root("partial");
        let path = vscode_transcript(
            &root,
            "{\"type\":\"session.start\",\"id\":\"e1\",\"timestamp\":\"2026-10-26T10:00:00Z\",\"data\":{\"sessionId\":\"s\"}}\n{\"type\":\"user.mes",
        );
        let batch = parse(&path, 0);
        assert!(batch.events.is_empty());
        assert!(batch.warnings.is_empty());
        assert!(batch.next_cursor.byte_offset < fs::metadata(&path).unwrap().len());
    }

    fn now_ms() -> i64 {
        Utc::now().timestamp_millis()
    }

    /// A `workspaceStorage/<hash>` directory whose window has `/srv/app` open.
    fn workspace(root: &Path) -> PathBuf {
        let dir = root.join("workspaceStorage").join("hash-1");
        fs::create_dir_all(dir.join("chatSessions")).unwrap();
        fs::create_dir_all(dir.join("chatEditingSessions").join("chat-1")).unwrap();
        fs::write(
            dir.join("workspace.json"),
            r#"{"folder":"file:///srv/app"}"#,
        )
        .unwrap();
        dir
    }

    fn done_request(id: &str, sent: i64) -> Value {
        serde_json::json!({"requestId": id, "timestamp": sent, "modelId": "copilot/gpt-4.1",
            "message": {"text": SECRET}, "response": [{"value": SECRET}],
            "modelState": {"value": 1, "completedAt": sent + 5_000}})
    }

    fn running_request(id: &str, sent: i64) -> Value {
        serde_json::json!({"requestId": id, "timestamp": sent, "message": {"text": SECRET},
            "response": [{"kind": "thinking", "value": SECRET}], "modelState": {"value": 0}})
    }

    fn write_chat(dir: &Path, requests: &[Value]) -> PathBuf {
        let path = dir.join("chatSessions").join("chat-1.json");
        let document = serde_json::json!({"sessionId": "chat-1", "requests": requests});
        fs::write(&path, document.to_string()).unwrap();
        path
    }

    fn write_state(dir: &Path, files: &[(&str, &str)]) -> PathBuf {
        let operations: Vec<Value> = files
            .iter()
            .map(|(request, file)| {
                serde_json::json!({"type": "textEdit", "requestId": request,
                    "uri": {"scheme": "file", "fsPath": file},
                    "edits": [{"text": format!("{SECRET}\nb\n"), "range": {"startLineNumber": 1,
                        "startColumn": 1, "endLineNumber": 2, "endColumn": 1}}]})
            })
            .collect();
        let path = dir.join("chatEditingSessions/chat-1/state.json");
        let document = serde_json::json!({"version": 2, "timeline": {"operations": operations}});
        fs::write(&path, document.to_string()).unwrap();
        path
    }

    fn points(path: &Path, cursor: &ParserCursor) -> Vec<ActivityPoint> {
        assert_eq!(cursor.source_path, path.to_string_lossy());
        CopilotParser::new()
            .parse_points(&ParseContext::default(), Some(cursor))
            .unwrap()
    }

    fn since(cursor: &ParserCursor) -> ParseBatch {
        CopilotParser::new()
            .parse_since(&ParseContext::default(), Some(cursor))
            .unwrap()
    }

    fn kinds(points: &[ActivityPoint]) -> Vec<ActivityPointKind> {
        points.iter().map(|point| point.kind).collect()
    }

    use ActivityPointKind::{FileRead, Prompt, Reply};

    #[test]
    fn a_running_request_gets_its_reply_once_finished_and_ids_do_not_change() {
        let root = temp_root("running");
        let dir = workspace(&root);
        let sent = now_ms() - 60_000;
        let path = write_chat(&dir, &[running_request("r1", sent)]);
        let start = cursor_for(&path, 0);
        let first = points(&path, &start);
        assert_eq!(kinds(&first), vec![Prompt]);
        assert_eq!(
            first[0].project_root.as_deref(),
            Some(Path::new("/srv/app"))
        );
        assert!(crate::ai::is_safe_event_id(&first[0].point_id));
        let batch = since(&start);
        assert!(batch.events.is_empty());
        assert!(points(&path, &batch.next_cursor).is_empty(), "unchanged");

        let mut finished = done_request("r1", sent);
        finished["variableData"] = serde_json::json!({"variables": [
            {"kind": "file", "value": {"scheme": "file", "fsPath": "/srv/app/a.rs"}}]});
        write_chat(&dir, &[finished]);
        let second = points(&path, &batch.next_cursor);
        assert_eq!(kinds(&second), vec![Prompt, FileRead, Reply]);
        assert_eq!(second[0].point_id, first[0].point_id);
        assert_eq!(second[2].occurred_at.timestamp_millis(), sent + 5_000);
        assert_eq!(second[2].model.as_deref(), Some("gpt-4.1"));
        assert!(!format!(
            "{first:?}{second:?}{:?}",
            since(&batch.next_cursor).next_cursor
        )
        .contains(SECRET));
    }

    #[test]
    fn a_patch_log_reports_points_even_when_one_line_exceeds_the_record_limit() {
        let root = temp_root("patchlog");
        let dir = workspace(&root);
        let sent = now_ms() - 60_000;
        let mut request = running_request("r1", sent);
        request["response"] = serde_json::json!([{"value": "x".repeat(2 * 1024 * 1024)}]);
        let log = [
            serde_json::json!({"kind": 0, "v": {"sessionId": "chat-1", "requests": [request]}}),
            serde_json::json!({"kind": 1, "k": ["requests", 0, "modelState"],
                "v": {"value": 1, "completedAt": sent + 9_000}}),
        ]
        .map(|line| line.to_string())
        .join("\n");
        let path = dir.join("chatSessions/chat-1.jsonl");
        fs::write(&path, log).unwrap();
        let found = points(&path, &cursor_for(&path, 0));
        assert_eq!(kinds(&found), vec![Prompt, Reply]);
        assert!(CopilotParser::new()
            .parse_usage(&path, None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_latest_request_without_a_completion_time_has_no_reply_but_an_earlier_one_does() {
        let root = temp_root("fallback");
        let dir = workspace(&root);
        let sent = now_ms() - 60_000;
        let open = |id: &str| {
            serde_json::json!({"requestId": id, "timestamp": sent, "message": {"text": "hi"},
                "response": [{"value": "ok"}], "result": {}, "modelState": {"value": 1}})
        };
        let path = write_chat(&dir, &[open("r1"), open("r2")]);
        let found = points(&path, &cursor_for(&path, 0));
        assert_eq!(kinds(&found), vec![Prompt, Reply, Prompt]);
        assert_eq!(found[1].occurred_at.timestamp_millis(), sent + 1_000);
    }

    #[test]
    fn edits_wait_for_their_request_and_carry_the_project_only_inside_it() {
        let root = temp_root("chatedits");
        let dir = workspace(&root);
        let sent = now_ms() - 60_000;
        write_chat(&dir, &[running_request("r1", sent)]);
        let state = write_state(&dir, &[("r1", "/srv/app/a.rs"), ("r1", "/elsewhere/b.rs")]);
        let first = since(&cursor_for(&state, 0));
        assert!(first.events.is_empty());

        // Only the chat session changes when the request finishes.
        write_chat(&dir, &[done_request("r1", sent)]);
        let second = since(&first.next_cursor);
        assert_eq!(second.events.len(), 2);
        let inside = second
            .events
            .iter()
            .find(|event| event.entity == Path::new("/srv/app/a.rs"))
            .unwrap();
        assert_eq!(inside.project_root.as_deref(), Some(Path::new("/srv/app")));
        assert_eq!(
            (inside.lines_added, inside.lines_deleted),
            (Some(2), Some(1))
        );
        assert_eq!(inside.occurred_at.timestamp_millis(), sent);
        assert_eq!(inside.session_id.as_deref(), Some("chat-1"));
        assert!(second
            .events
            .iter()
            .any(|event| event.entity == Path::new("/elsewhere/b.rs")
                && event.project_root.is_none()));
        assert!(since(&second.next_cursor).events.is_empty(), "unchanged");
        let replay = since(&cursor_for(&state, 0));
        assert_eq!(replay.events[0].event_id, second.events[0].event_id);
        assert!(!format!("{second:?}").contains(SECRET));
    }

    #[test]
    fn a_timeline_written_before_completion_waits_for_a_newer_write() {
        let root = temp_root("settle");
        let dir = workspace(&root);
        let sent = now_ms() - 60_000;
        write_chat(&dir, &[done_request("r1", sent)]);
        let state = write_state(&dir, &[("r1", "/srv/app/a.rs")]);
        let stale = std::time::UNIX_EPOCH + std::time::Duration::from_millis(sent as u64);
        fs::File::options()
            .write(true)
            .open(&state)
            .unwrap()
            .set_modified(stale)
            .unwrap();
        let early = since(&cursor_for(&state, 0));
        assert!(early.events.is_empty());
        assert_eq!(previous_fingerprint(&early.next_cursor), None);
        let later = edit_state_batch(
            &ParseContext::default(),
            &early.next_cursor,
            &state,
            Utc::now() + chrono::Duration::minutes(11),
        );
        assert_eq!(later.events.len(), 1);
    }

    #[test]
    fn old_history_is_seeded_or_floored_and_timeless_requests_are_dropped() {
        let root = temp_root("floor");
        let dir = workspace(&root);
        let parser = CopilotParser::new();
        let old = now_ms() - 48 * 60 * 60 * 1000;
        let mut timeless = done_request("r0", old);
        timeless.as_object_mut().unwrap().remove("timestamp");
        let path = write_chat(&dir, &[timeless, done_request("r1", old)]);
        let state = write_state(&dir, &[("r0", "/srv/app/a.rs"), ("r1", "/srv/app/a.rs")]);
        assert!(points(&path, &cursor_for(&path, 0)).is_empty());
        assert!(since(&cursor_for(&state, 0)).events.is_empty());

        // Seeding hides even recent records, and survives a later rewrite.
        let recent = now_ms() - 60_000;
        write_chat(&dir, &[done_request("r1", recent)]);
        let seeded = parser.seed_at_head(&cursor_for(&path, 0), 10);
        assert!(parser.cursor_is_reusable(&seeded, 0));
        assert!(points(&path, &seeded).is_empty());
        let seeded_state = parser.seed_at_head(&cursor_for(&state, 0), 10);
        assert!(since(&seeded_state).events.is_empty());
    }

    #[test]
    fn a_malformed_file_warns_and_does_not_fail() {
        let root = temp_root("malformed");
        let dir = workspace(&root);
        let chat = dir.join("chatSessions/chat-1.json");
        fs::write(&chat, "{not json").unwrap();
        let state = dir.join("chatEditingSessions/chat-1/state.json");
        fs::write(&state, "[1").unwrap();
        for path in [&chat, &state] {
            let batch = since(&cursor_for(path, 0));
            assert!(batch.events.is_empty());
            assert_eq!(batch.warnings.len(), 1);
            assert!(points(path, &cursor_for(path, 0)).is_empty());
        }
    }

    #[test]
    fn transcripts_give_usage_only_so_nothing_is_reported_twice() {
        let root = temp_root("twice");
        let dir = workspace(&root);
        let transcript = vscode_transcript(&root, FIXTURE);
        let chat = write_chat(&dir, &[done_request("r1", now_ms() - 60_000)]);
        write_state(&dir, &[("r1", "/srv/app/a.rs")]);
        let context = DiscoveryContext {
            home_dir: root.clone(),
            config_override: Some(root.clone()),
        };
        let sources: Vec<PathBuf> = CopilotParser::new()
            .discover_sources(&context)
            .into_iter()
            .filter_map(|result| match result.state {
                DiscoveryState::TranscriptFound { path } => Some(path),
                _ => None,
            })
            .collect();
        assert_eq!(sources.len(), 3);
        let (mut events, mut found) = (0, Vec::new());
        for source in &sources {
            events += since(&cursor_for(source, 0)).events.len();
            found.extend(points(source, &cursor_for(source, 0)));
        }
        assert_eq!(events, 1);
        assert_eq!(kinds(&found), vec![Prompt, Reply]);
        assert!(points(&transcript, &cursor_for(&transcript, 0)).is_empty());
        assert!(found
            .iter()
            .all(|point| point.session_id.as_deref() == Some("chat-1")));
        assert_eq!(
            CopilotParser::new()
                .parse_usage(&transcript, None)
                .unwrap()
                .len(),
            1
        );
        assert!(points(&chat, &cursor_for(&chat, 0)).len() == 2);
    }

    fn cli_record(kind: &str, id: &str, at: Option<DateTime<Utc>>, data: Value) -> String {
        let mut record = serde_json::json!({"type": kind, "id": id, "data": data});
        if let Some(at) = at {
            record["timestamp"] = Value::String(at.to_rfc3339());
        }
        format!("{record}\n")
    }

    #[test]
    fn cli_points_keep_the_project_and_pair_a_read_across_passes() {
        let root = temp_root("clipoints");
        let at = Some(Utc::now() - chrono::Duration::seconds(60));
        let head = [
            cli_record(
                "session.start",
                "c1",
                at,
                serde_json::json!({
                "sessionId": "sess-1", "context": {"cwd": "/srv/app/sub", "gitRoot": "/srv/app"}}),
            ),
            cli_record(
                "user.message",
                "c2",
                at,
                serde_json::json!({"content": SECRET}),
            ),
            cli_record(
                "assistant.message",
                "c3",
                at,
                serde_json::json!({
                "content": SECRET, "model": "gpt-4.1", "toolRequests": [
                {"toolCallId": "k1", "name": "view", "arguments": {"path": "/srv/app/a.rs"}}]}),
            ),
        ]
        .concat();
        let path = cli_log(&root, &head);
        let first = points(&path, &cursor_for(&path, 0));
        assert_eq!(kinds(&first), vec![Prompt, Reply]);
        let batch = since(&cursor_for(&path, 0));
        assert!(
            batch.next_cursor.byte_offset < fs::metadata(&path).unwrap().len(),
            "held for the read"
        );

        let done = cli_record(
            "tool.execution_complete",
            "c4",
            at,
            serde_json::json!({
            "toolCallId": "k1", "success": true}),
        );
        fs::write(&path, format!("{head}{done}")).unwrap();
        let second = points(&path, &batch.next_cursor);
        assert_eq!(kinds(&second), vec![Reply, FileRead]);
        assert_eq!(second[0].point_id, first[1].point_id);
        assert!(second.iter().all(|point| {
            point.session_id.as_deref() == Some("sess-1")
                && point.project_root.as_deref() == Some(Path::new("/srv/app"))
        }));
        assert!(!format!("{first:?}{second:?}{:?}", batch.next_cursor).contains(SECRET));

        // A cursor seeded past the head still learns the project from it.
        let parser = CopilotParser::new();
        let length = fs::metadata(&path).unwrap().len();
        let mut seeded = parser.seed_at_head(&cursor_for(&path, 0), length);
        seeded.context.as_mut().unwrap().history_floor_ms = Some(0);
        let later = cli_record(
            "user.message",
            "c5",
            at,
            serde_json::json!({"content": "more"}),
        );
        fs::write(&path, format!("{head}{done}{later}")).unwrap();
        let third = points(&path, &seeded);
        assert_eq!(kinds(&third), vec![Prompt]);
        assert_eq!(
            third[0].project_root.as_deref(),
            Some(Path::new("/srv/app"))
        );
    }

    #[test]
    fn a_first_read_leaves_out_cli_edits_older_than_a_day() {
        let root = temp_root("clifloor");
        let edit = |call: &str, hours: i64| {
            let at = Some(Utc::now() - chrono::Duration::hours(hours));
            let request = serde_json::json!({"toolRequests": [{"toolCallId": call,
                "name": "create_file", "arguments": {"path": format!("/srv/{call}")}}]});
            let done = serde_json::json!({"toolCallId": call, "success": true});
            cli_record("assistant.message", call, at, request)
                + &cli_record("tool.execution_complete", call, at, done)
        };
        let path = cli_log(&root, &(edit("old", 48) + &edit("recent", 1)));
        let batch = since(&cursor_for(&path, 0));
        let files: Vec<&Path> = batch.events.iter().map(|e| e.entity.as_path()).collect();
        assert_eq!(files, [Path::new("/srv/recent")]);
    }

    #[test]
    fn a_cli_record_without_a_time_yields_no_edit_or_point() {
        let root = temp_root("notime");
        let log = [
            cli_record(
                "assistant.message",
                "c1",
                None,
                serde_json::json!({"toolRequests": [
                {"toolCallId": "k1", "name": "create_file", "arguments": {"path": "/srv/a"}}]}),
            ),
            cli_record(
                "tool.execution_complete",
                "c2",
                None,
                serde_json::json!({
                "toolCallId": "k1", "success": true}),
            ),
        ]
        .concat();
        let path = cli_log(&root, &log);
        let batch = since(&cursor_for(&path, 0));
        assert!(batch.events.is_empty());
        assert_eq!(batch.next_cursor.byte_offset, log.len() as u64);
        assert!(points(&path, &cursor_for(&path, 0)).is_empty());
    }
}
