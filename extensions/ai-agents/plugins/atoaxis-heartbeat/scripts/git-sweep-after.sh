#!/usr/bin/env bash
# Metadata-only AfterTool adapter for shell/MCP mutations.
# Freeze after-tool fingerprints and line counters at this boundary.
# The receiver pairs immutable scoped evidence without reading the current files.
set -euo pipefail

AGENT="${1:-claude-code}"
PROVIDER="${2:-anthropic}"
INPUT="$(cat)"
command -v jq >/dev/null 2>&1 || { printf '%s\n' 'AtoAxis: producer_capture_failure; jq required' >&2; exit 1; }

WAKACLOCK_BIN="${WAKACLOCK_CLI_PATH:-}"
if [ -z "$WAKACLOCK_BIN" ] && [ -f "${HOME}/.wakaclock/cli-path" ]; then
  WAKACLOCK_BIN="$(tr -d '\r\n' < "${HOME}/.wakaclock/cli-path")"
fi
WAKACLOCK_BIN="${WAKACLOCK_BIN:-wakaclock}"

CWD="$(jq -r '.cwd // .tool_input.dir_path // .tool_input.cwd // empty' <<<"$INPUT" 2>/dev/null || true)"
[ -n "$CWD" ] && [ -d "$CWD" ] || CWD="$PWD"
SESSION_ID="$(jq -r '.session_id // .sessionId // empty' <<<"$INPUT" 2>/dev/null || true)"
CALL_ID="$(jq -r '.tool_use_id // .toolUseId // .call_id // .callId // .tool_call_id // .toolCallId // empty' <<<"$INPUT" 2>/dev/null || true)"
TOOL_NAME="$(jq -r '.tool_name // .toolName // empty' <<<"$INPUT" 2>/dev/null || true)"
AI_MODEL="$(jq -r '.model // .model_name // .model_id // .context.model // empty' <<<"$INPUT" 2>/dev/null || true)"
# A shell call may `cd` between the Pre and Post hooks, so the working directory
# cannot be part of the identity once the provider gave us a call ID. Without a
# call ID the previous material is kept.
if [ -n "$CALL_ID" ]; then
  KEY_MATERIAL="${AGENT}||${SESSION_ID}|${CALL_ID}"
else
  KEY_MATERIAL="${AGENT}|${CWD}|${SESSION_ID}|${TOOL_NAME}"
fi
hash_material() {
  local material="$1"
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$material" | shasum -a 256 | cut -c1-40
  elif command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$material" | sha256sum | cut -c1-40
  elif command -v cksum >/dev/null 2>&1; then
    printf '%s' "$material" | cksum | awk '{print $1":"$2}'
  else
    printf 'unhashed-%s' "$$"
  fi
}
TOOL_EVENT_ID="${AGENT}-tool-$(hash_material "$KEY_MATERIAL")"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMMON_DIR="${WAKACLOCK_AGENT_COMMON_DIR:-${SCRIPT_DIR}/../common}"
PRODUCER="${COMMON_DIR}/tool-boundary-producer.py"
if ! command -v python3 >/dev/null 2>&1 || [ ! -r "$PRODUCER" ]; then
  printf '%s\n' 'AtoAxis: producer_capture_failure; durable boundary helper required' >&2
  exit 1
fi

jq -cn \
  --arg tool_event_id "$TOOL_EVENT_ID" \
  --arg agent "$AGENT" \
  --arg provider "$PROVIDER" \
  --arg model "$AI_MODEL" \
  --arg session_id "$SESSION_ID" \
  --arg call_id "$CALL_ID" \
  --arg tool "$TOOL_NAME" \
  --arg cwd "$CWD" \
  '{tool_event_id:$tool_event_id,agent:$agent,provider:(if $provider=="" then null else $provider end),model:(if $model=="" then null else $model end),session_id:(if $session_id=="" then null else $session_id end),tool:(if $tool=="" then null else $tool end),transport:"shell_hook",cwd:$cwd,_replay_call_id:$call_id}' \
  | python3 "$PRODUCER" --phase after --cli "$WAKACLOCK_BIN" --surface "${WAKACLOCK_PRODUCER_SURFACE:-cli}" || exit 1

# Claude Code has a transcript parser; reconcile it after each completed tool
# while keeping the invocation bounded and fail-open.
"$WAKACLOCK_BIN" sync --agent claude-code --automatic --json >/dev/null 2>&1 || true

exit 0
