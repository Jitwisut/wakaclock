#!/usr/bin/env bash
set -eu

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/atoaxis-claude.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
export ATOAXIS_PRODUCER_HOME="$TMP/producer-home"
mkdir -p "$ATOAXIS_PRODUCER_HOME"
MOCK="$TMP/wakaclock"
CAPTURE="$TMP/capture.log"
cat >"$MOCK" <<'MOCK'
#!/usr/bin/env bash
if [ "${1:-}" = journal-scope ]; then
  printf '%s\n' '{"schema_version":1,"owner_confirmed":true,"capabilities":["tool_boundary_durable_v1"],"scope_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'
  exit 0
fi
printf 'ARGS:%s\n' "$*" >>"$ATOAXIS_CAPTURE"
cat >>"$ATOAXIS_CAPTURE"
printf '\n' >>"$ATOAXIS_CAPTURE"
MOCK
chmod +x "$MOCK"

mkdir -p "$TMP/repo/src"
FILE="$TMP/repo/src/app.ts"
printf 'one\r\ntwo\r\nprivate source must not leave hook — ไทย\r\n' > "$FILE"
PAYLOAD="$(jq -cn --arg cwd "$TMP/repo" --rawfile content "$FILE" \
  '{session_id:"s1",tool_use_id:"toolu1",cwd:$cwd,tool_name:"Write",tool_input:{file_path:"src/app.ts",content:$content}}')"
printf '%s' "$PAYLOAD" | ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/heartbeat.sh"

grep -q '"agent":"claude-code"' "$CAPTURE"
grep -q '"lines_added":3' "$CAPTURE"
grep -q '"lines_deleted":0' "$CAPTURE"
grep -q '"producer_version":1' "$CAPTURE"
# The raw tool-use ID is the dedup key shared with the transcript; the event ID keeps
# its digest form so retries of hooks from older installs stay idempotent.
EXPECTED_HASH="$(printf '%s' "s1|toolu1|$FILE" | shasum -a 256 | cut -c1-40)"
grep -q "\"event_id\":\"claude-code-${EXPECTED_HASH}\"" "$CAPTURE"
grep -E -q '"tool_(call|event)_id":"toolu1"' "$CAPTURE"
EXPECTED_FINGERPRINT="sha256:$(shasum -a 256 "$FILE" | cut -d' ' -f1)"
grep -Fq "\"authorship_fingerprint\":\"$EXPECTED_FINGERPRINT\"" "$CAPTURE"
grep -Fq '"authorship_proof_version":1' "$CAPTURE"
if grep -q '"content_fingerprint"' "$CAPTURE"; then
  echo 'display evidence reached the timing matcher' >&2
  exit 1
fi
if grep -q 'private source' "$CAPTURE"; then
  echo "privacy failure: Claude content reached broker" >&2
  exit 1
fi
printf '\377' > "$TMP/not-utf8"
truncate -s 524289 "$TMP/too-large"
ln -s "$FILE" "$TMP/symlink"
for ignored in "$TMP/not-utf8" "$TMP/too-large" "$TMP/symlink" "$TMP/missing"; do
  test -z "$(printf '%s' "$PAYLOAD" | python3 "$ROOT/scripts/authorship-fingerprint.py" "$ignored")"
done
printf '%s' "$PAYLOAD" | jq '.tool_input.content = "another edit"' |
  python3 "$ROOT/scripts/authorship-fingerprint.py" "$FILE" > "$TMP/changed-hash"
test ! -s "$TMP/changed-hash"
EDIT="$TMP/edit.ts"
printf 'new\r\n' > "$EDIT"
EDIT_PAYLOAD="$(jq -cn '{tool_name:"Edit",tool_input:{old_string:"old",new_string:"new"},tool_response:{originalFile:"old\r\n"}}')"
expected="sha256:$(shasum -a 256 "$EDIT" | cut -d' ' -f1)"
test "$(printf '%s' "$EDIT_PAYLOAD" | python3 "$ROOT/scripts/authorship-fingerprint.py" "$EDIT")" = "$expected"
for change in 'del(.tool_response)' '.tool_response.originalFile = "old old"' '.tool_response.userModified = true' '.tool_name = "MultiEdit"'; do
  test -z "$(printf '%s' "$EDIT_PAYLOAD" | jq "$change" | python3 "$ROOT/scripts/authorship-fingerprint.py" "$EDIT")"
done
test -z "$(python3 "$ROOT/scripts/authorship-fingerprint.py" "$EDIT" </dev/null)"
printf '%s' '{"session_id":"s1","tool_use_id":"failed-shell","tool_name":"Bash","tool_input":{"command":"secret command"}}' \
  | ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/tool-abort.sh"
grep -q 'ai producer-batch --json' "$CAPTURE"
grep -q '"phase":"abort"' "$CAPTURE"
if grep -q '"tool_event_id":"failed-shell"' "$CAPTURE"; then
  echo "cleanup failure: raw Claude call ID was sent instead of the snapshot identity" >&2
  exit 1
fi
grep -q '"tool_event_id":"claude-code-tool-' "$CAPTURE"
if grep -q 'secret command' "$CAPTURE"; then
  echo "privacy failure: failed Claude tool payload reached CLI" >&2
  exit 1
fi

check_session_hook() {
  local phase="$1"
  : >"$CAPTURE"
  ATOAXIS_CLIENT_ID= ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" \
    "$ROOT/scripts/session-${phase}.sh"
  if ! sed -n '/^{/p' "$CAPTURE" | jq -e --arg kind "session_${phase}" '
    (.records | length == 1) and
    (.records[0] | .kind == $kind and .adapter_id == "claude-code" and
      .metadata.session_id == "s1" and .metadata.agent == "claude-code")
  ' >/dev/null; then
    echo "session $phase did not hand off Claude Code metadata" >&2
    return 1
  fi
  test "$(grep -Fxc 'ARGS:sync --agent claude-code --automatic --json' "$CAPTURE")" -eq 1
  if grep -q 'do not forward' "$CAPTURE"; then
    echo "privacy failure: session payload reached CLI" >&2
    return 1
  fi
}

jq -cn --arg cwd "$TMP/repo" '{
  session_id:"s1", transcript_path:($cwd + "/session.jsonl"), cwd:$cwd,
  hook_event_name:"SessionStart", permission_mode:"default",
  source:"startup", model:"claude-sonnet", prompt:"do not forward"
}' | check_session_hook start
jq -cn --arg cwd "$TMP/repo" '{
  session_id:"s1", transcript_path:($cwd + "/session.jsonl"), cwd:$cwd,
  hook_event_name:"SessionEnd", permission_mode:"default", reason:"other"
}' | check_session_hook end

# Claude internal files (~/.claude/*) must be skipped so they never fail
# broker project_root validation or pollute coding heartbeats.
FAKE_HOME="$TMP/fake-home"
mkdir -p "$FAKE_HOME/.claude/projects/demo/memory"
CLAUDE_MEM="$FAKE_HOME/.claude/projects/demo/memory/note.md"
printf 'memory note\n' > "$CLAUDE_MEM"
: >"$CAPTURE"
jq -cn --arg cwd "$TMP/repo" --arg path "$CLAUDE_MEM" '{
  session_id:"s1", tool_use_id:"toolu-mem", cwd:$cwd,
  tool_name:"Write", tool_input:{file_path:$path, content:"memory note\n"}
}' | HOME="$FAKE_HOME" ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/heartbeat.sh"
if [ -s "$CAPTURE" ]; then
  echo "expected ~/.claude internal file to be skipped" >&2
  exit 1
fi

# Scratch files under /tmp or /private/tmp outside the active project must be skipped.
SCRATCH_ROOT="$TMP/scratch-project"
mkdir -p "$SCRATCH_ROOT"
: >"$CAPTURE"
jq -cn --arg cwd "$SCRATCH_ROOT" '{
  session_id:"s1", tool_use_id:"toolu-tmp", cwd:$cwd,
  tool_name:"Write", tool_input:{file_path:"/tmp/claude-scratch-test.sh", content:"echo hi\n"}
}' | ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/heartbeat.sh"
if [ -s "$CAPTURE" ]; then
  echo "expected out-of-project /tmp scratch file to be skipped" >&2
  exit 1
fi
: >"$CAPTURE"
jq -cn --arg cwd "$SCRATCH_ROOT" '{
  session_id:"s1", tool_use_id:"toolu-ptmp", cwd:$cwd,
  tool_name:"Write", tool_input:{file_path:"/private/tmp/claude-501/scratch.sh", content:"echo hi\n"}
}' | ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/heartbeat.sh"
if [ -s "$CAPTURE" ]; then
  echo "expected out-of-project /private/tmp scratch file to be skipped" >&2
  exit 1
fi

# Cross-repo edit into a prefix-similar sibling repo (example-db vs example-db-repo)
# must re-anchor project_root to the edited file's workspace so entity is inside project_root.
mkdir -p "$TMP/projects/example-db" "$TMP/projects/example-db-repo/src"
git -C "$TMP/projects/example-db-repo" init -q
SIBLING_FILE="$TMP/projects/example-db-repo/src/index.html"
printf '<h1>hi</h1>\n' > "$SIBLING_FILE"
: >"$CAPTURE"
jq -cn --arg cwd "$TMP/projects/example-db" --arg path "$SIBLING_FILE" '{
  session_id:"s1", tool_use_id:"toolu-sibling", cwd:$cwd,
  tool_name:"Write", tool_input:{file_path:$path, content:"<h1>hi</h1>\n"}
}' | ATOAXIS_CAPTURE="$CAPTURE" WAKACLOCK_CLI_PATH="$MOCK" "$ROOT/scripts/heartbeat.sh"
EXPECTED_SIBLING_ROOT="$(printf '%s' "$TMP/projects/example-db-repo" | sed 's|//*|/|g')"
if ! sed -n '/^{/p' "$CAPTURE" | jq -e --arg root "$EXPECTED_SIBLING_ROOT" --arg ent "$SIBLING_FILE" '
  (.records | length == 1) and
  (.records[0].kind == "file_mutation") and
  (.records[0].metadata.entity == $ent) and
  (.records[0].metadata.project_root == $root)
' >/dev/null; then
  echo "expected cross-repo edit to re-anchor project_root to sibling repo" >&2
  cat "$CAPTURE" >&2
  exit 1
fi

# One Bash invocation can change cwd. All three phases must keep its native identity.
mkdir -p "$TMP/check"
cat > "$TMP/check/tool-boundary-producer.py" <<'PYTHON'
import json, sys
print(json.load(sys.stdin)["tool_event_id"])
PYTHON
boundary_id() {
  jq -cn --arg cwd "$2" --arg session "$3" --arg call "$4" \
    '{cwd:$cwd, session_id:$session, tool_use_id:$call, tool_name:"Bash"}' \
    | WAKACLOCK_AGENT_COMMON_DIR="$TMP/check" "$ROOT/scripts/$1.sh"
}
before="$(boundary_id git-sweep-before "$TMP/repo" s1 first)"
test -n "$before"
test "$before" = "$(boundary_id git-sweep-after "$TMP/repo/src" s1 first)"
test "$before" = "$(boundary_id tool-abort "$TMP/repo/src" s1 first)"
test "$before" != "$(boundary_id git-sweep-after "$TMP/repo" s2 first)"
test "$before" != "$(boundary_id git-sweep-after "$TMP/repo" s1 second)"
test "$(boundary_id git-sweep-before "$TMP/repo" s1 '')" != "$(boundary_id git-sweep-after "$TMP/repo/src" s1 '')"

echo "claude heartbeat ok"
