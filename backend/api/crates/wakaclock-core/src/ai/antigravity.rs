//! Google Antigravity transcript adapter (desktop, IDE, CLI and ACP surfaces).
//!
//! Each surface keeps a JSONL transcript per session under
//! `~/.gemini/<surface>/brain/<session>/.system_generated/logs/transcript.jsonl`, where
//! `<surface>` is `antigravity`, `antigravity-ide`, `antigravity-cli` or `antigravity-acp`.
//!
//! Record shape, read from Antigravity 2.38 transcripts on 2026-12-08 (structure only):
//! every record has `type`, `source`, `status`, a `step_index` that is unique within the
//! file and an RFC 3339 `created_at`. A model response (`PLANNER_RESPONSE`) carries
//! `model`, `input_tokens`, `output_tokens`, `cache_read_tokens` and
//! `tool_calls: [{name, args}]`. Each call is followed, in order, by one `GENERIC`
//! record with its result, whose `status` is `DONE` when the call ran. A person's request
//! is a `USER_INPUT` record from `USER_EXPLICIT`.
//!
//! Edits: an `edit_file` call (`Path` with `Target`/`Replacement`, or `Edits` as a JSON
//! string of such pairs) or a `write_file` call (`Path`, `Content`) whose own result is
//! `DONE`. Writes into Antigravity's own `.gemini/<surface>` store are its artifacts, not
//! project edits. Antigravity truncates long arguments (`truncated_fields`), so line
//! counts are a lower bound and an `Edits` string that no longer parses yields no edit.
//! Antigravity edits are verified `edit_file`/`write_file` tool calls with `DONE` results.
//!
//! Usage: one record per model response that reports tokens, keyed by session and
//! `step_index`. `input_tokens` excludes `cache_read_tokens` (it is smaller in most real
//! records), so the figures are stored as reported. The provider stays unset because
//! Antigravity routes to several vendors; the model name carries identity. The request
//! text is wrapped in tool markup, so a prompt is counted but its length is left unknown.
//!
//! Only the JSONL transcript is read; the protobuf/SQLite stores are not decoded (owner
//! decision Q4). No prompt, response, argument or file content leaves this module.

use crate::ai::event::{opaque_file_event_id, AiConfidence, AiEditEvent, AiEventSource};
use crate::ai::jsonl::JsonlCursorReader;
use crate::ai::parser::{
    AiActivityParser, AiParseError, DiscoveryContext, DiscoveryResult, DiscoveryState, ParseBatch,
    ParseContext, ParseWarning, ParserCursor,
};
use crate::ai::patch::{count_content_lines, LineDelta};
use crate::ai::usage::{AiUsageRecord, TokenSource};
use crate::ai::{normalize_identity_model, normalize_identity_reference};
use crate::broker::BrokerChangeKind;
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};

const AGENT: &str = "antigravity";
const EDIT_ID_PREFIX: &str = "antigravity-v1";
const UNKNOWN_SESSION: &str = "unknown-session";
/// Usage lines are read whole: a model response with long reasoning can exceed the edit
/// reader's per-record cap, and dropping it would lose that response's tokens.
const MAX_USAGE_RECORD_BYTES: usize = 64 * 1024 * 1024;

const SURFACES: [(&str, &str); 4] = [
    ("antigravity", "desktop"),
    ("antigravity-ide", "ide"),
    ("antigravity-cli", "cli"),
    ("antigravity-acp", "acp"),
];

pub struct AntigravityParser;

impl AntigravityParser {
    pub fn new() -> Self {
        Self
    }

    fn roots(context: &DiscoveryContext) -> Vec<PathBuf> {
        if let Some(root) = &context.config_override {
            return vec![root.clone()];
        }
        SURFACES
            .iter()
            .map(|(dir, _)| context.home_dir.join(".gemini").join(dir).join("brain"))
            .collect()
    }

    fn transcripts(context: &DiscoveryContext) -> (bool, Vec<PathBuf>) {
        let mut any_root = false;
        let mut files = Vec::new();
        for root in Self::roots(context) {
            if root.exists() {
                any_root = true;
                collect(&root, 0, &mut files);
            }
        }
        files.sort();
        (any_root, files)
    }
}

impl Default for AntigravityParser {
    fn default() -> Self {
        Self::new()
    }
}

fn collect(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 5 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, depth + 1, out);
        } else if path
            .file_name()
            .is_some_and(|name| name == "transcript.jsonl")
            && path
                .parent()
                .is_some_and(|parent| parent.ends_with(".system_generated/logs"))
        {
            out.push(path);
        }
    }
}

/// The surface a transcript belongs to, from the `.gemini/<surface>` directory.
fn surface_of(path: &Path) -> &'static str {
    SURFACES
        .iter()
        .rev()
        .find(|(dir, _)| path.components().any(|part| part.as_os_str() == *dir))
        .map(|(_, label)| *label)
        .unwrap_or("desktop")
}

/// The session id is the `brain/<session>` directory that holds the transcript.
fn session_of(path: &Path) -> String {
    path.ancestors()
        .nth(3)
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
        .and_then(|name| normalize_identity_reference(Some(name)))
        .unwrap_or_else(|| UNKNOWN_SESSION.to_string())
}

/// `.gemini/<surface>`: Antigravity's own store, where it also writes its artifacts.
fn store_of(path: &Path) -> Option<&Path> {
    path.ancestors().nth(5)
}

/// Skip writes into any Antigravity `.gemini/<surface>` store (even across surfaces,
/// e.g. an `antigravity-acp` session writing into `.gemini/antigravity/brain`).
fn is_internal_store(path: &Path, transcript_store: Option<&Path>) -> bool {
    if transcript_store.is_some_and(|root| path.starts_with(root)) {
        return true;
    }
    let mut components = path.components().peekable();
    while let Some(part) = components.next() {
        if part.as_os_str() == ".gemini" {
            if let Some(next) = components.peek() {
                let surface = next.as_os_str();
                if SURFACES.iter().any(|(dir, _)| surface == *dir) {
                    return true;
                }
            }
        }
    }
    false
}

fn timestamp(value: &Value) -> Option<DateTime<Utc>> {
    value
        .get("created_at")
        .and_then(Value::as_str)
        .and_then(|text| DateTime::parse_from_rfc3339(text).ok())
        .map(|date| date.with_timezone(&Utc))
}

/// A file edit requested by a model response, kept as counts only until its own result
/// proves it ran. `delta` is `None` when Antigravity truncated the argument payload so
/// line counts cannot be determined accurately.
struct EditCall {
    path: String,
    delta: Option<LineDelta>,
    kind: BrokerChangeKind,
    model: Option<String>,
    requested_at: Option<DateTime<Utc>>,
}

/// Antigravity 2.38 stores each entry in `tool_calls[].args` as a JSON-encoded string
/// (e.g. `"Path": "\"/repo/file.rs\""`, `"Overwrite": "true"`). Unwrap JSON-encoded
/// strings while keeping compatibility with plain strings in fixtures.
fn decode_arg_string(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    if raw.starts_with('"') {
        return serde_json::from_str::<String>(raw).ok();
    }
    Some(raw.to_string())
}

fn decode_arg_bool(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(flag) => Some(*flag),
        Value::String(text) => match text.trim() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn replacement_delta(value: &Value) -> Option<LineDelta> {
    let target = decode_arg_string(value.get("Target")?)?;
    let replacement = decode_arg_string(value.get("Replacement")?)?;
    Some(LineDelta {
        added: count_content_lines(&replacement),
        deleted: count_content_lines(&target),
    })
}

fn edit_file_delta(args: &Value) -> Option<LineDelta> {
    let Some(edits) = args.get("Edits") else {
        return replacement_delta(args);
    };
    let edits: Vec<Value> = match edits {
        Value::String(text) => serde_json::from_str(text).ok()?,
        Value::Array(items) => items.clone(),
        _ => return None,
    };
    edits.iter().try_fold(
        LineDelta {
            added: 0,
            deleted: 0,
        },
        |total, edit| {
            let delta = replacement_delta(edit)?;
            Some(LineDelta {
                added: total.added.saturating_add(delta.added),
                deleted: total.deleted.saturating_add(delta.deleted),
            })
        },
    )
}

/// `None` for a call that is not a project file edit. The caller still queues it, because
/// results follow calls one for one and must stay aligned.
fn edit_call(call: &Value, response: &Value, store: Option<&Path>) -> Option<EditCall> {
    let args = call.get("args")?;
    let path = decode_arg_string(args.get("Path")?)?;
    if path.is_empty() || is_internal_store(Path::new(&path), store) {
        return None;
    }
    let (delta, kind) = match call.get("name")?.as_str()? {
        "edit_file" => {
            if args.get("Edits").is_none()
                && (args.get("Target").is_none() || args.get("Replacement").is_none())
            {
                return None;
            }
            (edit_file_delta(args), BrokerChangeKind::Modify)
        }
        "write_file" => {
            let content = args.get("Content")?;
            let delta = decode_arg_string(content).map(|text| LineDelta {
                added: count_content_lines(&text),
                deleted: 0,
            });
            // A write that may not overwrite can only succeed on a new file.
            let kind = if args.get("Overwrite").and_then(decode_arg_bool) == Some(false) {
                BrokerChangeKind::Create
            } else {
                BrokerChangeKind::Modify
            };
            (delta, kind)
        }
        _ => return None,
    };
    if let Some(d) = delta {
        if d.added == 0 && d.deleted == 0 {
            return None;
        }
    }
    Some(EditCall {
        path,
        delta,
        kind,
        model: normalize_identity_model(response.get("model").and_then(Value::as_str)),
        requested_at: timestamp(response),
    })
}

/// One usage record for a model response that reports tokens.
fn usage_record(value: &Value, session: &str, prompts: &mut u32) -> Option<AiUsageRecord> {
    if value.get("type").and_then(Value::as_str) == Some("USER_INPUT")
        && value.get("source").and_then(Value::as_str) == Some("USER_EXPLICIT")
    {
        *prompts = prompts.saturating_add(1);
        return None;
    }
    let tokens = |key: &str| value.get(key).and_then(Value::as_u64);
    let (input, output, cache_read) = (
        tokens("input_tokens"),
        tokens("output_tokens"),
        tokens("cache_read_tokens"),
    );
    if input.is_none() && output.is_none() && cache_read.is_none() {
        return None;
    }
    let step = value.get("step_index").and_then(Value::as_u64)?;
    let occurred_at = timestamp(value)?;
    Some(AiUsageRecord {
        usage_event_id: format!("{AGENT}-usage-v1:{session}:{step}"),
        ai_session_id: session.to_string(),
        collector_id: None,
        occurred_at,
        agent: AGENT.to_string(),
        provider: None,
        model: normalize_identity_model(value.get("model").and_then(Value::as_str)),
        prompt_count: std::mem::take(prompts),
        // The request is wrapped in tool markup, so its length is not the person's.
        prompt_character_count: None,
        input_tokens: input,
        output_tokens: output,
        cache_read_tokens: cache_read,
        cache_write_tokens: tokens("cache_write_tokens"),
        cache_write_1h_tokens: None,
        token_source: TokenSource::Transcript,
        project_hint: None,
    })
}

impl AiActivityParser for AntigravityParser {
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
        let session = session_of(&path);
        let surface = surface_of(&path);
        let store = store_of(&path);
        let mut reader = JsonlCursorReader::open(&path, cursor.byte_offset).map_err(|error| {
            match error.kind() {
                std::io::ErrorKind::NotFound => AiParseError::NotFound {
                    path: cursor.source_path.clone(),
                },
                std::io::ErrorKind::PermissionDenied => AiParseError::PermissionDenied {
                    path: cursor.source_path.clone(),
                },
                _ => AiParseError::Io(error),
            }
        })?;
        let mut events = Vec::new();
        let mut warnings = Vec::new();
        let mut offset = cursor.byte_offset;
        let mut last_id = cursor.last_record_id.clone();
        let mut last_time = cursor.last_record_time;
        // Calls of the latest model response still waiting for their results, and where
        // that response starts so a pass ending before the results can re-read it.
        let mut pending: VecDeque<Option<EditCall>> = VecDeque::new();
        let mut pending_from = offset;
        loop {
            if pending.is_empty() && events.len() >= context.max_batch_records {
                break;
            }
            let Some(line) = reader
                .next_line(context.max_record_bytes)
                .map_err(AiParseError::Io)?
            else {
                break;
            };
            offset = line.offset_after;
            if line.too_large {
                // Its type is unknown, so later results can no longer be matched to calls.
                pending.clear();
                warnings.push(ParseWarning {
                    record_id: None,
                    message: "skipped oversized antigravity transcript record".to_string(),
                });
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(&line.text) else {
                pending.clear();
                warnings.push(ParseWarning {
                    record_id: None,
                    message: "skipped malformed antigravity transcript record".to_string(),
                });
                continue;
            };
            let is_result = value.get("type").and_then(Value::as_str) == Some("GENERIC");
            if is_result && !pending.is_empty() {
                let Some(call) = pending.pop_front().flatten() else {
                    continue;
                };
                if value.get("status").and_then(Value::as_str) != Some("DONE") {
                    continue;
                }
                let Some(occurred_at) = timestamp(&value).or(call.requested_at) else {
                    continue;
                };
                let step = value
                    .get("step_index")
                    .and_then(Value::as_u64)
                    .unwrap_or(line.offset_before);
                let operation_id = format!("{session}:{step}");
                let event = AiEditEvent {
                    event_id: opaque_file_event_id(EDIT_ID_PREFIX, &operation_id, &call.path),
                    agent: AGENT.to_string(),
                    provider: None,
                    model: call.model,
                    session_id: Some(session.clone()),
                    turn_id: None,
                    identity_message_id: None,
                    identity_status: None,
                    identity_reason: None,
                    identity_source: Some(AiEventSource::Transcript.as_str().to_string()),
                    tool_event_id: Some(operation_id),
                    producer_surface: Some(surface.to_string()),
                    occurred_at,
                    entity: PathBuf::from(call.path),
                    project_root: None,
                    change_kind: call.kind,
                    previous_entity: None,
                    lines_added: call.delta.map(|d| d.added),
                    lines_deleted: call.delta.map(|d| d.deleted),
                    input_tokens: None,
                    output_tokens: None,
                    source: AiEventSource::Transcript,
                    confidence: AiConfidence::Verified,
                };
                last_id = Some(event.event_id.clone());
                last_time = Some(event.occurred_at);
                events.push(event);
                continue;
            }
            // Any other record ends the previous response's results; calls without one
            // stay unproven.
            pending.clear();
            if let Some(calls) = value.get("tool_calls").and_then(Value::as_array) {
                if !calls.is_empty() {
                    pending_from = line.offset_before;
                    pending.extend(calls.iter().map(|call| edit_call(call, &value, store)));
                }
            }
        }
        // Results not written yet: resume at that response so its edits are not lost.
        let next_offset = if pending.is_empty() {
            offset
        } else {
            pending_from
        };
        Ok(ParseBatch {
            events,
            next_cursor: ParserCursor {
                source_path: cursor.source_path.clone(),
                file_identity: cursor.file_identity.clone(),
                byte_offset: next_offset,
                last_record_id: last_id,
                last_record_time: last_time,
                context: cursor.context.clone(),
            },
            warnings,
        })
    }

    /// Emits only records that start at or after the cursor, so history skipped when the
    /// file was first found is not uploaded later. The file is still read from its start:
    /// a prompt belongs to the next response wherever a pass began (a pass can resume at
    /// a response whose results were not written yet), so a usage ID always carries the
    /// same payload and a record read twice is delivered once.
    fn parse_usage(
        &self,
        source: &Path,
        cursor: Option<&ParserCursor>,
    ) -> std::io::Result<Vec<AiUsageRecord>> {
        let session = session_of(source);
        let start = cursor.map_or(0, |cursor| cursor.byte_offset);
        let mut reader = JsonlCursorReader::open(source, 0)?;
        let mut prompts = 0u32;
        let mut records = Vec::new();
        while let Some(line) = reader.next_line(MAX_USAGE_RECORD_BYTES)? {
            if line.too_large {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(&line.text) else {
                continue;
            };
            let record = usage_record(&value, &session, &mut prompts);
            if line.offset_before >= start {
                records.extend(record);
            }
        }
        Ok(records)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SECRET: &str = "SECRET-MARKER-a9f1";
    const SESSION: &str = "4e86330f-8385-4c16-93e3-c8ea845f2b8b";

    fn transcript(root: &Path, surface: &str, session: &str, lines: &[Value]) -> PathBuf {
        let dir = root
            .join(".gemini")
            .join(surface)
            .join("brain")
            .join(session)
            .join(".system_generated")
            .join("logs");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("transcript.jsonl");
        let body: String = lines.iter().map(|line| format!("{line}\n")).collect();
        fs::write(&path, body).unwrap();
        path
    }

    fn temp_home(name: &str) -> PathBuf {
        let nonce = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
        std::env::temp_dir().join(format!("wakaclock-antigravity-{name}-{nonce}"))
    }

    fn at(second: u32) -> String {
        format!("2026-12-07T16:27:{second:02}Z")
    }

    fn result(step: u64, status: &str) -> Value {
        json!({"type": "GENERIC", "source": "MODEL", "status": status, "step_index": step,
               "created_at": at(step as u32), "content": format!("Created At: {SECRET}")})
    }

    /// The structure of a real Antigravity 2.38 session, with invented values.
    fn records(home: &Path) -> Vec<Value> {
        let artifact = home
            .join(".gemini/antigravity/brain")
            .join(SESSION)
            .join("report.md");
        vec![
            json!({"type": "USER_INPUT", "source": "USER_EXPLICIT", "status": "DONE",
                   "step_index": 0, "created_at": at(0), "content": format!("<USER_REQUEST>{SECRET}")}),
            json!({"type": "PLANNER_RESPONSE", "source": "MODEL", "status": "DONE", "step_index": 1,
            "created_at": at(1), "model": "gemini-4-neon-xhigh", "input_tokens": 120,
            "output_tokens": 40, "cache_read_tokens": 9000, "thinking": SECRET,
            "tool_calls": [
                {"name": "update_steps", "args": {"steps": SECRET}},
                {"name": "edit_file", "args": {"Path": "/repo/a.rs",
                    "Target": SECRET, "Replacement": "one\ntwo"}},
                {"name": "write_file", "args": {"Path": "/repo/b.rs",
                    "Content": "x\ny\nz", "Overwrite": false}},
                {"name": "write_file", "args": {"Path": "/repo/c.rs",
                    "Content": SECRET, "Overwrite": true}},
            ]}),
            result(2, "DONE"),
            result(3, "DONE"),
            result(4, "DONE"),
            result(5, "ERROR"),
            json!({"type": "PLANNER_RESPONSE", "source": "MODEL", "status": "DONE", "step_index": 6,
            "created_at": at(6), "model": "gemini-4-neon-xhigh", "input_tokens": 80,
            "output_tokens": 10, "cache_read_tokens": 9100,
            "tool_calls": [
                {"name": "edit_file", "args": {"Path": "/repo/d.rs", "Edits":
                    json!([{"Target": "a", "Replacement": "b\nc"},
                           {"Target": "d\ne", "Replacement": "f"}]).to_string()}},
                {"name": "write_file", "args": {"Path": artifact.to_string_lossy(),
                    "Content": SECRET, "Overwrite": true}},
                {"name": "read_file", "args": {"Path": "/repo/a.rs"}},
            ]}),
            result(7, "DONE"),
            result(8, "DONE"),
            result(9, "DONE"),
        ]
    }

    fn cursor_at(path: &Path, byte_offset: u64) -> ParserCursor {
        ParserCursor {
            source_path: path.to_string_lossy().into_owned(),
            file_identity: None,
            byte_offset,
            last_record_id: None,
            last_record_time: None,
            context: None,
        }
    }

    fn parse(path: &Path) -> ParseBatch {
        AntigravityParser::new()
            .parse_since(&ParseContext::default(), Some(&cursor_at(path, 0)))
            .unwrap()
    }

    fn usage(path: &Path, byte_offset: u64) -> Vec<AiUsageRecord> {
        AntigravityParser::new()
            .parse_usage(path, Some(&cursor_at(path, byte_offset)))
            .unwrap()
    }

    #[test]
    fn edits_come_from_tool_calls_whose_own_result_is_done() {
        let home = temp_home("edits");
        let path = transcript(&home, "antigravity", SESSION, &records(&home));
        let batch = parse(&path);
        let found: Vec<_> = batch
            .events
            .iter()
            .map(|edit| {
                (
                    edit.entity.to_string_lossy().into_owned(),
                    edit.lines_added,
                    edit.lines_deleted,
                    edit.change_kind,
                )
            })
            .collect();
        // c.rs failed, the artifact is Antigravity's own file and read_file is no edit.
        assert_eq!(
            found,
            vec![
                (
                    "/repo/a.rs".to_string(),
                    Some(2),
                    Some(1),
                    BrokerChangeKind::Modify
                ),
                (
                    "/repo/b.rs".to_string(),
                    Some(3),
                    Some(0),
                    BrokerChangeKind::Create
                ),
                (
                    "/repo/d.rs".to_string(),
                    Some(3),
                    Some(3),
                    BrokerChangeKind::Modify
                ),
            ]
        );
        let edit = &batch.events[0];
        assert_eq!(edit.agent, "antigravity");
        assert_eq!(edit.provider, None);
        assert_eq!(edit.model.as_deref(), Some("gemini-4-neon-xhigh"));
        assert_eq!(edit.session_id.as_deref(), Some(SESSION));
        assert_eq!(
            edit.tool_event_id.as_deref(),
            Some(&*format!("{SESSION}:3"))
        );
        assert_eq!(edit.producer_surface.as_deref(), Some("desktop"));
        assert!(edit.event_id.starts_with("antigravity-v1:"));
        assert_eq!(
            batch.next_cursor.byte_offset,
            fs::metadata(&path).unwrap().len()
        );
    }

    #[test]
    fn a_pass_ending_before_the_results_resumes_at_the_response() {
        let home = temp_home("pending");
        let all = records(&home);
        let path = transcript(&home, "antigravity", SESSION, &all[..3]);
        let first = parse(&path);
        // Only the update_steps result was written; the edit results are still to come.
        assert!(first.events.is_empty());
        let response_offset = format!("{}\n", all[0]).len() as u64;
        assert_eq!(first.next_cursor.byte_offset, response_offset);

        let body: String = all.iter().map(|line| format!("{line}\n")).collect();
        fs::write(&path, body).unwrap();
        let resumed = AntigravityParser::new()
            .parse_since(&ParseContext::default(), Some(&first.next_cursor))
            .unwrap();
        assert_eq!(resumed.events.len(), 3);
        assert_eq!(
            resumed.events[0].event_id,
            parse(&path).events[0].event_id,
            "IDs do not depend on where a pass started"
        );
    }

    #[test]
    fn calls_without_results_stay_unproven() {
        let home = temp_home("unproven");
        let all = records(&home);
        // A new response arrives before the second call's result.
        let lines = vec![all[1].clone(), result(2, "DONE"), all[6].clone()];
        let path = transcript(&home, "antigravity", SESSION, &lines);
        assert!(parse(&path).events.is_empty());
    }

    #[test]
    fn usage_is_one_record_per_response_with_its_model_and_tokens() {
        let home = temp_home("usage");
        let path = transcript(&home, "antigravity-ide", SESSION, &records(&home));
        let found = usage(&path, 0);
        assert_eq!(found.len(), 2);
        let first = &found[0];
        assert_eq!(
            first.usage_event_id,
            format!("antigravity-usage-v1:{SESSION}:1")
        );
        assert_eq!(first.ai_session_id, SESSION);
        assert_eq!(first.agent, "antigravity");
        assert_eq!(first.provider, None);
        assert_eq!(first.model.as_deref(), Some("gemini-4-neon-xhigh"));
        assert_eq!(
            (
                first.input_tokens,
                first.output_tokens,
                first.cache_read_tokens
            ),
            (Some(120), Some(40), Some(9000))
        );
        assert_eq!(first.cache_write_tokens, None);
        assert_eq!(
            (first.prompt_count, first.prompt_character_count),
            (1, None)
        );
        assert_eq!(found[1].prompt_count, 0);
        assert_eq!(first.occurred_at.to_rfc3339(), "2026-12-07T16:27:01+00:00");
        assert!(found.iter().all(|record| record.validate().is_ok()));
    }

    #[test]
    fn usage_starts_at_the_cursor_and_ids_are_stable() {
        let home = temp_home("usage-cursor");
        let path = transcript(&home, "antigravity", SESSION, &records(&home));
        let all = usage(&path, 0);
        assert_eq!(all, usage(&path, 0));
        let second_response = records(&home)[..6]
            .iter()
            .map(|line| format!("{line}\n").len() as u64)
            .sum();
        let tail = usage(&path, second_response);
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0], all[1]);
        let end = fs::metadata(&path).unwrap().len();
        assert!(usage(&path, end).is_empty());
    }

    /// A pass can resume at a response (its results were not written yet) or just after
    /// the person's request. The same usage ID must carry the same payload either way,
    /// or delivery would see a conflicting duplicate.
    #[test]
    fn usage_payload_does_not_depend_on_where_a_pass_started() {
        let home = temp_home("usage-resume");
        let lines = records(&home);
        let path = transcript(&home, "antigravity", SESSION, &lines);
        let first = usage(&path, 0)[0].clone();
        assert_eq!(first.prompt_count, 1);
        let after_request = format!("{}\n", lines[0]).len() as u64;
        // The response starts right after the request, so both cases share one offset.
        assert_eq!(usage(&path, after_request)[0], first);
    }

    #[test]
    fn each_surface_is_discovered_and_labelled() {
        let home = temp_home("discover");
        transcript(&home, "antigravity", "s1", &records(&home));
        transcript(&home, "antigravity-ide", "s2", &records(&home));
        let cli = transcript(&home, "antigravity-cli", "s3", &records(&home));
        let acp = transcript(&home, "antigravity-acp", "s4", &records(&home));
        let context = DiscoveryContext {
            home_dir: home.clone(),
            config_override: None,
        };
        let found = AntigravityParser::new().discover_sources(&context);
        assert_eq!(found.len(), 4);
        assert_eq!(surface_of(&cli), "cli");
        assert_eq!(surface_of(&acp), "acp");
        assert_eq!(
            parse(&acp).events[0].producer_surface.as_deref(),
            Some("acp")
        );
        let missing = DiscoveryContext {
            home_dir: home.join("nobody"),
            config_override: None,
        };
        assert_eq!(
            AntigravityParser::new().discover(&missing).state,
            DiscoveryState::NotInstalled
        );
    }

    #[test]
    fn replay_keeps_event_ids_and_resuming_emits_nothing_new() {
        let home = temp_home("replay");
        let path = transcript(&home, "antigravity", SESSION, &records(&home));
        let first = parse(&path);
        let replay = parse(&path);
        let ids = |batch: &ParseBatch| -> Vec<String> {
            batch
                .events
                .iter()
                .map(|event| event.event_id.clone())
                .collect()
        };
        assert_eq!(ids(&first), ids(&replay));
        assert_eq!(first.events.len(), 3);
        let resumed = AntigravityParser::new()
            .parse_since(&ParseContext::default(), Some(&first.next_cursor))
            .unwrap();
        assert!(resumed.events.is_empty());
    }

    #[test]
    fn cross_surface_artifact_writes_are_skipped() {
        let home = temp_home("cross-surface-artifact");
        let other_surface_artifact = home.join(".gemini/antigravity/brain/other/walkthrough.md");
        let lines = vec![
            json!({
                "type": "PLANNER_RESPONSE",
                "step_index": 1,
                "created_at": "2026-12-08T09:00:00Z",
                "model": "gemini-4-neon-xhigh",
                "tool_calls": [
                    {
                        "name": "edit_file",
                        "args": {
                            "Path": other_surface_artifact,
                            "Target": "old",
                            "Replacement": "new"
                        }
                    },
                    {
                        "name": "edit_file",
                        "args": {
                            "Path": "/repo/real.rs",
                            "Target": "old",
                            "Replacement": "new\nline"
                        }
                    }
                ]
            }),
            result(2, "DONE"),
            result(3, "DONE"),
        ];
        let path = transcript(&home, "antigravity-acp", SESSION, &lines);
        let batch = parse(&path);
        assert_eq!(batch.events.len(), 1);
        assert_eq!(batch.events[0].entity, PathBuf::from("/repo/real.rs"));
    }

    #[test]
    fn json_encoded_antigravity_2_38_args_decode_paths_lines_and_truncation() {
        let home = temp_home("encoded-args");
        let artifact = home.join(".gemini/antigravity/brain/s/walkthrough.md");
        let lines = vec![
            json!({
                "type": "PLANNER_RESPONSE",
                "step_index": 1,
                "created_at": "2026-12-08T09:50:00Z",
                "model": "gemini-4-neon-xhigh",
                "tool_calls": [
                    {
                        "name": "edit_file",
                        "args": {
                            "Path": serde_json::to_string("/repo/multi.rs").unwrap(),
                            "Target": serde_json::to_string("a\nb").unwrap(),
                            "Replacement": serde_json::to_string("a\nb\nc\nd").unwrap()
                        }
                    },
                    {
                        "name": "edit_file",
                        "args": {
                            "Path": serde_json::to_string("/repo/truncated.rs").unwrap(),
                            "Edits": "[{\"Target\":\"old\",\"Replacement\":\"new... <truncated 900 bytes>"
                        }
                    },
                    {
                        "name": "write_file",
                        "args": {
                            "Path": serde_json::to_string("/repo/created.rs").unwrap(),
                            "Content": serde_json::to_string("fn main() {}\n").unwrap(),
                            "Overwrite": "false"
                        }
                    },
                    {
                        "name": "write_file",
                        "args": {
                            "Path": serde_json::to_string(artifact.to_string_lossy().as_ref()).unwrap(),
                            "Content": serde_json::to_string("# notes\n").unwrap(),
                            "Overwrite": "true"
                        }
                    }
                ]
            }),
            result(2, "DONE"),
            result(3, "DONE"),
            result(4, "DONE"),
            result(5, "DONE"),
        ];
        let path = transcript(&home, "antigravity", SESSION, &lines);
        let batch = parse(&path);
        assert_eq!(batch.events.len(), 3);
        assert_eq!(batch.events[0].entity, PathBuf::from("/repo/multi.rs"));
        assert_eq!(
            (batch.events[0].lines_added, batch.events[0].lines_deleted),
            (Some(4), Some(2))
        );
        assert_eq!(batch.events[1].entity, PathBuf::from("/repo/truncated.rs"));
        assert_eq!(
            (batch.events[1].lines_added, batch.events[1].lines_deleted),
            (None, None)
        );
        assert_eq!(batch.events[2].entity, PathBuf::from("/repo/created.rs"));
        assert_eq!(batch.events[2].change_kind, BrokerChangeKind::Create);
        assert_eq!(
            (batch.events[2].lines_added, batch.events[2].lines_deleted),
            (Some(1), Some(0))
        );
    }

    #[test]
    fn no_prompt_or_content_leaves_the_parser() {
        let home = temp_home("privacy");
        let path = transcript(&home, "antigravity", SESSION, &records(&home));
        let batch = parse(&path);
        let rendered = format!(
            "{:?}{:?}{:?}",
            batch.events,
            batch.next_cursor,
            usage(&path, 0)
        );
        assert!(!rendered.contains(SECRET));
    }
}
