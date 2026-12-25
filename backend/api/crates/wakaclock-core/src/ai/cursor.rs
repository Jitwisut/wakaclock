//! Cursor IDE and Windsurf agent sessions, read from the editor's `state.vscdb`.
//!
//! Both editors keep chat "bubbles" in the `cursorDiskKV` table (see [`super::vscdb_kv`]).
//! One parser type serves both; only the agent ID and the editor directories differ.
//!
//! An edit is an assistant bubble whose `toolFormerData` names a file-editing tool and
//! reports `status = completed`. Prompts, replies and file reads are
//! [`ActivityPoint`]s. Neither goes back further than the history floor: the database is
//! rewritten on every use, so its age says nothing about the age of its rows. Usage comes from assistant bubbles' `tokenCount`, only
//! once the bubble is old enough that streaming has finished, because a usage ID that is
//! later re-sent with different counts is kept as a conflict rather than replaced.
//!
//! The schema was taken from public facts about these stores and has not yet been
//! checked against a real local database, so fields are matched tolerantly: an unknown
//! shape yields nothing rather than a guess. These are new runtimes, so edits stay local
//! dry-run evidence (`AdapterRuntime::emits_edit_heartbeats`). Bubble text, code blocks,
//! tool arguments other than a file path, and file contents are never kept.
//!
//! A bubble seldom says which folder its chat belongs to. Each window's
//! `workspaceStorage/<hash>/state.vscdb` lists its composers next to the `workspace.json`
//! naming the folder, so that is where the folder comes from.

use crate::ai::event::{opaque_file_event_id, AiConfidence, AiEditEvent, AiEventSource};
use crate::ai::normalize_identity_model;
use crate::ai::parser::{
    history_floor, keep_history_floor, ActivityPoint, ActivityPointKind, AiActivityParser,
    AiParseError, DiscoveryContext, DiscoveryResult, DiscoveryState, ParseBatch, ParseContext,
    ParseWarning, ParserCursor,
};
use crate::ai::patch::{count_content_lines, count_unified_diff_lines};
use crate::ai::path::{normalize_lexical, resolve_within_workspace};
use crate::ai::source::{SourceCheckpoint, SourceKind};
use crate::ai::sqlite_source::{open_read_only, SqliteReadOptions};
use crate::ai::usage::{AiUsageRecord, TokenSource};
use crate::ai::vscdb_kv::{max_bubble_rowid, read_bubbles, Bubble, BubbleRead};
use crate::ai::vscode_workspace::{file_uri_path, workspace_folder};
use crate::broker::BrokerChangeKind;
use chrono::{DateTime, Utc};
use rusqlite::types::ValueRef;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

const USER_BUBBLE: i64 = 1;
const ASSISTANT_BUBBLE: i64 = 2;
const READ_TOOLS: [&str; 2] = ["read_file", "read_file_v2"];
/// The folder lookup is a side question; it must leave the caller time to save the cursor.
const WORKSPACE_LOOKUP_LIMIT: Duration = Duration::from_millis(500);
const WINDOW_BUSY_TIMEOUT: Duration = Duration::from_millis(50);
const PATH_KEYS: [&str; 8] = [
    "relativeWorkspacePath",
    "targetFile",
    "target_file",
    "filePath",
    "file_path",
    "path",
    "effectiveUri",
    "uri",
];
/// Token counts of a bubble younger than this may still be streaming.
const USAGE_SETTLE_SECONDS: i64 = 120;
const EDIT_TOOLS: [&str; 7] = [
    "edit_file",
    "search_replace",
    "write",
    "create_file",
    "apply_patch",
    "delete_file",
    "multi_edit",
];

/// The model provider is not the editor: Cursor and Windsurf route to several model
/// vendors, so `provider` is left unset and the model name carries the identity.
pub struct CursorFamilyParser {
    agent: &'static str,
    editor_dirs: &'static [&'static str],
}

impl CursorFamilyParser {
    pub fn cursor() -> Self {
        Self {
            agent: "cursor",
            editor_dirs: &["Cursor"],
        }
    }

    pub fn windsurf() -> Self {
        Self {
            agent: "windsurf",
            editor_dirs: &["Windsurf", "Windsurf - Next"],
        }
    }

    /// `state.vscdb` candidates for this platform. An override may name the database
    /// file itself or a directory that contains it.
    fn databases(&self, context: &DiscoveryContext) -> Vec<PathBuf> {
        if let Some(path) = &context.config_override {
            return vec![if path.is_dir() {
                path.join("state.vscdb")
            } else {
                path.clone()
            }];
        }
        let home = &context.home_dir;
        self.editor_dirs
            .iter()
            .map(|editor| {
                let base = if cfg!(target_os = "macos") {
                    home.join("Library/Application Support")
                } else if cfg!(target_os = "windows") {
                    home.join("AppData/Roaming")
                } else {
                    home.join(".config")
                };
                base.join(editor)
                    .join("User")
                    .join("globalStorage")
                    .join("state.vscdb")
            })
            .collect()
    }

    fn read_options(context: &ParseContext) -> SqliteReadOptions {
        SqliteReadOptions {
            max_rows: context.max_batch_records,
            // Keep a share back for the folder lookup: a read that used everything
            // would advance past edits whose relative paths could not be resolved.
            time_budget: context.time_budget - WORKSPACE_LOOKUP_LIMIT.min(context.time_budget / 10),
            ..SqliteReadOptions::default()
        }
    }

    /// Bubbles past the saved position, read the same way for edits and points so that
    /// neither sees fewer rows than the other.
    fn read_pass(
        &self,
        context: &ParseContext,
        db: &Path,
        checkpoint: Option<&SourceCheckpoint>,
    ) -> Result<BubbleRead, AiParseError> {
        read_bubbles(db, checkpoint, &Self::read_options(context))
            .map_err(|error| AiParseError::Malformed(error.to_string()))
    }

    /// A finished file edit whose time and absolute path are both known. The folder is
    /// only used to resolve a relative path and to name the project, so the event ID
    /// stays the same whether or not it was found.
    fn edit_event(&self, bubble: &Bubble, folder: Option<&Path>) -> Option<AiEditEvent> {
        let (tool, name) = completed_tool(&bubble.value)?;
        if !is_edit_tool(&name) {
            return None;
        }
        // A missing time is not "now": a later re-read would move the edit.
        let occurred_at = created_at(&bubble.value)?;
        let params = json_field(tool, "params");
        let raw_args = json_field(tool, "rawArgs");
        let candidates: Vec<String> = [&params, &raw_args]
            .iter()
            .flat_map(|arguments| {
                PATH_KEYS
                    .iter()
                    .filter_map(|key| string_at(arguments, &[key]))
            })
            .collect();
        // Some tool calls name their file only in the code block they produced.
        let (raw_path, entity) = match candidates.first() {
            Some(raw) => (
                raw.clone(),
                resolve_path(&candidates, &bubble.value, folder)?,
            ),
            None => {
                let path = code_block_path(&bubble.value)?;
                (path.to_string_lossy().into_owned(), path)
            }
        };
        let project_root = folder
            .filter(|root| entity.starts_with(root))
            .map(Path::to_path_buf);
        let change_kind = if name.contains("create") {
            BrokerChangeKind::Create
        } else if name.contains("delete") {
            BrokerChangeKind::Delete
        } else {
            BrokerChangeKind::Modify
        };
        let (lines_added, lines_deleted) = line_counts(tool, &[&params, &raw_args], &change_kind);
        let operation = format!("{}:{}", bubble.composer_id, bubble.bubble_id);
        Some(AiEditEvent {
            event_id: opaque_file_event_id(&format!("{}-v1", self.agent), &operation, &raw_path),
            agent: self.agent.to_string(),
            provider: None,
            model: model(&bubble.value),
            session_id: Some(bubble.composer_id.clone()),
            turn_id: None,
            identity_message_id: Some(bubble.bubble_id.clone()),
            identity_status: None,
            identity_reason: None,
            identity_source: Some(AiEventSource::Transcript.as_str().to_string()),
            tool_event_id: string_at(tool, &["toolCallId", "tool_call_id"])
                .or_else(|| Some(bubble.bubble_id.clone())),
            producer_surface: None,
            occurred_at,
            entity,
            project_root,
            change_kind,
            previous_entity: None,
            lines_added,
            lines_deleted,
            input_tokens: None,
            output_tokens: None,
            source: AiEventSource::Transcript,
            confidence: AiConfidence::Verified,
        })
    }

    /// The prompt, reply and file read one bubble stands for. Only the fact and the time
    /// are kept: the text is looked at for emptiness and the read path not at all.
    fn bubble_points(&self, bubble: &Bubble, folder: Option<&Path>) -> Vec<ActivityPoint> {
        let Some(occurred_at) = bubble.value.get("createdAt").and_then(time_of) else {
            return Vec::new();
        };
        point_kinds(&bubble.value)
            .into_iter()
            .map(|kind| ActivityPoint {
                point_id: point_id(self.agent, bubble, kind),
                agent: self.agent.to_string(),
                kind,
                provider: None,
                model: model(&bubble.value),
                session_id: Some(bubble.composer_id.clone()),
                occurred_at,
                project_root: folder.map(Path::to_path_buf),
            })
            .collect()
    }

    fn usage_record(
        &self,
        bubble: &Bubble,
        now: DateTime<Utc>,
        floor: DateTime<Utc>,
    ) -> Option<AiUsageRecord> {
        if integer_at(&bubble.value, &["type"]) != Some(ASSISTANT_BUBBLE) {
            return None;
        }
        let created = created_at(&bubble.value)?;
        if created < floor || (now - created).num_seconds() < USAGE_SETTLE_SECONDS {
            return None;
        }
        let tokens = bubble
            .value
            .get("tokenCount")
            .or_else(|| bubble.value.get("usage"))?;
        let input = count_at(tokens, &["inputTokens", "input_tokens", "promptTokens"]);
        let output = count_at(
            tokens,
            &["outputTokens", "output_tokens", "completionTokens"],
        );
        // An all-zero count is a placeholder, not a measurement.
        if input.unwrap_or(0) == 0 && output.unwrap_or(0) == 0 {
            return None;
        }
        Some(AiUsageRecord {
            usage_event_id: format!("{}-usage-v1:{}", self.agent, bubble.bubble_id),
            ai_session_id: bubble.composer_id.clone(),
            collector_id: None,
            occurred_at: created,
            agent: self.agent.to_string(),
            provider: None,
            model: model(&bubble.value),
            prompt_count: 0,
            prompt_character_count: None,
            input_tokens: input.map(u64::from),
            output_tokens: output.map(u64::from),
            cache_read_tokens: None,
            cache_write_tokens: None,
            cache_write_1h_tokens: None,
            token_source: TokenSource::Transcript,
            project_hint: None,
        })
    }
}

fn checkpoint_of(cursor: Option<&ParserCursor>) -> Option<SourceCheckpoint> {
    cursor
        .and_then(|cursor| cursor.context.as_ref())
        .and_then(|context| context.source.clone())
}

impl AiActivityParser for CursorFamilyParser {
    fn id(&self) -> &'static str {
        self.agent
    }

    fn source_kind(&self) -> SourceKind {
        SourceKind::Sqlite
    }

    fn discover(&self, context: &DiscoveryContext) -> DiscoveryResult {
        let found = self.databases(context).into_iter().find(|db| db.is_file());
        DiscoveryResult {
            state: match found {
                Some(path) => DiscoveryState::TranscriptFound { path },
                None => DiscoveryState::NotInstalled,
            },
        }
    }

    fn discover_sources(&self, context: &DiscoveryContext) -> Vec<DiscoveryResult> {
        let found: Vec<DiscoveryResult> = self
            .databases(context)
            .into_iter()
            .filter(|db| db.is_file())
            .map(|path| DiscoveryResult {
                state: DiscoveryState::TranscriptFound { path },
            })
            .collect();
        if found.is_empty() {
            vec![DiscoveryResult {
                state: DiscoveryState::NotInstalled,
            }]
        } else {
            found
        }
    }

    fn parse_since(
        &self,
        context: &ParseContext,
        cursor: Option<&ParserCursor>,
    ) -> Result<ParseBatch, AiParseError> {
        let started = Instant::now();
        let cursor = cursor.ok_or_else(missing_cursor)?;
        let db = PathBuf::from(&cursor.source_path);
        let read = self.read_pass(context, &db, checkpoint_of(Some(cursor)).as_ref())?;
        let mut warnings = Vec::new();
        if read.locked {
            warnings.push(ParseWarning {
                record_id: None,
                message: format!("{} database was locked; skipped this pass", self.agent),
            });
        }
        let now = Utc::now();
        let floor = history_floor(Some(cursor), now);
        let recent: Vec<&Bubble> = read
            .bubbles
            .iter()
            .filter(|bubble| created_at(&bubble.value).is_some_and(|time| time >= floor))
            .collect();
        let folders = Folders::find(
            &db,
            recent.iter().copied().filter(|bubble| {
                completed_tool(&bubble.value).is_some_and(|(_, name)| is_edit_tool(&name))
            }),
            started + context.time_budget,
        );
        let events: Vec<AiEditEvent> = recent
            .iter()
            .filter_map(|bubble| self.edit_event(bubble, folders.of(bubble).as_deref()))
            .collect();
        let mut next_context = cursor.context.clone().unwrap_or_default();
        next_context.source = read.checkpoint;
        keep_history_floor(&mut next_context, cursor, now);
        Ok(ParseBatch {
            next_cursor: ParserCursor {
                source_path: cursor.source_path.clone(),
                file_identity: cursor.file_identity.clone(),
                byte_offset: 0,
                last_record_id: events
                    .last()
                    .map(|event| event.event_id.clone())
                    .or_else(|| cursor.last_record_id.clone()),
                last_record_time: events
                    .last()
                    .map(|event| event.occurred_at)
                    .or(cursor.last_record_time),
                context: Some(next_context),
            },
            events,
            warnings,
        })
    }

    fn parse_points(
        &self,
        context: &ParseContext,
        cursor: Option<&ParserCursor>,
    ) -> Result<Vec<ActivityPoint>, AiParseError> {
        let started = Instant::now();
        let cursor = cursor.ok_or_else(missing_cursor)?;
        let db = PathBuf::from(&cursor.source_path);
        // Without the fingerprint: if this read is cut short while the edit read is not,
        // the next pass must not take the database for unchanged.
        let checkpoint = checkpoint_of(Some(cursor)).map(without_fingerprint);
        let read = self.read_pass(context, &db, checkpoint.as_ref())?;
        let floor = history_floor(Some(cursor), Utc::now());
        let recent: Vec<&Bubble> = read
            .bubbles
            .iter()
            .filter(|bubble| {
                bubble
                    .value
                    .get("createdAt")
                    .and_then(time_of)
                    .is_some_and(|time| time >= floor)
                    && !point_kinds(&bubble.value).is_empty()
            })
            .collect();
        let folders = Folders::find(&db, recent.iter().copied(), started + context.time_budget);
        Ok(recent
            .iter()
            .flat_map(|bubble| self.bubble_points(bubble, folders.of(bubble).as_deref()))
            .collect())
    }

    fn parse_usage(
        &self,
        source: &Path,
        cursor: Option<&ParserCursor>,
    ) -> std::io::Result<Vec<AiUsageRecord>> {
        self.parse_usage_within(source, cursor, SqliteReadOptions::default().time_budget)
    }

    fn parse_usage_within(
        &self,
        source: &Path,
        cursor: Option<&ParserCursor>,
        budget: std::time::Duration,
    ) -> std::io::Result<Vec<AiUsageRecord>> {
        // The edit pass may already have stored this fingerprint, and a bubble skipped by
        // the settle rule must be read again even when the database has not changed, so
        // usage re-reads the rescan window without it; the history floor keeps old rows out.
        let defaults = SqliteReadOptions::default();
        let options = SqliteReadOptions {
            time_budget: budget.min(defaults.time_budget),
            ..defaults
        };
        let checkpoint = checkpoint_of(cursor).map(without_fingerprint);
        let read =
            read_bubbles(source, checkpoint.as_ref(), &options).map_err(std::io::Error::other)?;
        let now = Utc::now();
        let floor = history_floor(cursor, now);
        Ok(read
            .bubbles
            .iter()
            .filter_map(|bubble| self.usage_record(bubble, now, floor))
            .collect())
    }

    /// A byte offset means nothing for a database; the checkpoint carries the position.
    fn cursor_is_reusable(&self, _cursor: &ParserCursor, _source_len: u64) -> bool {
        true
    }

    fn seed_at_head(&self, cursor: &ParserCursor, _source_len: u64) -> ParserCursor {
        let mut seeded = cursor.clone();
        let head = max_bubble_rowid(
            Path::new(&cursor.source_path),
            &SqliteReadOptions::default(),
        )
        .unwrap_or(0);
        let mut context = seeded.context.clone().unwrap_or_default();
        context.source = Some(SourceCheckpoint::Sqlite {
            last_rowid: head,
            fingerprint: None,
        });
        context.history_floor_ms = Some(Utc::now().timestamp_millis());
        seeded.context = Some(context);
        seeded
    }
}

fn missing_cursor() -> AiParseError {
    AiParseError::NotFound {
        path: "<no cursor: call discover() first and seed a cursor from its path>".to_string(),
    }
}

fn without_fingerprint(checkpoint: SourceCheckpoint) -> SourceCheckpoint {
    match checkpoint {
        SourceCheckpoint::Sqlite { last_rowid, .. } => SourceCheckpoint::Sqlite {
            last_rowid,
            fingerprint: None,
        },
        other => other,
    }
}

/// The tool call of an assistant bubble that has finished, with its lowercased name.
fn completed_tool(bubble: &Value) -> Option<(&Value, String)> {
    if integer_at(bubble, &["type"]) != Some(ASSISTANT_BUBBLE) {
        return None;
    }
    let tool = bubble.get("toolFormerData")?;
    let name = string_at(tool, &["name", "tool"])?.to_ascii_lowercase();
    (string_at(tool, &["status"]).as_deref() == Some("completed")).then_some((tool, name))
}

fn is_edit_tool(name: &str) -> bool {
    EDIT_TOOLS.iter().any(|edit| name.contains(edit)) && !name.contains("read")
}

fn point_kinds(bubble: &Value) -> Vec<ActivityPointKind> {
    let mut kinds = Vec::new();
    if string_at(bubble, &["text"]).is_some() {
        match integer_at(bubble, &["type"]) {
            Some(USER_BUBBLE) => kinds.push(ActivityPointKind::Prompt),
            Some(ASSISTANT_BUBBLE) => kinds.push(ActivityPointKind::Reply),
            _ => {}
        }
    }
    if completed_tool(bubble).is_some_and(|(_, name)| READ_TOOLS.contains(&name.as_str())) {
        kinds.push(ActivityPointKind::FileRead);
    }
    kinds
}

fn point_id(agent: &str, bubble: &Bubble, kind: ActivityPointKind) -> String {
    let kind = match kind {
        ActivityPointKind::Prompt => "prompt",
        ActivityPointKind::Reply => "reply",
        ActivityPointKind::FileRead => "file_read",
    };
    let mut hasher = Sha256::new();
    for part in [&bubble.composer_id, &bubble.bubble_id, kind] {
        hasher.update(part.as_bytes());
        hasher.update([0]);
    }
    let digest: String = hasher
        .finalize()
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{agent}-point-v1-{digest}")
}

/// A field that is either JSON or JSON encoded in a string; `Null` otherwise.
fn json_field(value: &Value, key: &str) -> Value {
    match value.get(key) {
        Some(Value::String(text)) => serde_json::from_str(text).unwrap_or(Value::Null),
        Some(other) => other.clone(),
        None => Value::Null,
    }
}

/// `text` as a local absolute path, when it is one already.
fn absolute_path(text: &str) -> Option<PathBuf> {
    let path = if text.starts_with("file://") {
        file_uri_path(text)?
    } else if text.contains("://") {
        return None;
    } else {
        PathBuf::from(text)
    };
    path.is_absolute().then(|| normalize_lexical(&path))
}

/// The local path of an editor URI object. Remote schemes are not local files.
fn uri_path(uri: &Value) -> Option<PathBuf> {
    if let Some(text) = uri.as_str() {
        return absolute_path(text);
    }
    if string_at(uri, &["scheme"]).is_some_and(|scheme| scheme != "file") {
        return None;
    }
    ["_fsPath", "fsPath", "path", "external"]
        .iter()
        .find_map(|key| string_at(uri, &[key]).and_then(|text| absolute_path(&text)))
}

fn code_block_path(bubble: &Value) -> Option<PathBuf> {
    uri_path(bubble.get("codeBlocks")?.get(0)?.get("uri")?)
}

/// The absolute file an edit touched: as written, else the matching code block URI, else
/// inside the chat's folder. Anything else is unknown.
fn resolve_path(candidates: &[String], bubble: &Value, folder: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = candidates.iter().find_map(|text| absolute_path(text)) {
        return Some(path);
    }
    let raw = candidates.first()?;
    if raw.contains("://") {
        return None;
    }
    let written = Path::new(raw);
    let climbs = written
        .components()
        .any(|part| part == Component::ParentDir);
    // Only for comparing: this drops a leading `..`, so it is never joined to a folder.
    let relative = normalize_lexical(written);
    if relative.as_os_str().is_empty() {
        return None;
    }
    let from_block = code_block_path(bubble).filter(|path| !climbs && path.ends_with(&relative));
    from_block.or_else(|| resolve_within_workspace(folder?, written).ok())
}

/// The one local folder a bubble names itself, if it names exactly one.
fn bubble_folder(bubble: &Value) -> Option<PathBuf> {
    if let Some(uris) = bubble.get("workspaceUris").and_then(Value::as_array) {
        if let [uri] = uris.as_slice() {
            return uri_path(uri);
        }
        if !uris.is_empty() {
            return None;
        }
    }
    ["workspaceFolder", "workspaceUri"]
        .iter()
        .find_map(|key| bubble.get(*key).and_then(uri_path))
}

/// Chat folders for one pass.
struct Folders(HashMap<String, PathBuf>);

impl Folders {
    /// Look up the composers of those bubbles that do not name a folder themselves.
    fn find<'a>(db: &Path, bubbles: impl Iterator<Item = &'a Bubble>, deadline: Instant) -> Self {
        let wanted: HashSet<&str> = bubbles
            .filter(|bubble| bubble_folder(&bubble.value).is_none())
            .map(|bubble| bubble.composer_id.as_str())
            .collect();
        let deadline = deadline.min(Instant::now() + WORKSPACE_LOOKUP_LIMIT);
        Self(composer_folders(db, &wanted, deadline).unwrap_or_default())
    }

    fn of(&self, bubble: &Bubble) -> Option<PathBuf> {
        bubble_folder(&bubble.value).or_else(|| self.0.get(&bubble.composer_id).cloned())
    }
}

/// The folder of each wanted composer, from the window databases beside `globalStorage`.
/// A composer listed by windows that disagree is left out. `None` when the deadline cut
/// the scan short: an unvisited window could disagree with what was found.
fn composer_folders(
    db: &Path,
    wanted: &HashSet<&str>,
    deadline: Instant,
) -> Option<HashMap<String, PathBuf>> {
    if wanted.is_empty() {
        return None;
    }
    let global = db
        .parent()
        .filter(|dir| dir.file_name().is_some_and(|name| name == "globalStorage"))?;
    let windows = std::fs::read_dir(global.parent()?.join("workspaceStorage")).ok()?;
    let mut seen: HashMap<String, Option<PathBuf>> = HashMap::new();
    for window in windows.flatten() {
        if Instant::now() >= deadline {
            return None;
        }
        let dir = window.path();
        // A window without `workspace.json` has no folder to disagree about. One whose
        // folder is remote or multi-root does: it is not any local folder.
        if !dir.join("workspace.json").is_file() {
            continue;
        }
        let folder = workspace_folder(&dir).filter(|folder| folder.is_absolute());
        for composer in window_composers(&dir.join("state.vscdb")) {
            if !wanted.contains(composer.as_str()) {
                continue;
            }
            let folder = folder.as_deref().map(normalize_lexical);
            seen.entry(composer)
                .and_modify(|known| {
                    if *known != folder {
                        *known = None;
                    }
                })
                .or_insert(folder);
        }
    }
    Some(
        seen.into_iter()
            .filter_map(|(composer, folder)| Some((composer, folder?)))
            .collect(),
    )
}

/// The composer IDs a window database lists. Only the IDs leave this function; the same
/// entry also holds chat titles.
fn window_composers(db: &Path) -> Vec<String> {
    let read = || -> rusqlite::Result<Option<Value>> {
        open_read_only(db, WINDOW_BUSY_TIMEOUT)?.query_row(
            "SELECT value FROM ItemTable WHERE key = 'composer.composerData'",
            [],
            |row| {
                Ok(match row.get_ref(0)? {
                    ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
                        serde_json::from_slice(bytes).ok()
                    }
                    _ => None,
                })
            },
        )
    };
    read()
        .ok()
        .flatten()
        .and_then(|data| {
            Some(
                data.get("allComposers")?
                    .as_array()?
                    .iter()
                    .filter_map(|composer| string_at(composer, &["composerId"]))
                    .collect(),
            )
        })
        .unwrap_or_default()
}

/// Reported counts win. Without them only a unified diff, or the whole content of a new
/// file, says how many lines changed; other edit content may be a fragment.
fn line_counts(
    tool: &Value,
    arguments: &[&Value],
    change_kind: &BrokerChangeKind,
) -> (Option<u32>, Option<u32>) {
    let result = json_field(tool, "result");
    let added = count_at(&result, &["linesAdded", "lines_added", "addedLines"]);
    let deleted = count_at(&result, &["linesRemoved", "lines_removed", "removedLines"]);
    if added.is_some() || deleted.is_some() {
        return (added, deleted);
    }
    let diff_keys = [
        "diff",
        "unifiedDiff",
        "unified_diff",
        "diffString",
        "streamingContent",
    ];
    let diff = [tool.get("result"), Some(&result)]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .chain(
            std::iter::once(&result)
                .chain(arguments.iter().copied())
                .chain(std::iter::once(tool))
                .flat_map(|source| {
                    diff_keys
                        .iter()
                        .filter_map(|key| source.get(*key).and_then(Value::as_str))
                }),
        )
        .find(|text| is_unified_diff(text));
    if let Some(diff) = diff {
        let delta = count_unified_diff_lines(diff);
        return (Some(delta.added), Some(delta.deleted));
    }
    if *change_kind == BrokerChangeKind::Create {
        let content = arguments.iter().find_map(|source| {
            [
                "content",
                "contents",
                "fileContent",
                "streamingContent",
                "code_edit",
            ]
            .iter()
            .find_map(|key| source.get(*key).and_then(Value::as_str))
        });
        return (content.map(count_content_lines), None);
    }
    (None, None)
}

/// A single-file unified diff. Source text that merely contains `@@` or `---` is not one.
fn is_unified_diff(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().collect();
    let file_headers = lines
        .windows(2)
        .filter(|pair| pair[0].starts_with("--- ") && pair[1].starts_with("+++ "))
        .count();
    let starts = ["diff --git ", "--- ", "@@ -"];
    starts.iter().any(|start| text.starts_with(start))
        && lines.iter().any(|line| line.starts_with("@@ -"))
        && file_headers <= 1
        && lines
            .iter()
            .filter(|line| line.starts_with("diff --git "))
            .count()
            <= 1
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

fn integer_at(value: &Value, keys: &[&str]) -> Option<i64> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_i64))
}

fn count_at(value: &Value, keys: &[&str]) -> Option<u32> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_u64))
        .and_then(|count| u32::try_from(count).ok())
}

fn model(bubble: &Value) -> Option<String> {
    string_at(bubble, &["model", "modelName", "usedModel"])
        .or_else(|| {
            bubble
                .get("modelInfo")
                .and_then(|info| string_at(info, &["modelName", "model"]))
        })
        .and_then(|name| normalize_identity_model(Some(&name)))
}

fn created_at(bubble: &Value) -> Option<DateTime<Utc>> {
    bubble
        .get("createdAt")
        .or_else(|| bubble.get("timestamp"))
        .and_then(time_of)
}

fn time_of(raw: &Value) -> Option<DateTime<Utc>> {
    if let Some(text) = raw.as_str() {
        return DateTime::parse_from_rfc3339(text)
            .ok()
            .map(|time| time.with_timezone(&Utc));
    }
    raw.as_i64()
        .and_then(DateTime::<Utc>::from_timestamp_millis)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::vscdb_kv::test_db;
    use serde_json::json;

    const SECRET: &str = "SECRET-MARKER-c0de";

    /// An editor's `User` directory with a global database and per-window storage.
    struct Editor {
        user: PathBuf,
        db: PathBuf,
        connection: rusqlite::Connection,
    }

    fn editor(name: &str) -> Editor {
        let user = test_db::path(name).parent().unwrap().join("User");
        std::fs::create_dir_all(user.join("globalStorage")).unwrap();
        let db = user.join("globalStorage/state.vscdb");
        let connection = test_db::create(&db);
        Editor {
            user,
            db,
            connection,
        }
    }

    impl Editor {
        fn put(&self, key: &str, value: &Value) {
            test_db::put(&self.connection, key, value);
        }

        /// A window with `folder` open, listing `composers`.
        fn window(&self, hash: &str, folder: &str, composers: &[&str]) {
            let dir = self.user.join("workspaceStorage").join(hash);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("workspace.json"),
                json!({ "folder": folder }).to_string(),
            )
            .unwrap();
            let all: Vec<Value> = composers
                .iter()
                .map(|id| json!({"composerId": id, "name": SECRET}))
                .collect();
            let connection = rusqlite::Connection::open(dir.join("state.vscdb")).unwrap();
            connection
                .execute_batch("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB);")
                .unwrap();
            connection
                .execute(
                    "INSERT INTO ItemTable VALUES ('composer.composerData', ?1)",
                    [json!({ "allComposers": all }).to_string()],
                )
                .unwrap();
        }

        fn parse(&self) -> ParseBatch {
            parse(&CursorFamilyParser::cursor(), &cursor_for(&self.db, None))
        }

        fn points(&self) -> Vec<ActivityPoint> {
            points(&CursorFamilyParser::cursor(), &cursor_for(&self.db, None))
        }
    }

    fn points(parser: &CursorFamilyParser, cursor: &ParserCursor) -> Vec<ActivityPoint> {
        parser
            .parse_points(&ParseContext::default(), Some(cursor))
            .unwrap()
    }

    fn ago(hours: i64) -> String {
        (Utc::now() - chrono::Duration::hours(hours)).to_rfc3339()
    }

    fn message(kind: i64, text: &str) -> Value {
        json!({"type": kind, "createdAt": ago(1), "text": text})
    }

    fn tool_bubble(tool: Value) -> Value {
        json!({"type": 2, "createdAt": ago(1), "toolFormerData": tool})
    }

    fn done(name: &str, params: Value) -> Value {
        tool_bubble(json!({"name": name, "status": "completed", "params": params.to_string()}))
    }

    fn edit_bubble(status: &str, name: &str, path: &str) -> Value {
        json!({
            "type": 2,
            "createdAt": (Utc::now() - chrono::Duration::hours(1)).to_rfc3339(),
            "text": format!("assistant says {SECRET}"),
            "codeBlocks": [{"content": SECRET}],
            "modelInfo": {"modelName": "claude-sonnet-4"},
            "toolFormerData": {
                "name": name,
                "status": status,
                "toolCallId": "tc-1",
                "params": json!({"relativeWorkspacePath": path, "code": SECRET}).to_string(),
                "result": {"linesAdded": 4, "linesRemoved": 2}
            }
        })
    }

    fn cursor_for(db: &Path, context: Option<crate::ai::ParserContext>) -> ParserCursor {
        ParserCursor {
            source_path: db.to_string_lossy().into_owned(),
            file_identity: None,
            byte_offset: 0,
            last_record_id: None,
            last_record_time: None,
            context,
        }
    }

    fn parse(parser: &CursorFamilyParser, cursor: &ParserCursor) -> ParseBatch {
        parser
            .parse_since(&ParseContext::default(), Some(cursor))
            .unwrap()
    }

    #[test]
    fn completed_file_edits_are_events_and_others_are_not() {
        let db = test_db::path("edits");
        let connection = test_db::create(&db);
        test_db::put(
            &connection,
            "bubbleId:c1:b1",
            &json!({"type": 1, "text": SECRET}),
        );
        test_db::put(
            &connection,
            "bubbleId:c1:b2",
            &edit_bubble("completed", "edit_file", "/w/app/src/app.ts"),
        );
        test_db::put(
            &connection,
            "bubbleId:c1:b3",
            &edit_bubble("pending", "edit_file", "/w/app/src/wait.ts"),
        );
        test_db::put(
            &connection,
            "bubbleId:c1:b4",
            &edit_bubble("completed", "read_file", "/w/app/src/app.ts"),
        );
        test_db::put(
            &connection,
            "bubbleId:c1:b5",
            &edit_bubble("completed", "create_file", "/w/app/src/new.ts"),
        );
        let batch = parse(&CursorFamilyParser::cursor(), &cursor_for(&db, None));
        let entities: Vec<&Path> = batch
            .events
            .iter()
            .map(|event| event.entity.as_path())
            .collect();
        assert_eq!(
            entities,
            vec![
                Path::new("/w/app/src/app.ts"),
                Path::new("/w/app/src/new.ts")
            ]
        );
        let edit = &batch.events[0];
        assert_eq!(edit.agent, "cursor");
        assert_eq!(edit.session_id.as_deref(), Some("c1"));
        assert_eq!((edit.lines_added, edit.lines_deleted), (Some(4), Some(2)));
        assert_eq!(batch.events[1].change_kind, BrokerChangeKind::Create);
    }

    #[test]
    fn a_tool_call_completed_later_is_found_with_the_same_event_id() {
        let db = test_db::path("later");
        let connection = test_db::create(&db);
        test_db::put(
            &connection,
            "bubbleId:c1:b1",
            &edit_bubble("pending", "edit_file", "/w/app/src/app.ts"),
        );
        let parser = CursorFamilyParser::cursor();
        let first = parse(&parser, &cursor_for(&db, None));
        assert!(first.events.is_empty());
        test_db::update(
            &connection,
            "bubbleId:c1:b1",
            &edit_bubble("completed", "edit_file", "/w/app/src/app.ts"),
        );
        let second = parse(&parser, &first.next_cursor);
        assert_eq!(second.events.len(), 1);
        // A third pass after another change re-reads the window; the ID is stable.
        test_db::put(&connection, "bubbleId:c1:b2", &json!({"type": 1}));
        let third = parse(&parser, &second.next_cursor);
        assert_eq!(third.events[0].event_id, second.events[0].event_id);
    }

    #[test]
    fn windsurf_reads_the_same_schema_under_its_own_id() {
        let db = test_db::path("windsurf");
        let connection = test_db::create(&db);
        test_db::put(
            &connection,
            "bubbleId:c9:b1",
            &edit_bubble("completed", "edit_file", "/abs/x.rs"),
        );
        let batch = parse(&CursorFamilyParser::windsurf(), &cursor_for(&db, None));
        assert_eq!(batch.events[0].agent, "windsurf");
        assert_eq!(batch.events[0].entity, Path::new("/abs/x.rs"));
    }

    #[test]
    fn usage_comes_from_settled_assistant_bubbles_only() {
        let db = test_db::path("usage");
        let connection = test_db::create(&db);
        let mut settled = edit_bubble("completed", "edit_file", "a.rs");
        settled["tokenCount"] = json!({"inputTokens": 900, "outputTokens": 120});
        test_db::put(&connection, "bubbleId:c1:b1", &settled);
        let mut fresh = settled.clone();
        fresh["createdAt"] = json!(Utc::now().to_rfc3339());
        test_db::put(&connection, "bubbleId:c1:b2", &fresh);
        let mut placeholder = settled.clone();
        placeholder["tokenCount"] = json!({"inputTokens": 0, "outputTokens": 0});
        test_db::put(&connection, "bubbleId:c1:b3", &placeholder);
        let records = CursorFamilyParser::cursor().parse_usage(&db, None).unwrap();
        assert_eq!(records.len(), 1);
        let usage = &records[0];
        assert_eq!(usage.usage_event_id, "cursor-usage-v1:b1");
        assert_eq!(
            (usage.input_tokens, usage.output_tokens),
            (Some(900), Some(120))
        );
        assert_eq!(usage.ai_session_id, "c1");
        usage.validate().unwrap();
    }

    #[test]
    fn usage_older_than_the_history_floor_is_not_reported() {
        let db = test_db::path("floor");
        let connection = test_db::create(&db);
        let mut old = edit_bubble("completed", "edit_file", "a.rs");
        old["tokenCount"] = json!({"inputTokens": 5, "outputTokens": 5});
        old["createdAt"] = json!((Utc::now() - chrono::Duration::days(3)).to_rfc3339());
        test_db::put(&connection, "bubbleId:c1:b1", &old);
        let parser = CursorFamilyParser::cursor();
        assert!(parser.parse_usage(&db, None).unwrap().is_empty());
        let mut recent = old.clone();
        recent["createdAt"] = json!((Utc::now() - chrono::Duration::hours(1)).to_rfc3339());
        test_db::put(&connection, "bubbleId:c1:b2", &recent);
        let seeded = parser.seed_at_head(&cursor_for(&db, None), 0);
        assert!(parser.parse_usage(&db, Some(&seeded)).unwrap().is_empty());
        assert_eq!(parser.parse_usage(&db, None).unwrap().len(), 1);
    }

    #[test]
    fn usage_is_read_again_when_the_database_has_not_changed() {
        let db = test_db::path("unchanged");
        let connection = test_db::create(&db);
        let mut settled = edit_bubble("completed", "edit_file", "a.rs");
        settled["tokenCount"] = json!({"inputTokens": 40, "outputTokens": 8});
        test_db::put(&connection, "bubbleId:c1:b1", &settled);
        let parser = CursorFamilyParser::cursor();
        let batch = parse(&parser, &cursor_for(&db, None));
        let after_edit_pass = batch.next_cursor;
        assert!(matches!(
            after_edit_pass
                .context
                .as_ref()
                .and_then(|context| context.source.as_ref()),
            Some(SourceCheckpoint::Sqlite {
                fingerprint: Some(_),
                ..
            })
        ));
        let records = parser.parse_usage(&db, Some(&after_edit_pass)).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].usage_event_id, "cursor-usage-v1:b1");
    }

    #[test]
    fn first_discovery_seeds_past_existing_history() {
        let db = test_db::path("seed");
        let connection = test_db::create(&db);
        test_db::put(
            &connection,
            "bubbleId:c1:b1",
            &edit_bubble("completed", "edit_file", "a.rs"),
        );
        let parser = CursorFamilyParser::cursor();
        let seeded = parser.seed_at_head(&cursor_for(&db, None), 0);
        assert_eq!(
            seeded.context.as_ref().unwrap().source,
            Some(SourceCheckpoint::Sqlite {
                last_rowid: 1,
                fingerprint: None
            })
        );
        assert!(parser.cursor_is_reusable(&seeded, 0));
    }

    #[test]
    fn no_text_code_or_arguments_leave_the_parser() {
        let db = test_db::path("privacy");
        let connection = test_db::create(&db);
        let mut bubble = edit_bubble("completed", "edit_file", "/w/app/src/app.ts");
        bubble["tokenCount"] = json!({"inputTokens": 1, "outputTokens": 1});
        test_db::put(&connection, "bubbleId:c1:b1", &bubble);
        let parser = CursorFamilyParser::cursor();
        let batch = parse(&parser, &cursor_for(&db, None));
        let rendered = format!(
            "{:?}{:?}{:?}",
            batch.events,
            batch.next_cursor,
            parser.parse_usage(&db, None).unwrap()
        );
        assert!(!rendered.contains(SECRET));
    }

    #[test]
    fn discovery_reports_a_missing_editor_as_not_installed() {
        let db = test_db::path("discover");
        drop(test_db::create(&db));
        let found = DiscoveryContext {
            home_dir: PathBuf::from("/nonexistent"),
            config_override: Some(db.parent().unwrap().to_path_buf()),
        };
        assert_eq!(
            CursorFamilyParser::cursor().discover(&found).state,
            DiscoveryState::TranscriptFound { path: db.clone() }
        );
        let missing = DiscoveryContext {
            home_dir: PathBuf::from("/nonexistent"),
            config_override: None,
        };
        assert_eq!(
            CursorFamilyParser::windsurf().discover(&missing).state,
            DiscoveryState::NotInstalled
        );
    }

    #[test]
    fn messages_and_completed_reads_are_points() {
        let editor = editor("points");
        editor.put("bubbleId:c1:u", &message(1, SECRET));
        editor.put("bubbleId:c1:a", &message(2, SECRET));
        editor.put("bubbleId:c1:blank", &message(1, "  \n "));
        editor.put(
            "bubbleId:c1:r1",
            &done("read_file", json!({"targetFile": SECRET})),
        );
        let mut both = done("read_file_v2", json!({}));
        both["text"] = json!(SECRET);
        editor.put("bubbleId:c1:r2", &both);
        editor.put(
            "bubbleId:c1:r3",
            &tool_bubble(json!({"name": "read_file", "status": "loading"})),
        );
        editor.put("bubbleId:c1:other", &done("read_lints", json!({})));
        let mut timeless = message(1, SECRET);
        timeless.as_object_mut().unwrap().remove("createdAt");
        timeless["timestamp"] = json!(ago(1));
        editor.put("bubbleId:c1:t", &timeless);
        let found = editor.points();
        let kinds: Vec<ActivityPointKind> = found.iter().map(|point| point.kind).collect();
        use ActivityPointKind::{FileRead, Prompt, Reply};
        assert_eq!(kinds, vec![Prompt, Reply, FileRead, Reply, FileRead]);
        let ids: HashSet<&str> = found.iter().map(|point| point.point_id.as_str()).collect();
        assert_eq!(ids.len(), found.len());
        for point in &found {
            assert!(crate::ai::is_safe_event_id(&point.point_id));
            assert!(point.point_id.starts_with("cursor-point-v1-"));
            assert_eq!(point.session_id.as_deref(), Some("c1"));
            assert_eq!(point.project_root, None);
        }
        assert!(!format!("{found:?}").contains(SECRET));
    }

    #[test]
    fn point_ids_survive_a_second_pass_and_an_update_in_place() {
        let editor = editor("point-ids");
        let mut reply = message(2, "half");
        editor.put("bubbleId:c1:a", &reply);
        let parser = CursorFamilyParser::cursor();
        let cursor = cursor_for(&editor.db, None);
        let first = points(&parser, &cursor);
        let next = parse(&parser, &cursor).next_cursor;
        reply["text"] = json!("the whole reply");
        test_db::update(&editor.connection, "bubbleId:c1:a", &reply);
        let second = points(&parser, &next);
        assert_eq!(first.len(), 1);
        assert_eq!(first, second);
    }

    #[test]
    fn the_read_leaves_time_for_the_folder_lookup() {
        for seconds in [1, 5, 60] {
            let context = ParseContext {
                time_budget: Duration::from_secs(seconds),
                ..ParseContext::default()
            };
            let read = CursorFamilyParser::read_options(&context).time_budget;
            assert!(read < context.time_budget);
            assert!(context.time_budget - read <= WORKSPACE_LOOKUP_LIMIT);
        }
    }

    #[test]
    fn nothing_older_than_the_floor_is_reported_across_batches() {
        let editor = editor("floor-batches");
        let mut old = done("edit_file", json!({"targetFile": "/w/app/old.rs"}));
        old["createdAt"] = json!(ago(72));
        old["text"] = json!("old");
        editor.connection.execute_batch("BEGIN").unwrap();
        for index in 0..1500 {
            editor.put(&format!("bubbleId:c1:old{index}"), &old);
        }
        let mut new = done("edit_file", json!({"targetFile": "/w/app/new.rs"}));
        new["text"] = json!("new");
        editor.put("bubbleId:c1:new", &new);
        editor.connection.execute_batch("COMMIT").unwrap();
        let parser = CursorFamilyParser::cursor();
        let context = ParseContext {
            max_batch_records: 600,
            time_budget: Duration::from_secs(60),
            ..ParseContext::default()
        };
        let mut cursor = cursor_for(&editor.db, None);
        let (mut events, mut found, mut floors) = (Vec::new(), Vec::new(), HashSet::new());
        for _ in 0..20 {
            found.extend(parser.parse_points(&context, Some(&cursor)).unwrap());
            let batch = parser.parse_since(&context, Some(&cursor)).unwrap();
            events.extend(batch.events);
            cursor = batch.next_cursor;
            floors.insert(cursor.context.as_ref().unwrap().history_floor_ms);
        }
        assert!(!events.is_empty());
        assert!(events
            .iter()
            .all(|event| event.entity == Path::new("/w/app/new.rs")));
        let ids: HashSet<String> = found.into_iter().map(|point| point.point_id).collect();
        assert_eq!(ids.len(), 1);
        assert_eq!(floors.len(), 1);
    }

    #[test]
    fn a_seeded_old_database_reports_only_what_comes_later() {
        let editor = editor("seeded");
        let mut before = done("edit_file", json!({"targetFile": "/w/app/before.rs"}));
        before["text"] = json!("before");
        editor.put("bubbleId:c1:b1", &before);
        let parser = CursorFamilyParser::cursor();
        let seeded = parser.seed_at_head(&cursor_for(&editor.db, None), 0);
        assert!(parse(&parser, &seeded).events.is_empty());
        assert!(points(&parser, &seeded).is_empty());
        let mut after = done("edit_file", json!({"targetFile": "/w/app/after.rs"}));
        after["createdAt"] = json!((Utc::now() + chrono::Duration::seconds(1)).to_rfc3339());
        after["text"] = json!("after");
        editor.put("bubbleId:c1:b2", &after);
        let batch = parse(&parser, &seeded);
        assert_eq!(batch.events.len(), 1);
        assert_eq!(batch.events[0].entity, Path::new("/w/app/after.rs"));
        assert_eq!(points(&parser, &seeded).len(), 1);
    }

    #[test]
    fn an_edit_without_a_time_yields_nothing() {
        let editor = editor("timeless");
        let mut bubble = done("edit_file", json!({"targetFile": "/w/app/a.rs"}));
        bubble.as_object_mut().unwrap().remove("createdAt");
        editor.put("bubbleId:c1:b1", &bubble);
        assert!(editor.parse().events.is_empty());
    }

    /// The single edit, if any, of a bubble in composer `c1`, whose folder is `/w/app`.
    fn one_edit(bubble: Value) -> Option<AiEditEvent> {
        let editor = editor("one-edit");
        editor.window("h1", "file:///w/app", &["c1"]);
        editor.put("bubbleId:c1:b1", &bubble);
        editor.parse().events.pop()
    }

    #[test]
    fn paths_are_made_absolute_or_the_edit_is_dropped() {
        let relative = |path: &str| done("edit_file", json!({"relativeWorkspacePath": path}));
        let with_block = |path: &str, uri: Value| {
            let mut bubble = relative(path);
            bubble["codeBlocks"] = json!([{ "uri": uri }]);
            bubble
        };
        let mut from_raw_args = relative("src/a.rs");
        from_raw_args["toolFormerData"]["rawArgs"] =
            json!(json!({"target_file": "/w/app/src/a.rs"}).to_string());
        let inside = Some("/w/app");
        let cases = [
            (relative("/w/app/src/a.rs"), "/w/app/src/a.rs", inside),
            (
                relative("file:///w/app/my%20a.rs"),
                "/w/app/my a.rs",
                inside,
            ),
            (from_raw_args, "/w/app/src/a.rs", inside),
            (relative("./src/a.rs"), "/w/app/src/a.rs", inside),
            (
                with_block("src/a.rs", json!({"_fsPath": "/w/lib/src/a.rs"})),
                "/w/lib/src/a.rs",
                None,
            ),
            (
                with_block("src/a.rs", json!({"external": "file:///w/lib/src/a.rs"})),
                "/w/lib/src/a.rs",
                None,
            ),
            (
                with_block("src/a.rs", json!({"fsPath": "/w/lib/other-src/a.rs"})),
                "/w/app/src/a.rs",
                inside,
            ),
            (
                with_block(
                    "src/a.rs",
                    json!({"scheme": "vscode-remote", "path": "/srv/src/a.rs"}),
                ),
                "/w/app/src/a.rs",
                inside,
            ),
            (relative("/w/app/../other/a.rs"), "/w/other/a.rs", None),
            // The tool call itself names no file; its code block does.
            (
                with_block("", json!({"_fsPath": "/w/app/src/b.rs"})),
                "/w/app/src/b.rs",
                inside,
            ),
        ];
        for (bubble, entity, root) in cases {
            let event = one_edit(bubble).unwrap_or_else(|| panic!("no edit for {entity}"));
            assert_eq!(event.entity, Path::new(entity));
            assert_eq!(
                event.project_root.as_deref(),
                root.map(Path::new),
                "{entity}"
            );
        }
        for path in [
            "../other/a.rs",
            "./../a.rs",
            "src/../../a.rs",
            "../../a.rs",
            "vscode-remote://box/a.rs",
            ".",
        ] {
            assert!(one_edit(relative(path)).is_none(), "{path}");
        }
        for uri in [json!({"_fsPath": "src/a.rs"}), json!({}), Value::Null] {
            assert!(one_edit(with_block("", uri.clone())).is_none(), "{uri}");
        }
        // No window lists the composer, so a relative path cannot be resolved.
        let editor = editor("unresolved");
        editor.put("bubbleId:c1:b1", &relative("src/a.rs"));
        assert!(editor.parse().events.is_empty());
    }

    #[test]
    fn the_folder_comes_from_the_window_that_lists_the_composer() {
        let editor = editor("folders");
        editor.window(
            "h1",
            "file:///w/one",
            &["mine", "shared", "remote-too", "twice"],
        );
        editor.window("h2", "file:///w/two", &["shared"]);
        editor.window("h3", "vscode-remote://box/srv", &["remote-too"]);
        editor.window("h4", "file:///w/one", &["twice"]);
        std::fs::create_dir_all(editor.user.join("workspaceStorage/empty")).unwrap();
        for composer in ["mine", "shared", "remote-too", "twice", "unlisted"] {
            editor.put(&format!("bubbleId:{composer}:u"), &message(1, "hello"));
        }
        let mut own = message(1, "hello");
        own["workspaceUris"] = json!(["file:///w/own"]);
        editor.put("bubbleId:shared:own", &own);
        let found = editor.points();
        let roots: Vec<Option<&Path>> = found
            .iter()
            .map(|point| point.project_root.as_deref())
            .collect();
        let one = Some(Path::new("/w/one"));
        assert_eq!(
            roots,
            vec![one, None, None, one, None, Some(Path::new("/w/own"))]
        );
        assert!(!format!("{found:?}").contains(SECRET));
    }

    #[test]
    fn missing_or_odd_window_storage_means_unknown() {
        let editor = editor("no-storage");
        editor.put("bubbleId:c1:u", &message(1, "hello"));
        assert_eq!(editor.points()[0].project_root, None);
        // A window database without the table, and one that is not a database.
        for (hash, body) in [("h1", ""), ("h2", "not a database")] {
            let dir = editor.user.join("workspaceStorage").join(hash);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("workspace.json"), r#"{"folder":"file:///w/x"}"#).unwrap();
            std::fs::write(dir.join("state.vscdb"), body).unwrap();
        }
        assert_eq!(editor.points()[0].project_root, None);
    }

    #[test]
    fn line_counts_come_from_reports_diffs_or_new_file_content() {
        let diff = "--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+more\n";
        let tool = |name: &str, params: Value, result: Value| {
            let mut bubble = done(name, params);
            bubble["toolFormerData"]["result"] = result;
            let event = one_edit(bubble).unwrap();
            (event.lines_added, event.lines_deleted)
        };
        let path = |extra: Value| {
            let mut params = json!({"targetFile": "/w/app/a.rs"});
            for (key, value) in extra.as_object().unwrap() {
                params[key] = value.clone();
            }
            params
        };
        let counted = (Some(2), Some(1));
        let reported = json!({"linesAdded": 7, "diff": diff}).to_string();
        assert_eq!(
            tool("edit_file", path(json!({})), json!(reported)),
            (Some(7), None)
        );
        assert_eq!(
            tool("edit_file_v2", path(json!({})), json!({"diff": diff})),
            counted
        );
        assert_eq!(tool("edit_file", path(json!({})), json!(diff)), counted);
        assert_eq!(
            tool(
                "edit_file_v2",
                path(json!({"streamingContent": diff})),
                json!({})
            ),
            counted
        );
        let two_files = format!("{diff}{diff}");
        assert_eq!(
            tool("edit_file", path(json!({})), json!({ "diff": two_files })),
            (None, None)
        );
        let body = "@@total = 1\n- item\n+ item\n";
        assert_eq!(
            tool(
                "edit_file_v2",
                path(json!({"streamingContent": body})),
                json!({})
            ),
            (None, None)
        );
        assert_eq!(
            tool("write", path(json!({"content": "a\nb\n"})), json!({})),
            (None, None)
        );
        assert_eq!(
            tool("create_file", path(json!({"content": "a\nb\n"})), json!({})),
            (Some(2), None)
        );
    }

    #[test]
    fn windsurf_resolves_folders_and_reports_points_the_same_way() {
        let editor = editor("windsurf-points");
        editor.window("h1", "file:///w/app", &["c1"]);
        editor.put("bubbleId:c1:u", &message(1, SECRET));
        editor.put("bubbleId:c1:r", &done("read_file_v2", json!({})));
        editor.put(
            "bubbleId:c1:e",
            &done("edit_file_v2", json!({"relativeWorkspacePath": "a.rs"})),
        );
        let parser = CursorFamilyParser::windsurf();
        let cursor = cursor_for(&editor.db, None);
        let found = points(&parser, &cursor);
        assert_eq!(found.len(), 2);
        assert!(found
            .iter()
            .all(|point| point.point_id.starts_with("windsurf-point-v1-")
                && point.project_root.as_deref() == Some(Path::new("/w/app"))));
        let batch = parse(&parser, &cursor);
        assert_eq!(batch.events[0].entity, Path::new("/w/app/a.rs"));
        let rendered = format!("{found:?}{:?}{:?}", batch.events, batch.next_cursor);
        assert!(!rendered.contains(SECRET));
    }
}
