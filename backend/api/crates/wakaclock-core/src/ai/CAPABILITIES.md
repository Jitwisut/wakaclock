# Agent transcript capability matrix

Verified 2026-08-14 against real local transcript files on a development machine
(`~/.claude/projects/*/*.jsonl`, `~/.codex/sessions/**/*.jsonl`). Fixture files under
`fixtures/` are synthetic — they reproduce the exact structural shape observed, with
placeholder file paths and content, never real project/prompt/patch data.

**Correction (2026-08-14, later same day):** the first pass got Claude Code's `Write`
result wrong. It assumed `structuredPatch` would contain one hunk representing the
whole new file. Running the real parser against a real live session showed otherwise:
for a brand-new file, `structuredPatch` is an **empty array** — the full content lives
only in `toolUseResult.content`, with no diff representation at all. `claude.rs` and
the `write_tool_result.json` fixture were updated to match; `patch.rs` gained
`count_content_lines()` for this content-only case. Filed as evidence that a fixture
built from *reading* a transcript format is not a substitute for running the parser
against one and checking the output.

Gemini CLI was **not** installed on the inspection machine, so its row is marked
`unknown` rather than guessed. Do not implement `gemini.rs` from assumption; repeat
this inventory pass on a machine with a real Gemini CLI transcript first.

**Correction (2026-08-31):** the Codex column below describes `event_msg`/
`patch_apply_end`, which turned out to be a format observed in older sessions only.
Checked against 156 real local Codex session files: the current, dominant real shape
is a `response_item` pair instead — `custom_tool_call` (`payload.name ==
"apply_patch"`, patch text in `payload.input`) followed by `custom_tool_call_output`
(`payload.call_id` matching, proof the call completed). `codex.rs` now handles both;
see `VERIFICATION.md`'s "Phase 8 Codex verification (2026-08-31)" for the fix and the
before/after event counts. The rows below are corrected for the current shape, with
the older shape noted where it still differs.

**Correction (2026-09-05):** Codex Desktop can wrap the same native call in a
`custom_tool_call` whose `payload.name` is `"exec"`; its `payload.input` contains
`text(await tools.apply_patch("..."))`, or assigns the patch to a variable before
calling `tools.apply_patch(variable)`. The parser unwraps both forms and still waits
for the matching `custom_tool_call_output` before emitting file evidence. This is the
shape emitted by the current Codex Desktop session in the workspace used for this
verification.

| Capability | Claude Code | Codex CLI | Gemini CLI |
|---|---|---|---|
| Transcript format | JSONL, `~/.claude/projects/<cwd-slug>/<session-uuid>.jsonl` | JSONL, `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | unknown |
| File-edit tool call identity | `tool_use.id` (`toolu_...`), stable per call | `response_item.payload.call_id` (`call_<id>`) on `custom_tool_call`/`custom_tool_call_output`; Desktop may set `payload.name` to `"exec"` and wrap `tools.apply_patch(...)` in `payload.input` (older sessions: `event_msg.payload.call_id`, `exec-<uuid>`, on `patch_apply_end`) | unknown |
| File-edit tool result | `type:"user"` record's top-level `toolUseResult`, keyed by matching `tool_use_id` in `message.content[0]` | Two records: `response_item`/`custom_tool_call` (the patch text) plus a separate `response_item`/`custom_tool_call_output` (completion proof, matched by `call_id` — its own content is not parsed) (older sessions: one `event_msg` with `payload.type == "patch_apply_end"`) | unknown |
| Exact diff available | Yes — `toolUseResult.structuredPatch`: array of hunks `{oldStart, oldLines, newStart, newLines, lines[]}`, each line prefixed ` `/`+`/`-` | Yes — the direct `custom_tool_call` input, or the string unwrapped from Desktop's `exec` bridge, is the OpenAI apply_patch DSL (`*** Update/Add/Delete File:`/`*** Move to:` markers, `+`/`-` body lines) — not a standard unified diff; parsed by `patch::parse_apply_patch()` (older sessions: `payload.changes[<abs path>].unified_diff`, standard unified diff) | unknown |
| Multi-file patch shape | One `tool_use` per file (Edit/Write are single-file; MultiEdit's `input.edits[]` are multiple hunks within one file, one `tool_use` call) | One `input` blob can contain several `*** Update/Add/Delete File:` sections — `parse_apply_patch()` splits it into one `AiEditEvent` per file (older sessions: one `patch_apply_end`, `payload.changes` is a map of all files touched) | unknown |
| Change kind (add/update/delete/rename) | Not explicit on Edit; `Write` implies whole-file create/overwrite (no reliable "existed before" signal without checking `originalFile`) | Explicit marker per file section (`*** Update/Add/Delete File:`, `*** Move to:` for rename) (older sessions: `payload.changes[path].type` is `"add"` \| `"update"` \| `"delete"`) | unknown |
| Working directory / project root | Envelope `cwd` field on every record (top-level, present on both `assistant` and `user` records) | `session_meta.payload.cwd` (session-level) and `turn_context.payload.cwd` / `.workspace_roots[]` (per-turn). `custom_tool_call`/`custom_tool_call_output` carry no `turn_id`, so the parser correlates to whichever `turn_context` most recently preceded them in stream order | unknown |
| Session identity | `sessionId` (top-level, UUID, stable for the file) | `session_meta.payload.id` (UUID) — **not** `session_id`; real payloads do not have a `session_id` key. `#[serde(alias = "id")]` accepts both | unknown |
| Timestamp precision | ISO-8601 with milliseconds, per-record (`timestamp` top-level field) | ISO-8601 with milliseconds, per-record (`timestamp` top-level field) | unknown |
| Model identity | `message.model` on the `assistant` record that issued the tool call (e.g. `"claude-sonnet-5"`) | `turn_context.payload.model` (per-turn; a session can change model mid-session) | unknown |
| Token usage | `message.usage` on each `assistant` record: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` — **per assistant turn, not per tool call/file** | `event_msg` with `payload.type == "token_count"`: `info.total_token_usage` (cumulative) and `info.last_token_usage` (per-turn) — also **not per file** | unknown |
| Branch | `gitBranch` (top-level, present when the session ran inside a git repo) | Not observed as a direct field; would need derivation from `cwd` | unknown |
| Schema/version marker | No explicit schema version field observed; `version` (top-level) tracks the Claude Code app build, not a transcript schema | No explicit schema version field observed | unknown |

## Consequences for `event.rs` / `event_id` design (8.3 rule 1)

Neither agent exposes a single ID that is simultaneously (a) stable across process
restarts/log rotation and (b) scoped to one file within a multi-file patch:

- Claude Code's `tool_use.id` is already file-scoped (one call = one file, except
  `MultiEdit` which is one call for several *hunks in the same file* — still
  file-scoped) and is almost certainly usable as `event_id` directly, or as the input
  to a stable hash if it ever collides across sessions.
- Codex's `call_id` is scoped to the whole `apply_patch` call, which can span several
  files (`payload.changes` is a map). `event_id` must therefore be derived as a
  versioned hash of `(call_id, file_path)`, not `call_id` alone — otherwise splitting
  one call into N per-file events (required by 8.3 rule 6) would produce N events
  sharing one ID.

## Consequences for token/cost allocation (Phase 9 §9.4)

Both agents report token usage per *turn*, not per *file edit*. A turn can touch zero,
one, or several files. This confirms Phase 9's decision to keep per-file token
allocation as an explicit, documented estimate (or an `unattributed_project` bucket)
rather than something recoverable exactly from either transcript format.

## GitHub Copilot (`copilot.rs` + `vscode_workspace.rs`, added 2026-10-26, extended 2026-12-24)

| | VS Code chat/agent | Copilot CLI |
| --- | --- | --- |
| Usage | `<editor>/User/workspaceStorage/<hash>/GitHub.copilot-chat/transcripts/*.jsonl` | `~/.copilot/session-state/<id>/events.jsonl` |
| Activity points | `workspaceStorage/<hash>/chatSessions/*.{json,jsonl}` and `globalStorage/emptyWindowChatSessions` (no project): prompt, reply, file read | the same `events.jsonl` |
| Edits | `workspaceStorage/<hash>/chatEditingSessions/<id>/state.json`, one per (request, file) once the request has finished; never from the transcript | a file-naming tool request plus its successful completion |
| Lines | from the baseline text or an empty create; otherwise only whole-line edits; else unknown | only when telemetry reports them |
| Project | `workspace.json` `folder`; multi-root and remote windows are unknown | `cwd` of the session |
| Verified locally | chat sessions (65 files, 2 requests); edit timelines only without operations; transcript envelope from one session | no local sample |
| Assumed (synthetic fixture) | timeline operations, `assistant.usage`, `session.model_change` | every record shape |
| Agent ID | `copilot`, with `producer_surface` = `vscode` or `cli` | |
| Sending | usage only; edits and points stay local dry-run evidence until certified | |

An edit without a time is dropped. Rewritten files are checkpointed by fingerprint and
limited by the history floor, so `--from-start` never reaches back more than 24 hours.
Not covered: inline completions, links inside reply text, undone timeline operations.

## Cursor IDE and Windsurf (`cursor.rs` + `vscdb_kv.rs`, added 2026-10-26, extended 2026-12-24)

| | |
| --- | --- |
| Source | `<editor>/User/globalStorage/state.vscdb` (`Cursor`, `Windsurf`, `Windsurf - Next`), table `cursorDiskKV` |
| Rows read | only keys `bubbleId:<composerId>:<bubbleId>` (JSON value); every other key is ignored |
| Verified locally | nothing — neither editor is installed on the development machine; schema from public facts, synthetic SQLite in tests. Windsurf may not use this schema at all |
| Edits | assistant bubble (`type = 2`) whose `toolFormerData` names an editing tool with `status = completed`, newer than the history floor, with a time and an absolute path |
| Path | absolute in `params`/`rawArgs`, else `codeBlocks[0].uri`, else inside the chat's folder; otherwise the edit is dropped |
| Project | the folder the bubble names, else the one window in `workspaceStorage` whose `composer.composerData` lists the chat; disagreement means unknown |
| Lines | reported counts, else a single-file unified diff, else the content of a created file; else unknown |
| Activity points | user text = prompt, assistant text = reply, completed `read_file` = file read; `createdAt` only |
| Usage | assistant bubble `tokenCount` once the bubble is at least two minutes old; model from the bubble; provider unset (the editor routes to several model vendors); prompt counts not yet derived |
| First read | starts at the newest 1500 bubbles; older chats are never visited |
| Re-reads | a window of recent rowids is re-read each pass because bubbles are updated in place; event, point and usage IDs are stable, so downstream delivery stays idempotent |
| Sending | usage only; edits and points stay local dry-run evidence until certified |

Not covered: `cursor-agent` CLI (moved to the Tier 2 survey), Tab completions.

### Before any of these tools may send points (`POINT_AGENTS` in `wakaclock-cli/src/ai_anchor.rs`)

- Compare a real session with WakaTime, and check that the editor extension does not also
  count the agent's edits as typed lines.
- Points have no age limit of their own beyond the 24-hour history floor of a fresh cursor.
- A point without a project is lost once the cursor moves past it.
- Cursor and Windsurf: if `parse_points` is cut short while `parse_since` reads further,
  points beyond the rescan window are lost.
- Cursor and Windsurf have no worker end-to-end test, and the cost of a real worker pass
  has not been measured.
- Points of one project less than 120 s apart collapse under the locked duplicate rule.
- If the tool's own edit hook is installed too, only one of the two may send edits.

## Antigravity (`antigravity.rs`, added 2026-10-26)

| | |
| --- | --- |
| Source | `~/.gemini/{antigravity,antigravity-ide,antigravity-cli,antigravity-acp}/brain/<session>/.system_generated/logs/transcript.jsonl` |
| Surface | `producer_surface` = `desktop`, `ide`, `cli` or `acp` from the directory |
| Verified locally | 2026-12-08: record structure read from 34 real Antigravity 2.38 transcripts (structure only, no content kept); the 2026-10-26 Gemini CLI shape assumption was wrong and yielded nothing |
| Edits | `edit_file` (`Path` + `Target`/`Replacement`, or `Edits` JSON string) and `write_file` (`Path` + `Content`) entries in a response's `tool_calls`, only when that call's own `GENERIC` result is `DONE`; writes into any Antigravity `.gemini/<surface>` store are skipped; truncated arguments make line counts a lower bound |
| Usage | each `PLANNER_RESPONSE` with tokens: `input_tokens`, `output_tokens`, `cache_read_tokens` as reported, model from the record, provider unset; ID = session + `step_index`; prompts counted from `USER_INPUT`/`USER_EXPLICIT`, prompt length unknown (wrapped in tool markup); read from the cursor onward |
| Sending | usage and verified file edits (`emits_edit_heartbeats("antigravity") == true`, owner-approved 2026-12-08); native `PostToolUse`/`PostInvocation`/`Stop` activity hooks supported via `wakaclock ai activity-setup --adapter antigravity` |

## Cline extension family (`ui_messages.rs`, added 2026-10-26)

| | |
| --- | --- |
| Tools | Cline (`saoudrizwan.claude-dev`), Roo Code (`rooveterinaryinc.roo-cline`, `…roo-code-nightly`), Kilo Code (`kilocode.kilo-code`); IBM Bob (`ibm.bob-code`, transcript-only manifest added with the JSONL family) |
| Source | `<editor>/User/globalStorage/<extension>/tasks/<task>/ui_messages.json` for Code, Code - Insiders, Cursor, Windsurf, VSCodium, plus remote `~/.{vscode,cursor,windsurf}-server/data/User/globalStorage` |
| Verified locally | nothing — none of these extensions is installed on the development machine |
| Edits | `tool` messages (`ask` or `say`) for `editedExistingFile`, `appliedDiff`, `searchAndReplace`, `insertContent`, `newFileCreated`, `writeToFile`, `fileDeleted`; lines from SEARCH/REPLACE or unified diff, or new content; paths stay workspace-relative |
| Usage | `api_req_started` `tokensIn`/`tokensOut`/`cacheReads`/`cacheWrites` once two minutes old; no model or prompt counts yet |
| Re-reads | the file is rewritten as the task runs; it is re-read when its fingerprint changes and IDs are stable per message; first discovery marks existing messages seen |
| Sending | usage only; edits kept as local dry-run evidence (whether an approval-gated edit was rejected is not yet verified) |

Cody is not parsed: its chat history (`state.vscdb` `ItemTable` key `sourcegraph.cody-ai`) has no per-edit record, so edits could only be inferred from context-file diffs, which the accuracy-first rule does not allow.

## JSONL CLI family (`jsonl_family.rs`, added 2026-10-26)

| Agent ID | Logs (under the home directory) |
| --- | --- |
| `qwen-code` | `.qwen/projects/*/chats/*.jsonl` |
| `pi` | `.pi/agent/sessions/**/*.jsonl` |
| `kiro` | `.kiro/sessions/**/messages.jsonl`, `.kiro/sessions/cli/*.jsonl` |
| `factory-droid` | `.factory/sessions/**/*.jsonl` |
| `kimi-code-cli` | `.kimi/sessions/**/wire.jsonl`, `.kimi-code/**/wire.jsonl` |

Each record is searched (depth ≤ 6) for a completed edit: an editing tool name, a file path,
and change evidence (a diff, or added/removed counts) in the object or its result layers. A
request that only carries intended content, or a failed result, is not an edit, so edits whose
result reports neither diff nor counts are not counted. Usage is the first token block in a
record. No local sample of any of these logs exists; edits stay dry-run (usage only).

Not parsed yet (need tool-specific joins and were recorded as unsupported for now): Grok CLI
(edits only in `hunk_records.jsonl`), Amp (tool leases confirmed by later results in `.log`
files), Continue (edit outcomes and tokens in separate `dev_data` files).

## SQLite app family (`sqlite_apps.rs`, added 2026-10-26)

| Agent ID | Database | Edits | Usage |
| --- | --- | --- | --- |
| `opencode` | `~/.local/share/opencode/opencode*.db` (or the app-support `opencode` folder) | `part.data` with `type = "tool"`, tool `edit`/`write`/`patch`/`multiedit`/`apply_patch`, `state.status = "completed"`, `state.input.filePath`, lines from `state.metadata.filediff.{additions, deletions}` | assistant `message.data` `tokens.{input, output, cache.read, cache.write}`, `modelID` |
| `qoder` | `AppSup/Qoder/SharedClientCache/cache/db/local.db` | `chat_message.tool_result` `results[].{path, diffInfo.{add, delete}}` | `chat_message.token_info` `prompt_tokens`/`completion_tokens`/`cached_tokens` |

Both are read through `sqlite_source.rs` (read-only URI, 250 ms busy timeout, time budget,
db + WAL fingerprint). Rows are updated in place while a response streams, so each pass
re-reads the last 500 rows and IDs are stable per row; usage waits two minutes. A missing
table or column is reported as "schema not recognised" and nothing is read. Not covered:
OpenCode's legacy `storage/**/*.json` files and any v2 `session_message` schema. No local
database of either tool exists; edits stay dry-run (usage only), so the OpenCode native
plugin's markers cannot be double counted.

Not parsed (recorded as unsupported until a live sample settles the schema): Goose (per-session
token counters that grow in place, which the first-write-wins usage ID cannot express), Zed
and Warp (no documented table for edits or tokens), cursor-agent CLI (`agent-transcripts` and
`ai-code-tracking.db` carry no confirmed per-edit record).
