#!/usr/bin/env bash
#
# AtoAxis conversation anchor for Claude Code — fires on UserPromptSubmit ("prompt")
# and on PostToolUse for Read ("file_read"). WakaTime's own Claude Code parser counts
# these moments as activity; without them a session of prompts and file reads had no
# points between edits, so AtoAxis split it where WakaTime did not.
#
# Metadata only: the session id, the working directory's project root, the tool call
# id and the model label. The prompt text, the file path and the tool input/output are
# never read into a variable or passed on. The CLI queues a zero-length, non-write AI
# heartbeat on the project root; it carries no duration of its own.
#
# Fail-open and silent: UserPromptSubmit adds a hook's stdout to the prompt and exit
# code 2 would block it, so this script prints nothing and always exits 0.
set -uo pipefail

KIND="${1:-}"
case "$KIND" in
  prompt | file_read) ;;
  *) exit 0 ;;
esac

INPUT="$(cat)"
command -v jq >/dev/null 2>&1 || exit 0

WAKACLOCK_BIN="${WAKACLOCK_CLI_PATH:-}"
if [ -z "$WAKACLOCK_BIN" ] && [ -f "${HOME}/.wakaclock/cli-path" ]; then
  WAKACLOCK_BIN="$(tr -d '\r\n' < "${HOME}/.wakaclock/cli-path")"
fi
WAKACLOCK_BIN="${WAKACLOCK_BIN:-wakaclock}"

SESSION_CWD="$(jq -r '.cwd // empty' <<<"$INPUT" 2>/dev/null || true)"
SESSION_ID="$(jq -r '.session_id // .sessionId // empty' <<<"$INPUT" 2>/dev/null || true)"
CALL_ID="$(jq -r '.tool_use_id // .toolUseId // empty' <<<"$INPUT" 2>/dev/null || true)"
TRANSCRIPT_PATH="$(jq -r '.transcript_path // empty' <<<"$INPUT" 2>/dev/null || true)"
unset INPUT
[ -n "$SESSION_CWD" ] && [ -d "$SESSION_CWD" ] || exit 0

# Same project identity as heartbeat.sh: Git root, then a monorepo marker, then cwd.
resolve_workspace_root() {
  local candidate="$1" git_root current
  git_root="$(git -C "$candidate" rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -n "$git_root" ]; then
    printf '%s\n' "$git_root"
    return 0
  fi
  current="$candidate"
  while [ -n "$current" ] && [ "$current" != "/" ]; do
    if [ -f "$current/pnpm-workspace.yaml" ] || [ -f "$current/lerna.json" ] \
      || [ -f "$current/nx.json" ] || [ -f "$current/rush.json" ]; then
      printf '%s\n' "$current"
      return 0
    fi
    current="$(dirname "$current")"
  done
  printf '%s\n' "$candidate"
}
PROJECT_ROOT="$(resolve_workspace_root "$SESSION_CWD")"
[ -n "$PROJECT_ROOT" ] || exit 0

# Hook payloads carry no model; take only the model label of the latest assistant
# record, exactly as heartbeat.sh does. Unknown stays unknown.
AI_MODEL=""
if [ -n "$TRANSCRIPT_PATH" ] && [ -f "$TRANSCRIPT_PATH" ]; then
  AI_MODEL="$(tail -n 400 "$TRANSCRIPT_PATH" 2>/dev/null \
    | jq -r 'select(.type == "assistant") | .message.model // empty' 2>/dev/null \
    | tail -n 1 || true)"
fi

jq -cn \
  --arg kind "$KIND" \
  --arg root "$PROJECT_ROOT" \
  --arg session "$SESSION_ID" \
  --arg call "$CALL_ID" \
  --arg model "$AI_MODEL" \
  '{schema_version:1,agent:"claude-code",provider:"anthropic",kind:$kind,project_root:$root,
    session_id:(if $session=="" then null else $session end),
    call_id:(if $call=="" then null else $call end),
    model:(if $model=="" then null else $model end)}' 2>/dev/null \
  | "$WAKACLOCK_BIN" ai anchor >/dev/null 2>&1 || true

exit 0
