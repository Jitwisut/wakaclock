#!/usr/bin/env python3
"""Metadata-only native hook spool. Provider stdout is neutral, never a durable ACK."""
import argparse
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid
sys.dont_write_bytecode = True
from datetime import datetime, timezone

FIELDS = {
    "claude-code": ("hook_event_name", "session_id", "cwd", "tool_use_id", "timestamp"),
    "copilot": ("hook_event_name", "session_id", "cwd", "tool_use_id", "timestamp"),
    "gemini-cli": ("hook_event_name", "session_id", "cwd", "timestamp"),
    "cursor": ("hook_event_name", "conversation_id", "generation_id", "timestamp"),
    "cline": ("hookName", "taskId", "timestamp"),
    "kimi-code-cli": ("hook_event_name", "session_id", "cwd", "tool_call_id", "timestamp"),
    "kilo-code": ("hook_event_name", "sessionID", "callID", "directory", "timestamp"),
    "antigravity": ("hook_event_name", "conversationId", "timestamp"),
    "opencode": ("hook_event_name", "sessionID", "callID", "directory", "timestamp"),
}

def safe_path(path):
    # Allow macOS's fixed system aliases, never producer-controlled redirects.
    for parent in [path, *path.parents]:
        if parent.is_symlink() and not (sys.platform == "darwin" and str(parent) in ("/var", "/tmp", "/etc") and str(parent.resolve()) == "/private" + str(parent)):
            raise ValueError("producer_symlink_refused")
    return path


def sync_dir(directory):
    if os.name != "nt":
        fd = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def durable_file(path, data):
    safe_path(path)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb", closefd=False) as output:
            output.write(data)
            output.flush()
            os.fsync(fd)
    finally:
        os.close(fd)
    sync_dir(path.parent)


def sanitize(adapter, raw):
    if adapter not in FIELDS or not isinstance(raw, dict):
        raise ValueError("producer_contract_unknown")
    metadata = {}
    for key in FIELDS[adapter]:
        if key in raw:
            if not isinstance(raw[key], str) or len(raw[key]) > 4096:
                raise ValueError("producer_metadata_invalid")
            metadata[key] = raw[key]
    for key in ("workspace_roots", "workspaceRoots"):
        if key in raw and adapter in ("cursor", "cline"):
            if not isinstance(raw[key], list) or any(not isinstance(v, str) or len(v) > 4096 for v in raw[key]):
                raise ValueError("producer_metadata_invalid")
            metadata[key] = raw[key]
    if adapter == "cline" and isinstance(raw.get("postToolUse"), dict) and isinstance(raw["postToolUse"].get("success"), bool):
        metadata["postToolUse"] = {"success": raw["postToolUse"]["success"]}
    if adapter == "antigravity":
        if "workspacePaths" in raw:
            roots = raw["workspacePaths"]
            if not isinstance(roots, list) or any(not isinstance(v, str) or len(v) > 4096 for v in roots): raise ValueError("producer_metadata_invalid")
            metadata["workspacePaths"] = roots
        for key in ("stepIdx", "invocationNum", "executionNum"):
            if key in raw:
                if type(raw[key]) is not int or not 0 <= raw[key] <= 9007199254740991: raise ValueError("producer_metadata_invalid")
                metadata[key] = raw[key]
        if "fullyIdle" in raw:
            if not isinstance(raw["fullyIdle"], bool): raise ValueError("producer_metadata_invalid")
            metadata["fullyIdle"] = raw["fullyIdle"]
        metadata["failed"] = bool(raw.get("error"))
    if adapter == "cline" and isinstance(metadata.get("timestamp"),str) and metadata["timestamp"].isdigit():
        # Cline v4 sends milliseconds since epoch as a string. Preserve that
        # instant, and let context use it instead of today's branch on replay.
        metadata["timestamp"] = datetime.fromtimestamp(int(metadata["timestamp"])/1000,timezone.utc).isoformat().replace("+00:00","Z")
    return metadata


def needs_workspace(record):
    # The native activity adapter requires one absolute workspace. Only the
    # explicitly empty list is quarantined here. Other contracts stay unchanged.
    return record["adapter_id"] == "antigravity" and record["metadata"].get("workspacePaths") == []


def retain(profile, raw, home):
    if profile.get("schema_version") != 1 or profile.get("adapter_id") not in FIELDS or profile.get("execution_surface") not in ("cli", "ide", "desktop", "inline"):
        raise ValueError("producer_profile_invalid")
    scope = profile.get("scope_id", "")
    if len(scope) != 64 or any(c not in "0123456789abcdef" for c in scope):
        raise ValueError("producer_scope_unconfirmed")
    runtime_path = safe_path(home / ".wakaclock/runtime-desired.json")
    if runtime_path.exists():
        runtime = json.loads(runtime_path.read_text())
        if runtime.get("schema_version") != 1 or not isinstance(runtime.get("desired"), dict):
            raise ValueError("producer_runtime_unconfirmed")
        if runtime["desired"].get("capture") is False:
            return None
    metadata = sanitize(profile["adapter_id"], raw)
    observed = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    # Native timestamp is immutable on retries; a missing timestamp is observed
    # once before disk acceptance, never reconstructed during replay.
    identity = str(uuid.uuid4())
    record = {"schema_version": 1, "scope_id": scope, "adapter_id": profile["adapter_id"],
              "execution_surface": profile["execution_surface"], "observation_id": identity,
              "observed_at": observed, "metadata": metadata}
    encoded = json.dumps(record, separators=(",", ":")).encode()
    directory = safe_path(home / ".wakaclock/native-producer-spool" / scope)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    safe_path(directory)
    # Persist newly created scope/root directory entries as well as file bytes.
    for parent in (directory.parent, directory.parent.parent, home):
        sync_dir(parent)
    if needs_workspace(record):
        # Keep the original identity and timestamp for review. A normal retry
        # cannot supply a workspace that was absent at observation time.
        directory = safe_path(home / ".wakaclock/native-producer-unresolved" / scope)
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        safe_path(directory)
        sync_dir(directory.parent)
        sync_dir(directory.parent.parent)
    file = directory / (identity + ".json")
    spec = importlib.util.spec_from_file_location('context_producer', Path(__file__).with_name('context-producer.py'))
    context = importlib.util.module_from_spec(spec); spec.loader.exec_module(context)
    context.retain(record, metadata, home, __import__("types").SimpleNamespace(safe_path=safe_path, durable_file=durable_file, sync_dir=sync_dir))
    durable_file(file, encoded)
    return file, record


ANTIGRAVITY_SURFACES = ("antigravity", "antigravity-ide", "antigravity-cli", "antigravity-acp")
ANTIGRAVITY_EDIT_TOOLS = (
    "edit_file",
    "write_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
)
ANTIGRAVITY_HOOK_PREFIX = "antigravity-hook-v1"


def _decode_arg_str(value):
    if not isinstance(value, str):
        return None
    if value.startswith('"'):
        try:
            decoded = json.loads(value)
            if isinstance(decoded, str):
                return decoded
        except ValueError:
            pass
    return value


def _decode_arg_bool(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        stripped = value.strip()
        if stripped == "true":
            return True
        if stripped == "false":
            return False
    return None


def _count_lines(text):
    if not text:
        return 0
    return len(text.splitlines())


def _is_antigravity_internal_path(path_str):
    parts = Path(path_str).parts
    for idx in range(len(parts) - 1):
        if parts[idx] == ".gemini" and parts[idx + 1] in ANTIGRAVITY_SURFACES:
            return True
    return False


def _path_is_within(child, root):
    if not child or not root:
        return False
    try:
        return os.path.commonpath([child, root]) == root
    except ValueError:
        return False


def _git_toplevel(directory):
    try:
        res = subprocess.run(
            ["git", "-C", directory, "rev-parse", "--show-toplevel"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=2,
            check=False,
        )
        if res.returncode == 0:
            top = res.stdout.decode("utf-8", "ignore").strip()
            if top and os.path.isabs(top):
                return os.path.normpath(top)
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None


def _align_prefix(entity, root):
    if _path_is_within(entity, root):
        return root
    if root.startswith("/private/") and _path_is_within(entity, root[len("/private"):]):
        return root[len("/private"):]
    if entity.startswith("/private/") and _path_is_within(entity, "/private" + root):
        return "/private" + root
    return None


def _resolve_antigravity_project_root(entity, raw):
    candidates = []
    roots = raw.get("workspacePaths")
    if isinstance(roots, list):
        for r in roots:
            if isinstance(r, str) and os.path.isabs(r):
                candidates.append(os.path.normpath(r))
    if isinstance(raw.get("cwd"), str) and os.path.isabs(raw["cwd"]):
        candidates.append(os.path.normpath(raw["cwd"]))
    # Prefer the deepest matching workspace/cwd candidate.
    matched = [m for c in candidates for m in (_align_prefix(entity, c),) if m]
    if matched:
        return max(matched, key=len)
    parent = os.path.dirname(entity)
    if parent and os.path.isdir(parent):
        git_root = _git_toplevel(parent)
        if git_root:
            aligned = _align_prefix(entity, git_root)
            if aligned:
                return aligned
    if entity.startswith(("/tmp/", "/private/tmp/")):
        return False  # scratch file outside any workspace/git repo -> skip
    return None


def _antigravity_line_delta(tool_name, args):
    if tool_name == "edit_file":
        edits = args.get("Edits")
        if edits is not None:
            if isinstance(edits, str):
                try:
                    edits = json.loads(edits)
                except ValueError:
                    return None, None
            if not isinstance(edits, list):
                return None, None
            added, deleted = 0, 0
            for item in edits:
                if not isinstance(item, dict):
                    return None, None
                target = _decode_arg_str(item.get("Target"))
                repl = _decode_arg_str(item.get("Replacement"))
                if target is None or repl is None:
                    return None, None
                added += _count_lines(repl)
                deleted += _count_lines(target)
            return added, deleted
        target = _decode_arg_str(args.get("Target"))
        repl = _decode_arg_str(args.get("Replacement"))
        if target is None or repl is None:
            return None, None
        return _count_lines(repl), _count_lines(target)
    if tool_name in ("write_file", "write_to_file"):
        content = _decode_arg_str(args.get("Content") if args.get("Content") is not None else args.get("CodeContent"))
        if content is None:
            return None, None
        return _count_lines(content), 0
    if tool_name == "replace_file_content":
        target = _decode_arg_str(args.get("TargetContent"))
        repl = _decode_arg_str(args.get("ReplacementContent"))
        if target is None or repl is None:
            return None, None
        return _count_lines(repl), _count_lines(target)
    if tool_name == "multi_replace_file_content":
        chunks = args.get("ReplacementChunks")
        if isinstance(chunks, str):
            try:
                chunks = json.loads(chunks)
            except ValueError:
                return None, None
        if not isinstance(chunks, list):
            return None, None
        added, deleted = 0, 0
        for chunk in chunks:
            if not isinstance(chunk, dict):
                return None, None
            target = _decode_arg_str(chunk.get("TargetContent"))
            repl = _decode_arg_str(chunk.get("ReplacementContent"))
            if target is None or repl is None:
                return None, None
            added += _count_lines(repl)
            deleted += _count_lines(target)
        return added, deleted
    return None, None


def build_antigravity_file_mutation(profile, raw, observed):
    """Extract metadata-only BrokerEventV1 for Antigravity file edits/creates.
    Returns None for non-edit tools, failed calls, internal .gemini artifacts,
    or unresolvable/scratch paths. Prompt/source content never leaves this function."""
    if profile.get("adapter_id") != "antigravity":
        return None
    if raw.get("hook_event_name") != "PostToolUse" or raw.get("error"):
        return None
    tool_call = raw.get("toolCall")
    if not isinstance(tool_call, dict):
        return None
    tool_name = tool_call.get("name")
    if tool_name not in ANTIGRAVITY_EDIT_TOOLS:
        return None
    args = tool_call.get("args")
    if not isinstance(args, dict):
        return None
    raw_path = _decode_arg_str(args.get("Path") if args.get("Path") is not None else args.get("TargetFile"))
    if not raw_path or len(raw_path) > 4096:
        return None
    if not os.path.isabs(raw_path):
        base = raw.get("cwd")
        if not isinstance(base, str) or not os.path.isabs(base):
            roots = raw.get("workspacePaths")
            base = roots[0] if isinstance(roots, list) and len(roots) == 1 and isinstance(roots[0], str) else None
        if not base or not os.path.isabs(base):
            return None
        raw_path = os.path.join(base, raw_path)
    entity = os.path.normpath(raw_path)
    if not os.path.isabs(entity) or _is_antigravity_internal_path(entity):
        return None
    project_root = _resolve_antigravity_project_root(entity, raw)
    if project_root is False:
        return None
    session_id = raw.get("conversationId")
    step_idx = raw.get("stepIdx")
    if not isinstance(session_id, str) or not session_id or len(session_id) > 256:
        return None
    if type(step_idx) is not int or not 0 <= step_idx <= 9007199254740991:
        return None
    lines_added, lines_deleted = _antigravity_line_delta(tool_name, args)
    if lines_added == 0 and lines_deleted == 0:
        return None
    change_kind = "modify"
    if tool_name in ("write_file", "write_to_file") and _decode_arg_bool(args.get("Overwrite")) is False:
        change_kind = "create"
    operation_id = "{0}:{1}".format(session_id, step_idx)
    event_id = "{0}:{1}".format(
        ANTIGRAVITY_HOOK_PREFIX,
        uuid.uuid5(uuid.NAMESPACE_OID, "{0}|{1}|{2}".format(ANTIGRAVITY_HOOK_PREFIX, operation_id, entity)),
    )
    model = raw.get("modelName")
    if not isinstance(model, str) or not model or model == "auto" or len(model) > 256 or model.startswith(("{", "[")):
        model = None
    metadata = {
        "schema_version": 1,
        "producer_version": 1,
        "event_type": "file_change",
        "event_id": event_id,
        "occurred_at": observed,
        "entity": entity,
        "project_root": project_root,
        "change_kind": change_kind,
        "agent": "antigravity",
        "session_id": session_id,
        "source": "agent_hook",
        "confidence": "verified",
        "transport": "native_plugin",
        "tool": tool_name,
        "tool_event_id": operation_id,
        "producer_surface": profile["execution_surface"],
    }
    if model is not None:
        metadata["model"] = model
    if lines_added is not None:
        metadata["lines_added"] = lines_added
    if lines_deleted is not None:
        metadata["lines_deleted"] = lines_deleted
    return metadata


def emit_antigravity_file_mutation(profile, raw, observed, home):
    metadata = build_antigravity_file_mutation(profile, raw, observed)
    if metadata is None:
        return None
    scope = profile.get("scope_id", "")
    encoded = json.dumps(metadata, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()
    record = {
        "schema_version": 2,
        "scope_id": scope,
        "adapter_id": "antigravity",
        "execution_surface": profile["execution_surface"],
        "observation_id": str(uuid.uuid4()),
        "observed_at": observed,
        "kind": "file_mutation",
        "payload_hash": hashlib.sha256(encoded).hexdigest(),
        "metadata": metadata,
    }
    directory = safe_path(home / ".wakaclock/native-producer-spool" / scope)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    safe_path(directory)
    file = directory / (record["observation_id"] + ".json")
    durable_file(file, json.dumps(record, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode())
    try:
        result = subprocess.run(
            [profile["cli_path"], "ai", "producer-batch", "--json"],
            input=json.dumps({"schema_version": 2, "records": [record]}, ensure_ascii=False, separators=(",", ":")).encode(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=8,
            check=False,
        )
        ack = json.loads(result.stdout) if result.returncode == 0 and len(result.stdout) < 16384 else {}
        proof = next(iter(ack.get("results", [])), {})
        if (
            proof.get("status") in ("accepted", "duplicate")
            and proof.get("durable") is True
            and proof.get("id") == record["observation_id"]
            and proof.get("payload_hash") == record["payload_hash"]
        ):
            return "cli_durable_observed"
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return "handoff_pending"


def run(profile, raw, home):
    retained = retain(profile, raw, home)
    if retained is None:
        return "paused_by_user"
    file, record = retained
    if profile.get("adapter_id") == "antigravity":
        try:
            emit_antigravity_file_mutation(profile, raw, record["observed_at"], home)
        except Exception:
            pass
    if needs_workspace(record):
        return "workspace_unresolved"
    try:
        result = subprocess.run([profile["cli_path"], "ai", "activity-hook", "--adapter", profile["adapter_id"],
                                 "--surface", profile["execution_surface"], "--scope-id", profile["scope_id"],
                                 "--observation-id", record["observation_id"], "--observed-at", record["observed_at"]],
                                input=json.dumps(record["metadata"]).encode(), stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=8, check=False)
        if len(result.stdout) > 16384:
            return "handoff_pending"
        ack = json.loads(result.stdout).get("acknowledgement", {})
        # The collector validates/replays the exact retained identity. Immediate
        # stdout alone cannot safely prove marker equivalence here, so it never
        # deletes the spool; its durable inbox receipt is checked by the worker.
        if result.returncode == 0 and ack.get("durable") is True and ack.get("status") in ("accepted", "duplicate"):
            return "handoff_observed"
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return "handoff_pending"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", required=True)
    parser.add_argument("--event", choices=["PostToolUse", "PostInvocation", "Stop"])
    args = parser.parse_args()
    adapter = None
    try:
        profile = json.loads(safe_path(Path(args.profile)).read_text())
        adapter = profile.get("adapter_id")
        raw = sys.stdin.buffer.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError("producer_input_too_large")
        payload = json.loads(raw)
        if args.event:
            if adapter != "antigravity": raise ValueError("producer_event_override_refused")
            payload["hook_event_name"] = args.event
        status = run(profile, payload, Path.home())
        if status == "workspace_unresolved":
            print("AtoAxis: workspace unavailable, marker retained for review", file=sys.stderr)
        if status == "handoff_pending":
            print("AtoAxis: activity_handoff_pending", file=sys.stderr)
    except Exception:
        print("AtoAxis: activity_capture_unconfirmed", file=sys.stderr)
    print(json.dumps({"cancel": False} if adapter == "cline" else {}))

if __name__ == "__main__":
    main()
