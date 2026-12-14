#!/usr/bin/env python3
"""Acknowledge one owner-reviewed Claude Code boundary loss.

Use only for the two reviewed December 11 incidents. Supply the exact scope,
pair, both payload hashes, and failed phase. Dry run and apply also require the
matching local transcript and capture database. Apply requires a new backup
file in a private directory and an already migrated broker database. Rollback
uses that backup to revoke the receipt, retaining the original evidence.
"""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import time


AUDIT_TABLE = "broker_tool_boundary_loss_acknowledgements"
MEASUREMENT_ERROR = "tool_boundary_measurement_unavailable"
PAIR_ERROR = "producer_measurement_unavailable"
MAX_BACKUP_BYTES = 40 * 1024 * 1024
RECEIPT_EVIDENCE_COLUMNS = (
    "before_observation_id", "before_payload_hash", "before_semantic_hash",
    "after_observation_id", "after_payload_hash", "after_semantic_hash",
    "failed_phase", "activity_start_id", "activity_end_id", "backup_hash",
)


class ReviewError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise ReviewError(message)


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def hex_hash(value):
    if len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise argparse.ArgumentTypeError("expected a lowercase SHA-256 hash")
    return value


def connect(path, mode):
    conn = sqlite3.connect(path.absolute().as_uri() + f"?mode={mode}", uri=True,
                           isolation_level=None, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def parse_boundary(row, phase, expected_hash, args):
    require(row["phase"] == phase and row["payload_hash"] == expected_hash
            and row["payload_pruned"] == 0, "boundary phase, payload hash, or retention mismatch")
    raw = row["observation_json"]
    require(digest(raw.encode("utf-8")) == row["semantic_hash"], "boundary semantic hash mismatch")
    observation = json.loads(raw)
    metadata = observation["metadata"]
    require(observation["schema_version"] == 2 and observation["scope_id"] == args.scope
            and observation["adapter_id"] == "claude-code" and observation["execution_surface"] == "cli"
            and observation["observation_id"] == row["observation_id"]
            and observation["kind"] == "tool_boundary" and observation["payload_hash"] == expected_hash
            and digest(encoded(metadata)) == expected_hash and metadata["boundary_version"] == 1
            and metadata["phase"] == phase, "boundary identity or metadata hash mismatch")
    hook = metadata["input"]
    require(hook["agent"] == "claude-code" and hook["tool"] == "Bash"
            and hook["transport"] == "shell_hook" and hook["session_id"]
            and Path(hook["cwd"]).is_absolute() and metadata["numstat"] == {},
            "boundary is outside the reviewed Claude Code Bash case")
    snapshot = metadata["snapshot"]
    if phase == args.failed_phase:
        require(metadata["measurement_error"] == MEASUREMENT_ERROR and snapshot is None,
                "failed phase lacks the expected unavailable measurement proof")
    else:
        require(metadata["measurement_error"] is None and isinstance(snapshot, dict)
                and snapshot["git_backed"] is False and isinstance(snapshot["files"], dict)
                and bool(snapshot["files"]) and snapshot["tool_event_id"] == hook["tool_event_id"]
                and snapshot["session_id"] == hook["session_id"] and snapshot["agent"] == hook["agent"]
                and snapshot["workspace_root"] == hook["cwd"] and snapshot["started_at"] == observation["observed_at"],
                "companion phase lacks its original complete non-Git snapshot")
    observed_at = datetime.fromisoformat(observation["observed_at"].replace("Z", "+00:00"))
    require(observed_at.tzinfo is not None, "boundary lacks its original timezone")
    return hook, observed_at


def inspect_pair(broker, args):
    identity = (args.scope, args.pair)
    pair = broker.execute("SELECT * FROM broker_tool_pairs WHERE scope_id=? AND pair_id=?", identity).fetchone()
    require(pair is not None and pair["status"] == "unavailable" and pair["last_error_code"] == PAIR_ERROR
            and pair["batch_json"] is None and pair["next_event_index"] == 0 and pair["attempt_count"] == 0,
            "pair does not have the reviewed unmaterialized failure")
    rows = broker.execute("SELECT * FROM broker_tool_boundaries WHERE scope_id=? AND pair_id=? ORDER BY phase DESC",
                          identity).fetchall()
    require(len(rows) == 2, "pair lacks exactly two original observations")
    before, after = rows
    hook, started_at = parse_boundary(before, "before", args.before_hash, args)
    other, ended_at = parse_boundary(after, "after", args.after_hash, args)
    require(started_at <= ended_at, "boundary clock ordering is invalid")
    require(all(hook[k] == other[k] for k in ("agent", "session_id", "tool_event_id", "tool", "cwd", "transport")),
            "before and after describe different calls")
    require(digest(encoded([args.scope, "claude-code", "cli", hook["session_id"], hook["tool_event_id"]]))
            == args.pair, "tool identity does not match the pair")
    existing_edit = broker.execute(
        "SELECT EXISTS(SELECT 1 FROM broker_events WHERE scope_id=? "
        "AND json_extract(normalized_payload_json,'$.agent')='claude-code' "
        "AND json_extract(normalized_payload_json,'$.tool_event_id')=?)",
        (args.scope, hook["tool_event_id"]),
    ).fetchone()[0]
    require(not existing_edit, "matching broker file-change evidence exists")
    return {"pair": dict(pair), "boundaries": [dict(row) for row in rows]}, hook


def transcript_call(transcript, hook):
    # The historical Claude hook included cwd in its provider-call identity.
    prefix = f"claude-code|{hook['cwd']}|{hook['session_id']}|"
    starts, ends = set(), []
    with transcript.open("rb") as stream:
        for line in stream:
            try:
                record = json.loads(line)
            except ValueError:
                continue
            if not isinstance(record, dict) or record.get("sessionId") != hook["session_id"]:
                continue
            message = record.get("message")
            blocks = message.get("content") if isinstance(message, dict) else None
            if not isinstance(blocks, list):
                continue
            for block in blocks:
                if not isinstance(block, dict) or block.get("type") not in ("tool_use", "tool_result"):
                    continue
                is_start = block["type"] == "tool_use"
                call = block.get("id" if is_start else "tool_use_id")
                if not isinstance(call, str) or not call:
                    continue
                if "claude-code-tool-" + digest((prefix + call).encode("utf-8"))[:40] != hook["tool_event_id"]:
                    continue
                if is_start and block.get("name") == "Bash":
                    starts.add(call)
                if not is_start:
                    ends.append((call, block.get("is_error")))
    require(len(starts) == 1 and len(ends) == 1 and ends[0][0] in starts
            and (ends[0][1] is False or ends[0][1] is None),
            "transcript lacks one exact successful Bash call")
    return ends[0][0]


def inspect_markers(capture, scope, session, call):
    operation = digest(f"{session}\0{call}".encode("utf-8"))
    markers = []
    for kind, wire_kind in (("ToolStart", "tool_start"), ("ToolEnd", "tool_end")):
        event = digest(f"activity-v3\0claude-code\0{session}\0{operation}\0{kind}".encode("utf-8"))
        rows = capture.execute(
            "SELECT i.* FROM activity_inbox_v2 i JOIN activity_adapter a USING(scope,event_id) "
            "WHERE i.scope=? AND i.event_id=? AND a.adapter='claude-code' AND a.surface='cli' "
            "ORDER BY i.revision DESC LIMIT 1", (scope, event),
        ).fetchall()
        require(len(rows) == 1 and rows[0]["handed_off"] == 1, "exact activity marker has not been handed off")
        payload = json.loads(rows[0]["payload"])
        require(payload["event_id"] == event and payload["session_id"] == session and payload["provenance"] == "native"
                and payload["operation_id"] == operation and payload["kind"] == wire_kind
                and payload["started_at"] is None and payload["status"] is None,
                "activity marker does not match the reviewed native operation")
        markers.append({"event_id": event, "payload_hash": digest(rows[0]["payload"].encode("utf-8"))})
    return markers


def inspect(broker, capture, args):
    evidence, hook = inspect_pair(broker, args)
    call = transcript_call(args.transcript, hook)
    markers = inspect_markers(capture, args.scope, hook["session_id"], call)
    return evidence, hook, call, markers


@contextmanager
def backup_directory(path):
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) & 0o077 == 0,
                "backup directory must be private and owned by the current user")
        yield fd
    finally:
        os.close(fd)


def read_backup(directory, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= MAX_BACKUP_BYTES,
                "backup is not a private, single-link evidence file")
        data = stream.read(MAX_BACKUP_BYTES + 1)
        require(len(data) == info.st_size, "backup changed while being read")
        return data


def write_backup(path, data):
    require(len(data) <= MAX_BACKUP_BYTES, "backup exceeds the evidence size limit")
    with backup_directory(path) as directory:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(path.name, flags, 0o600, dir_fd=directory)
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(directory)
        require(read_backup(directory, path.name) == data, "backup failed verification")


def receipt(broker, args):
    return broker.execute(f"SELECT * FROM {AUDIT_TABLE} WHERE scope_id=? AND pair_id=?",
                          (args.scope, args.pair)).fetchone()


def receipt_identity(evidence, markers, failed_phase, backup_hash):
    before, after = evidence["boundaries"]
    return (before["observation_id"], before["payload_hash"], before["semantic_hash"],
            after["observation_id"], after["payload_hash"], after["semantic_hash"], failed_phase,
            markers[0]["event_id"], markers[1]["event_id"], backup_hash)


def schema_ready(broker):
    return broker.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
                          (AUDIT_TABLE,)).fetchone() is not None


def matches_receipt(row, expected):
    return row is not None and tuple(row[column] for column in RECEIPT_EVIDENCE_COLUMNS) == expected


@contextmanager
def transaction(path):
    with closing(connect(path, "rw")) as writer, writer:
        writer.execute("PRAGMA synchronous=FULL")
        writer.execute("BEGIN IMMEDIATE")
        yield writer


def rollback(args):
    with backup_directory(args.backup) as directory:
        backup = read_backup(directory, args.backup.name)
    try:
        record = json.loads(backup)
    except ValueError as error:
        raise ReviewError("rollback backup is invalid") from error
    evidence = record["evidence"]
    pair = evidence["pair"]
    before, after = evidence["boundaries"]
    require(record["schema_version"] == 1 and record["failed_phase"] == args.failed_phase
            and (pair["scope_id"], pair["pair_id"]) == (args.scope, args.pair)
            and (before["payload_hash"], after["payload_hash"]) == (args.before_hash, args.after_hash),
            "backup does not match the requested incident")
    expected = receipt_identity(evidence, record["activity_markers"], args.failed_phase, digest(backup))
    with transaction(args.broker) as writer:
        existing = receipt(writer, args)
        require(matches_receipt(existing, expected), "rollback backup does not match the original evidence and receipt")
        if existing["rolled_back_at"] is None:
            writer.execute(f"UPDATE {AUDIT_TABLE} SET rolled_back_at=? WHERE scope_id=? AND pair_id=?",
                           (int(time.time()), args.scope, args.pair))
    return {"mode": "rollback", "status": "rolled_back"}


def run(args):
    if args.rollback:
        return rollback(args)
    with closing(connect(args.broker, "ro")) as broker, closing(connect(args.capture, "ro")) as capture:
        evidence, hook, call, markers = inspect(broker, capture, args)
        migrated = schema_ready(broker)
        existing = receipt(broker, args) if migrated else None
        backup = encoded({"schema_version": 1, "failed_phase": args.failed_phase,
                          "evidence": evidence, "activity_markers": markers})
        expected = receipt_identity(evidence, markers, args.failed_phase, digest(backup))
        if not args.apply:
            if existing is None:
                status = "eligible"
            else:
                require(matches_receipt(existing, expected), "audit receipt differs from the current incident evidence")
                status = "acknowledged" if existing["rolled_back_at"] is None else "rolled_back"
            return {"mode": "dry_run", "status": status, "schema_ready": migrated}
        require(migrated, "broker audit migration is required before writing")
        require(existing is None, "an acknowledgement audit receipt already exists")
        write_backup(args.backup, backup)
        with transaction(args.broker) as writer:
            current, current_hook = inspect_pair(writer, args)
            current_markers = inspect_markers(capture, args.scope, hook["session_id"], call)
            require(current == evidence and current_hook == hook and current_markers == markers,
                    "evidence changed after the backup was prepared")
            require(receipt(writer, args) is None, "audit receipt changed concurrently")
            writer.execute(f"""INSERT INTO {AUDIT_TABLE} (
                scope_id,pair_id,before_observation_id,before_payload_hash,before_semantic_hash,
                after_observation_id,after_payload_hash,after_semantic_hash,failed_phase,
                activity_start_id,activity_end_id,backup_hash,acknowledged_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""", (args.scope, args.pair, *expected, int(time.time())))
        return {"mode": "apply", "status": "acknowledged"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--apply", action="store_true", help="write one acknowledgement receipt")
    actions.add_argument("--rollback", action="store_true", help="revoke one receipt using its verified backup")
    parser.add_argument("--broker", required=True, type=Path)
    parser.add_argument("--capture", type=Path)
    parser.add_argument("--transcript", type=Path)
    for option in ("scope", "pair", "before-hash", "after-hash"):
        parser.add_argument("--" + option, required=True, type=hex_hash)
    parser.add_argument("--failed-phase", required=True, choices=("before", "after"))
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    if bool(args.backup) != (args.apply or args.rollback):
        parser.error("--backup is required only with --apply or --rollback")
    if not args.rollback and (args.capture is None or args.transcript is None):
        parser.error("--capture and --transcript are required when inspecting or applying")
    try:
        print(json.dumps(run(args), sort_keys=True))
    except ReviewError as error:
        parser.exit(2, f"{error}\n")
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError):
        parser.exit(2, "invalid or unavailable local evidence\n")


if __name__ == "__main__":
    main()
