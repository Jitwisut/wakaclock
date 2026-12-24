//! Which project a chat belongs to, for VS Code and its forks.
//!
//! These editors keep per-window state under `User/workspaceStorage/<hash>/` and record
//! the opened folder in that directory's `workspace.json`. The same directory holds the
//! chat panel's own storage:
//!
//! - `chatSessions/<id>.json` (one document) or `<id>.jsonl` (a patch log: kind 0 is
//!   the initial value, 1 sets the value at key path `k`, 2 pushes `v` onto the array
//!   at `k` after cutting it to length `i` when given, 3 deletes), and
//! - `chatEditingSessions/<id>/state.json`, the timeline of the edits each request made.
//!
//! Only times, IDs, model names, paths and counts leave this module. Prompt, reply and
//! file text is read in memory to answer "is there any" and "how many lines".

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// The local folder opened in the window that owns `storage_dir`
/// (`workspaceStorage/<hash>`). `None` for a multi-root workspace, a remote folder, or a
/// missing or unreadable file: the project is then unknown, never guessed.
pub fn workspace_folder(storage_dir: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(storage_dir.join("workspace.json")).ok()?;
    let workspace: Value = serde_json::from_str(&text).ok()?;
    file_uri_path(workspace.get("folder")?.as_str()?)
}

/// The path of a local `file://` URI. Other schemes and remote hosts give `None`.
pub fn file_uri_path(uri: &str) -> Option<PathBuf> {
    let encoded = uri.strip_prefix("file://")?;
    if !encoded.starts_with('/') {
        return None;
    }
    let bytes = encoded.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let digits = encoded.get(index + 1..index + 3)?;
            decoded.push(u8::from_str_radix(digits, 16).ok()?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    let path = String::from_utf8(decoded).ok()?;
    // Windows drive paths are written as `/c:/Users/...`.
    let drive = path.as_bytes();
    let is_drive = drive.len() > 2 && drive[1].is_ascii_alphabetic() && drive[2] == b':';
    Some(PathBuf::from(if is_drive { &path[1..] } else { &path }))
}

/// Longest key path a patch may address, and longest line span counted without the
/// file's text. Both only guard against nonsense input.
const MAX_PATCH_DEPTH: usize = 32;
const MAX_BLIND_LINE_SPAN: u64 = 100_000;
/// `modelState.value` of a request that is still being answered.
const STATE_PENDING: i64 = 0;
const STATE_NEEDS_INPUT: i64 = 4;

/// What one chat request tells about activity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatRequest {
    pub id: String,
    /// When the user sent it.
    pub time: DateTime<Utc>,
    pub has_prompt: bool,
    pub reads_files: bool,
    pub model: Option<String>,
    completed_at: Option<DateTime<Utc>>,
    state: Option<i64>,
    has_result: bool,
    has_activity: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatSession {
    pub session_id: Option<String>,
    pub requests: Vec<ChatRequest>,
}

impl ChatSession {
    /// When the request at `index` stopped being answered; `None` while it may still
    /// be running.
    ///
    /// `completedAt` is exact. Without it, a request is over when it predates the
    /// state field and has a result, or when a later request exists; its end is then
    /// taken as one second after it was sent. The latest request never gets that
    /// stand-in while it could still receive a real `completedAt`.
    pub fn finished_at(&self, index: usize) -> Option<DateTime<Utc>> {
        let request = self.requests.get(index)?;
        if request.completed_at.is_some() {
            return request.completed_at;
        }
        if matches!(request.state, Some(STATE_PENDING | STATE_NEEDS_INPUT)) {
            return None;
        }
        let legacy_done = request.state.is_none() && request.has_result;
        (legacy_done || index + 1 < self.requests.len())
            .then(|| request.time + chrono::Duration::seconds(1))
    }

    /// The time of the agent's reply, if it gave one.
    pub fn replied_at(&self, index: usize) -> Option<DateTime<Utc>> {
        let request = self.requests.get(index)?;
        if request.completed_at.is_none() && !request.has_activity {
            return None;
        }
        self.finished_at(index)
    }
}

/// A chat session file, and whether part of a patch log had to be ignored. `None` when
/// the file holds no session at all.
pub fn parse_chat_session(bytes: &[u8], patch_log: bool) -> Option<(ChatSession, bool)> {
    let (document, damaged) = if patch_log {
        replay_patch_log(bytes)
    } else {
        (serde_json::from_slice(bytes).ok(), false)
    };
    let document = document?;
    let requests = document
        .get("requests")?
        .as_array()?
        .iter()
        .filter_map(chat_request)
        .collect();
    let session = ChatSession {
        session_id: text_at(&document, "sessionId"),
        requests,
    };
    Some((session, damaged))
}

/// Rebuild the document. After a line that cannot be applied, later array positions
/// cannot be trusted, so patches are ignored until the next full value. A last line
/// that is still being written is not damage.
fn replay_patch_log(bytes: &[u8]) -> (Option<Value>, bool) {
    let mut document: Option<Value> = None;
    let mut in_step = true;
    let mut damaged = false;
    let mut lines = bytes.split(|byte| *byte == b'\n').peekable();
    while let Some(line) = lines.next() {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let unfinished = lines.peek().is_none();
        let Ok(Value::Object(mut patch)) = serde_json::from_slice::<Value>(line) else {
            if !unfinished {
                in_step = false;
                damaged = true;
            }
            continue;
        };
        let kind = patch.get("kind").and_then(Value::as_u64);
        if kind == Some(0) {
            document = patch.remove("v");
            in_step = true;
            continue;
        }
        if !in_step {
            continue;
        }
        let Some(target) = document.as_mut() else {
            continue;
        };
        // Only a patch to the request list can shift request positions.
        let moves_requests = patch
            .get("k")
            .and_then(|keys| keys.get(0))
            .is_none_or(|key| key == "requests");
        if apply_patch(target, kind, patch).is_none() && moves_requests {
            in_step = false;
            damaged = true;
        }
    }
    (document, damaged)
}

/// Apply one patch the way VS Code reads it back. A set without `v` stores
/// `undefined` (JSON drops the member), and a set or delete of the empty path does
/// nothing.
fn apply_patch(
    document: &mut Value,
    kind: Option<u64>,
    mut patch: Map<String, Value>,
) -> Option<()> {
    let Value::Array(keys) = patch.remove("k")? else {
        return None;
    };
    if keys.len() > MAX_PATCH_DEPTH {
        return None;
    }
    let Some((last, parents)) = keys.split_last() else {
        return matches!(kind, Some(1 | 3)).then_some(());
    };
    let mut target = document;
    for key in parents {
        target = match key {
            Value::String(name) => target.get_mut(name.as_str())?,
            other => target.get_mut(usize::try_from(other.as_u64()?).ok()?)?,
        };
    }
    let value = patch.remove("v");
    match (kind?, target, last) {
        (1, Value::Object(object), Value::String(name)) => match value {
            Some(value) => {
                object.insert(name.clone(), value);
            }
            None => {
                object.remove(name.as_str());
            }
        },
        (1, Value::Array(array), index) => {
            let index = usize::try_from(index.as_u64()?).ok()?;
            let value = value.unwrap_or(Value::Null);
            match index.cmp(&array.len()) {
                std::cmp::Ordering::Less => array[index] = value,
                std::cmp::Ordering::Equal => array.push(value),
                std::cmp::Ordering::Greater => return None,
            }
        }
        (2, Value::Object(object), Value::String(name)) => {
            let slot = object.entry(name.clone()).or_insert(Value::Null);
            push_values(slot, patch.get("i"), value)?;
        }
        (2, Value::Array(array), index) => {
            let index = usize::try_from(index.as_u64()?).ok()?;
            push_values(array.get_mut(index)?, patch.get("i"), value)?;
        }
        (3, Value::Object(object), Value::String(name)) => {
            object.remove(name.as_str());
        }
        (3, Value::Array(array), index) => {
            let index = usize::try_from(index.as_u64()?).ok()?;
            *array.get_mut(index)? = Value::Null;
        }
        _ => return None,
    }
    Some(())
}

fn push_values(slot: &mut Value, start: Option<&Value>, values: Option<Value>) -> Option<()> {
    if slot.is_null() {
        *slot = Value::Array(Vec::new());
    }
    let array = slot.as_array_mut()?;
    if let Some(start) = start.and_then(Value::as_u64) {
        array.truncate(usize::try_from(start).ok()?);
    }
    match values {
        Some(Value::Array(values)) => array.extend(values),
        None | Some(Value::Null) => {}
        Some(_) => return None,
    }
    Some(())
}

fn text_at(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn millis(value: Option<&Value>) -> Option<DateTime<Utc>> {
    value
        .and_then(Value::as_i64)
        .filter(|millis| *millis > 0)
        .and_then(DateTime::<Utc>::from_timestamp_millis)
}

/// A request without an ID or a send time cannot be placed, so it is left out.
fn chat_request(request: &Value) -> Option<ChatRequest> {
    let response: &[Value] = request
        .get("response")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice);
    let model_state = request.get("modelState");
    let model = request
        .pointer("/result/metadata/resolvedModel")
        .and_then(Value::as_str)
        .or_else(|| request.get("modelId").and_then(Value::as_str))
        .map(|name| name.strip_prefix("copilot/").unwrap_or(name).to_string())
        .filter(|name| !name.is_empty() && name != "auto");
    Some(ChatRequest {
        id: text_at(request, "requestId")?,
        time: millis(request.get("timestamp"))?,
        has_prompt: request
            .pointer("/message/text")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.trim().is_empty()),
        reads_files: reads_files(request, response),
        model,
        completed_at: millis(model_state.and_then(|state| state.get("completedAt"))),
        state: model_state
            .and_then(|state| state.get("value"))
            .and_then(Value::as_i64),
        has_result: request
            .get("result")
            .is_some_and(|result| !result.is_null()),
        has_activity: response.iter().any(is_reply_activity),
    })
}

fn is_reply_activity(item: &Value) -> bool {
    match item.get("kind").and_then(Value::as_str) {
        Some(kind) => matches!(
            kind,
            "thinking"
                | "markdown"
                | "markdownContent"
                | "toolInvocationSerialized"
                | "prepareToolInvocation"
                | "textEditGroup"
                | "inlineReference"
        ),
        // Reply text is stored as a bare markdown string object, without a kind.
        None => item.get("value").is_some_and(Value::is_string),
    }
}

/// A local file attached to the request, or named by a tool call that does not edit.
fn reads_files(request: &Value, response: &[Value]) -> bool {
    let attached = request
        .pointer("/variableData/variables")
        .and_then(Value::as_array)
        .is_some_and(|variables| {
            variables.iter().any(|variable| {
                if matches!(
                    variable.get("kind").and_then(Value::as_str),
                    Some("directory" | "workspace")
                ) {
                    return false;
                }
                let value = variable.get("value");
                value.and_then(local_path).is_some()
                    || value
                        .and_then(|v| v.get("uri"))
                        .and_then(local_path)
                        .is_some()
                    || variable
                        .get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|id| file_uri_path(id).is_some())
            })
        });
    attached
        || response.iter().any(|item| {
            if item.get("kind").and_then(Value::as_str) != Some("toolInvocationSerialized") {
                return false;
            }
            let tool = item
                .get("toolId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_ascii_lowercase();
            if ["edit", "replace", "create", "insert", "patch", "write"]
                .iter()
                .any(|word| tool.contains(word))
            {
                return false;
            }
            ["invocationMessage", "pastTenseMessage"].iter().any(|key| {
                item.get(*key)
                    .and_then(|message| message.get("uris"))
                    .and_then(Value::as_object)
                    .is_some_and(|uris| {
                        uris.iter().any(|(key, uri)| {
                            file_uri_path(key).is_some() || local_path(uri).is_some()
                        })
                    })
            })
        })
}

/// The absolute local path of a serialized VS Code URI object.
fn local_path(uri: &Value) -> Option<PathBuf> {
    let scheme = uri.get("scheme").and_then(Value::as_str);
    if scheme.is_some_and(|scheme| scheme != "file") {
        return None;
    }
    let path = match uri.get("fsPath").and_then(Value::as_str) {
        Some(path) => PathBuf::from(path),
        None if scheme == Some("file") => PathBuf::from(uri.get("path")?.as_str()?),
        None => return None,
    };
    path.is_absolute().then_some(path)
}

/// The edits one request made to one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEdit {
    pub request_id: String,
    pub path: PathBuf,
    pub created: bool,
    /// Lines added and deleted, or `None` when any of the edits cannot be counted.
    pub lines: Option<(u32, u32)>,
}

struct EditTrack {
    content: Option<String>,
    lines: Option<(u32, u32)>,
    edited: bool,
    created: bool,
}

/// The edits in a `chatEditingSessions/<id>/state.json` timeline, one entry per
/// request and file. `None` when the file is not such a document.
pub fn parse_edit_state(bytes: &[u8]) -> Option<Vec<FileEdit>> {
    let state: Value = serde_json::from_slice(bytes).ok()?;
    let timeline = state.get("timeline")?;
    let baselines = baselines(timeline);
    let mut tracks: HashMap<(String, PathBuf), EditTrack> = HashMap::new();
    let mut order: Vec<(String, PathBuf)> = Vec::new();
    let mut operations: Vec<&Value> = timeline.get("operations")?.as_array()?.iter().collect();
    operations.sort_by_key(|operation| operation.get("epoch").and_then(Value::as_u64));
    for operation in operations {
        let kind = operation.get("type").and_then(Value::as_str);
        if !matches!(kind, Some("textEdit" | "create")) {
            continue;
        }
        let (Some(request_id), Some(path)) = (
            text_at(operation, "requestId"),
            operation.get("uri").and_then(local_path),
        ) else {
            continue;
        };
        let key = (request_id, path);
        let track = tracks.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            EditTrack {
                content: baselines.get(&key).map(|text| text.to_string()),
                lines: Some((0, 0)),
                edited: false,
                created: false,
            }
        });
        if kind == Some("create") {
            track.created = true;
            track.content = operation
                .get("initialContent")
                .and_then(Value::as_str)
                .map(str::to_string);
            // Whether text the file was created with is the agent's is not known.
            if track.content.as_deref() != Some("") {
                track.lines = None;
            }
            continue;
        }
        let Some(edits) = operation
            .get("edits")
            .and_then(Value::as_array)
            .filter(|edits| !edits.is_empty())
        else {
            continue;
        };
        track.edited = true;
        // A notebook cell's ranges do not refer to the file's text.
        if operation
            .get("cellIndex")
            .is_some_and(|cell| !cell.is_null())
        {
            track.content = None;
            track.lines = None;
            continue;
        }
        let counted = match track.content.take() {
            Some(content) => apply_edits(&content, edits).map(|(next, delta)| {
                track.content = Some(next);
                delta
            }),
            None => count_whole_line_edits(edits),
        };
        track.lines =
            track
                .lines
                .zip(counted)
                .and_then(|((added, deleted), (more_added, more_deleted))| {
                    Some((
                        added.checked_add(more_added)?,
                        deleted.checked_add(more_deleted)?,
                    ))
                });
    }
    Some(
        order
            .into_iter()
            .filter_map(|key| {
                let track = tracks.remove(&key)?;
                track.edited.then_some(FileEdit {
                    request_id: key.0,
                    path: key.1,
                    created: track.created,
                    lines: track.lines,
                })
            })
            .collect(),
    )
}

/// File text at the start of each request, from `fileBaselines`: pairs of
/// `"<file uri>::<request id>"` and `{content}`.
fn baselines(timeline: &Value) -> HashMap<(String, PathBuf), &str> {
    timeline
        .get("fileBaselines")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|pair| {
            let (uri, request_id) = pair.get(0)?.as_str()?.rsplit_once("::")?;
            let content = pair.get(1)?.get("content")?.as_str()?;
            Some(((request_id.to_string(), file_uri_path(uri)?), content))
        })
        .collect()
}

#[derive(Clone, Copy)]
struct Range {
    start_line: u64,
    start_column: u64,
    end_line: u64,
    end_column: u64,
}

fn edit_range(edit: &Value) -> Option<Range> {
    let range = edit.get("range")?;
    let number = |key: &str| {
        range
            .get(key)
            .and_then(Value::as_u64)
            .filter(|value| *value > 0)
    };
    let range = Range {
        start_line: number("startLineNumber")?,
        start_column: number("startColumn")?,
        end_line: number("endLineNumber")?,
        end_column: number("endColumn")?,
    };
    ((range.start_line, range.start_column) <= (range.end_line, range.end_column)).then_some(range)
}

/// Without the file's text only an edit that replaces whole lines with whole lines can
/// be counted.
fn count_whole_line_edits(edits: &[Value]) -> Option<(u32, u32)> {
    let mut total = (0u32, 0u32);
    for edit in edits {
        let range = edit_range(edit)?;
        let text = edit.get("text")?.as_str()?;
        let span = range.end_line - range.start_line;
        if range.start_column != 1
            || range.end_column != 1
            || !(text.is_empty() || text.ends_with('\n'))
            || span > MAX_BLIND_LINE_SPAN
        {
            return None;
        }
        total.0 = total
            .0
            .checked_add(u32::try_from(text.lines().count()).ok()?)?;
        total.1 = total.1.checked_add(u32::try_from(span).ok()?)?;
    }
    Some(total)
}

/// Byte offset of a 1-based line and UTF-16 column (VS Code's unit). `None` when the
/// position is not inside `text`, which means the text is not the one that was edited.
fn offset_of(text: &str, starts: &[usize], line: u64, column: u64) -> Option<usize> {
    let index = usize::try_from(line - 1).ok()?;
    let start = *starts.get(index)?;
    let end = starts.get(index + 1).map_or(text.len(), |next| next - 1);
    let line_text = text.get(start..end)?;
    let mut units = 1u64;
    for (offset, character) in line_text.char_indices() {
        if units >= column {
            return Some(start + offset);
        }
        units += character.len_utf16() as u64;
    }
    (column <= units).then_some(end)
}

/// Apply one operation's edits, whose ranges all refer to the text before it, and
/// count the lines that differ. Edits that share a line are counted together.
fn apply_edits(content: &str, edits: &[Value]) -> Option<(String, (u32, u32))> {
    let starts: Vec<usize> = std::iter::once(0)
        .chain(content.match_indices('\n').map(|(index, _)| index + 1))
        .collect();
    let mut spans = Vec::with_capacity(edits.len());
    for edit in edits {
        let text = edit.get("text")?.as_str()?;
        let range = edit_range(edit)?;
        let from = offset_of(content, &starts, range.start_line, range.start_column)?;
        let to = offset_of(content, &starts, range.end_line, range.end_column)?;
        spans.push((from, to, range.start_line, range.end_line, text));
    }
    spans.sort_by_key(|span| (span.0, span.1));
    if spans.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return None;
    }
    let line_start = |line: u64| starts[line as usize - 1];
    let line_end = |line: u64| starts.get(line as usize).copied().unwrap_or(content.len());
    let mut next = String::new();
    let mut copied = 0;
    let (mut added, mut deleted) = (0usize, 0usize);
    let mut index = 0;
    while index < spans.len() {
        let first_line = spans[index].2;
        let mut last_line = spans[index].3;
        let mut end = index + 1;
        while end < spans.len() && spans[end].2 <= last_line {
            last_line = last_line.max(spans[end].3);
            end += 1;
        }
        let (from, to) = (line_start(first_line), line_end(last_line));
        let mut replaced = String::new();
        let mut at = from;
        for span in &spans[index..end] {
            replaced.push_str(content.get(at..span.0)?);
            replaced.push_str(span.4);
            at = span.1;
        }
        replaced.push_str(content.get(at..to)?);
        let (old_count, new_count) = changed_lines(&content[from..to], &replaced);
        deleted += old_count;
        added += new_count;
        next.push_str(content.get(copied..from)?);
        next.push_str(&replaced);
        copied = to;
        index = end;
    }
    next.push_str(content.get(copied..)?);
    Some((
        next,
        (u32::try_from(added).ok()?, u32::try_from(deleted).ok()?),
    ))
}

/// Lines only in `old` and only in `new`, once the identical lines at both ends are
/// set aside.
fn changed_lines(old: &str, new: &str) -> (usize, usize) {
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..]
        .iter()
        .rev()
        .zip(new[head..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    (old.len() - head - tail, new.len() - head - tail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edit(start: (u64, u64), end: (u64, u64), text: &str) -> Value {
        json!({"text": text, "range": {"startLineNumber": start.0, "startColumn": start.1,
            "endLineNumber": end.0, "endColumn": end.1}})
    }

    fn state(baseline: Option<&str>, operations: Vec<Value>) -> Vec<u8> {
        let baselines: Vec<Value> = baseline
            .map(|text| json!(["file:///srv/app/a.rs::req-1", {"content": text}]))
            .into_iter()
            .collect();
        json!({"version": 2, "timeline": {"fileBaselines": baselines, "operations": operations}})
            .to_string()
            .into_bytes()
    }

    fn operation(edits: Vec<Value>) -> Value {
        json!({"type": "textEdit", "requestId": "req-1",
            "uri": {"scheme": "file", "fsPath": "/srv/app/a.rs"}, "edits": edits})
    }

    fn lines(baseline: Option<&str>, operations: Vec<Value>) -> Option<(u32, u32)> {
        parse_edit_state(&state(baseline, operations)).unwrap()[0].lines
    }

    #[test]
    fn lines_are_counted_from_the_text_or_left_unknown() {
        let base = Some("one\ntwo ก😀 end\nthree\nfour\n");
        // Part of one line: that line changed.
        assert_eq!(
            lines(base, vec![operation(vec![edit((2, 5), (2, 8), "x")])]),
            Some((1, 1))
        );
        // A line added at the end of another, and two edits far apart.
        assert_eq!(
            lines(
                base,
                vec![operation(vec![
                    edit((4, 5), (4, 5), "\nfive"),
                    edit((1, 1), (1, 4), "uno"),
                ])]
            ),
            Some((2, 1))
        );
        // Two operations add up.
        assert_eq!(
            lines(
                base,
                vec![
                    operation(vec![edit((1, 1), (2, 1), "")]),
                    operation(vec![edit((1, 1), (1, 1), "a\nb\n")]),
                ]
            ),
            Some((2, 1))
        );
        // A range outside the text means it is not the text that was edited.
        assert_eq!(
            lines(base, vec![operation(vec![edit((40, 1), (41, 1), "x\n")])]),
            None
        );
        // Without the text, only whole lines can be counted.
        assert_eq!(
            lines(None, vec![operation(vec![edit((3, 1), (5, 1), "a\n")])]),
            Some((1, 2))
        );
        for unknown in [
            edit((3, 2), (3, 4), "a"),
            edit((1, 1), (u64::from(u32::MAX), 1), ""),
            json!({"text": "whole file"}),
        ] {
            assert_eq!(
                lines(
                    None,
                    vec![
                        operation(vec![edit((1, 1), (2, 1), "")]),
                        operation(vec![unknown])
                    ]
                ),
                None
            );
        }
        // A file created empty is counted in full.
        let created = json!({"type": "create", "requestId": "req-1",
            "uri": {"scheme": "file", "fsPath": "/srv/app/a.rs"}, "initialContent": ""});
        let edits = parse_edit_state(&state(
            None,
            vec![created, operation(vec![edit((1, 1), (1, 1), "a\nb")])],
        ))
        .unwrap();
        assert_eq!((edits[0].created, edits[0].lines), (true, Some((2, 0))));
    }

    #[test]
    fn a_patch_log_is_replayed_and_damage_stops_it() {
        let request = |id: &str| json!({"requestId": id, "timestamp": 1_800_000_000_000i64});
        let log = [
            json!({"kind": 0, "v": {"sessionId": "s", "requests": []}}),
            json!({"kind": 2, "k": ["requests"], "v": [request("a"), request("b")]}),
            json!({"kind": 2, "k": ["requests"], "v": [request("c")], "i": 1}),
            json!({"kind": 2, "k": ["requests", 1, "response"], "v": [{"value": "hi"}]}),
            json!({"kind": 1, "k": ["requests", 1, "modelState"], "v": {"value": 1, "completedAt": 1_800_000_005_000i64}}),
        ]
        .map(|line| line.to_string())
        .join("\n");
        let (session, damaged) = parse_chat_session(log.as_bytes(), true).unwrap();
        assert!(!damaged);
        let ids: Vec<&str> = session.requests.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["a", "c"]);
        assert_eq!(
            session.replied_at(1).unwrap().timestamp_millis(),
            1_800_000_005_000
        );

        // A half-written last line is not damage; a broken middle line stops the replay.
        let cut = format!("{log}\n{{\"kind\":1,\"k\":[\"requ");
        assert!(!parse_chat_session(cut.as_bytes(), true).unwrap().1);
        let later = json!({"kind": 2, "k": ["requests"], "v": [request("d")]});
        let broken = format!("{log}\nnot json\n{later}\n");
        let (session, damaged) = parse_chat_session(broken.as_bytes(), true).unwrap();
        assert!(damaged);
        assert_eq!(session.requests.len(), 2);
    }

    #[test]
    fn unrelated_patches_and_dropped_values_do_not_lose_later_requests() {
        let request = |id: &str| json!({"requestId": id, "timestamp": 1_800_000_000_000i64});
        let log = [
            json!({"kind": 0, "v": {"inputState": {"a": 1}, "requests": [request("a")]}}),
            json!({"kind": 1, "k": ["inputState"]}),
            json!({"kind": 1, "k": ["requests", 0, "result"]}),
            json!({"kind": 3, "k": ["requests", 0, "followups"]}),
            json!({"kind": 1, "k": []}),
            json!({"kind": 1, "k": ["missing", "deeper"], "v": 1}),
            json!({"kind": 2, "k": ["requests", 0, "response"]}),
            json!({"kind": 2, "k": ["requests"], "v": [request("b")]}),
        ]
        .map(|line| line.to_string())
        .join("\n");
        let (session, damaged) = parse_chat_session(log.as_bytes(), true).unwrap();
        assert!(!damaged);
        assert_eq!(session.requests.len(), 2);
    }

    #[test]
    fn only_local_folders_are_resolved() {
        assert_eq!(
            file_uri_path("file:///Users/dev/my%20app/%E0%B8%81"),
            Some(PathBuf::from("/Users/dev/my app/ก"))
        );
        assert_eq!(
            file_uri_path("file:///c%3A/work"),
            Some(PathBuf::from("c:/work"))
        );
        for uri in [
            "vscode-remote://ssh-remote%2Bbox/srv/app",
            "file://server/share",
            "file:///bad%zz",
            "file:///cut%2",
            "/plain/path",
        ] {
            assert_eq!(file_uri_path(uri), None, "{uri}");
        }
    }

    #[test]
    fn a_window_without_one_local_folder_has_no_project() {
        let dir = std::env::temp_dir().join(format!("vscode-ws-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(workspace_folder(&dir), None);
        for (text, expected) in [
            (r#"{"folder":"file:///srv/app"}"#, Some("/srv/app")),
            (r#"{"workspace":"file:///srv/a.code-workspace"}"#, None),
            ("not json", None),
        ] {
            fs::write(dir.join("workspace.json"), text).unwrap();
            assert_eq!(
                workspace_folder(&dir),
                expected.map(PathBuf::from),
                "{text}"
            );
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
