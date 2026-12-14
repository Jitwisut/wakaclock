import argparse
import importlib.util
import json
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("acknowledge-tool-boundary-loss.py")
SPEC = importlib.util.spec_from_file_location("boundary_loss", SCRIPT)
TOOL = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(TOOL)
RUST = (SCRIPT.parents[1] / "backend/api/crates/wakaclock-core/src/broker/producer_boundary.rs").read_text()
AUDIT_SCHEMA = re.search(r"CREATE TABLE IF NOT EXISTS " + TOOL.AUDIT_TABLE + r" \(.*?\n        \);", RUST, re.S)[0]


class BoundaryLossTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.args = argparse.Namespace(
            broker=self.root / "broker.db", capture=self.root / "capture.db",
            transcript=self.root / "transcript.jsonl", backup=self.root / "evidence.json",
            apply=False, rollback=False, scope="a" * 64, pair=None,
            before_hash=None, after_hash=None, failed_phase="after",
        )
        self.session = "fixture-session"
        self.call = "fixture-call"
        self.cwd = "/fixture/workspace"
        self.tool_event = "claude-code-tool-" + TOOL.digest(
            f"claude-code|{self.cwd}|{self.session}|{self.call}".encode())[:40]
        self.args.pair = TOOL.digest(TOOL.encoded([self.args.scope, "claude-code", "cli", self.session, self.tool_event]))
        with sqlite3.connect(self.args.broker) as db:
            db.executescript("""
                CREATE TABLE broker_tool_pairs(scope_id,pair_id,status,batch_json,last_error_code,next_event_index,attempt_count);
                CREATE TABLE broker_tool_boundaries(scope_id,pair_id,phase,observation_id,payload_hash,semantic_hash,observation_json,payload_pruned);
                CREATE TABLE broker_events(scope_id,normalized_payload_json);
            """ + AUDIT_SCHEMA)
        self.create_pair()
        operation = TOOL.digest(f"{self.session}\0{self.call}".encode())
        with sqlite3.connect(self.args.capture) as db:
            db.executescript("""
                CREATE TABLE activity_inbox_v2(scope,event_id,revision,payload,handed_off);
                CREATE TABLE activity_adapter(scope,event_id,adapter,surface);
            """)
            for rust_kind, wire_kind in (("ToolStart", "tool_start"), ("ToolEnd", "tool_end")):
                event = TOOL.digest(f"activity-v3\0claude-code\0{self.session}\0{operation}\0{rust_kind}".encode())
                db.execute("INSERT INTO activity_adapter VALUES (?,?,'claude-code','cli')", (self.args.scope, event))
                payload = {"event_id": event, "session_id": self.session, "operation_id": operation,
                           "provenance": "native", "kind": wire_kind, "started_at": None, "status": None}
                db.execute("INSERT INTO activity_inbox_v2 VALUES (?,?,1,?,1)",
                           (self.args.scope, event, json.dumps(payload)))
        self.args.transcript.write_text("\n".join(json.dumps({
            "sessionId": self.session, "message": {"content": [block]},
        }) for block in ({"type": "tool_use", "id": self.call, "name": "Bash"},
                        {"type": "tool_result", "tool_use_id": self.call})))

    def create_pair(self, failed_phase="after", snapshot_override=None, unavailable=TOOL.MEASUREMENT_ERROR):
        scope, pair = self.args.scope, self.args.pair
        hook = {"agent": "claude-code", "tool": "Bash", "transport": "shell_hook", "cwd": self.cwd,
                "session_id": self.session, "tool_event_id": self.tool_event}
        with sqlite3.connect(self.args.broker) as db:
            db.execute("DELETE FROM broker_tool_boundaries")
            db.execute("DELETE FROM broker_tool_pairs")
            db.execute("INSERT INTO broker_tool_pairs VALUES (?,?,'unavailable',NULL,?,0,0)",
                       (scope, pair, TOOL.PAIR_ERROR))
            for phase in ("before", "after"):
                at = {"before": "2001-01-01T00:00:01Z", "after": "2001-01-01T00:00:02Z"}[phase]
                snapshot = {"git_backed": False, "files": {"a": {}}, "tool_event_id": self.tool_event,
                            "agent": "claude-code", "session_id": self.session, "started_at": at,
                            "workspace_root": self.cwd}
                metadata = {"boundary_version": 1, "phase": phase, "input": hook, "numstat": {},
                            "snapshot": snapshot_override if phase == failed_phase else snapshot,
                            "measurement_error": unavailable if phase == failed_phase else None}
                payload_hash = TOOL.digest(TOOL.encoded(metadata))
                setattr(self.args, phase + "_hash", payload_hash)
                observation_id = "fixture-" + phase
                observation = {"schema_version": 2, "scope_id": scope, "adapter_id": "claude-code",
                               "execution_surface": "cli", "observation_id": observation_id,
                               "observed_at": at, "kind": "tool_boundary", "payload_hash": payload_hash,
                               "metadata": metadata}
                raw = TOOL.encoded(observation)
                db.execute("INSERT INTO broker_tool_boundaries VALUES (?,?,?,?,?,?,?,0)",
                           (scope, pair, phase, observation_id, payload_hash, TOOL.digest(raw), raw.decode()))

    def audit(self):
        with sqlite3.connect(self.args.broker) as db:
            return db.execute(f"SELECT * FROM {TOOL.AUDIT_TABLE}").fetchall()

    def originals(self):
        with sqlite3.connect(self.args.broker) as db:
            return (db.execute("SELECT * FROM broker_tool_pairs").fetchall(),
                    db.execute("SELECT * FROM broker_tool_boundaries").fetchall())

    def test_dry_run_without_audit_schema_is_read_only(self):
        with sqlite3.connect(self.args.broker) as db:
            db.execute(f"DROP TABLE {TOOL.AUDIT_TABLE}")
        original = self.args.broker.read_bytes()
        self.assertEqual(TOOL.run(self.args), {"mode": "dry_run", "schema_ready": False, "status": "eligible"})
        self.assertEqual(self.args.broker.read_bytes(), original)
        self.assertFalse(self.args.backup.exists())

    def test_apply_backup_and_rollback_preserve_both_original_rows_for_either_failed_phase(self):
        for phase in ("after", "before"):
            with self.subTest(phase=phase):
                with sqlite3.connect(self.args.broker) as db:
                    db.execute(f"DELETE FROM {TOOL.AUDIT_TABLE}")
                self.create_pair(failed_phase=phase)
                self.args.failed_phase = phase
                self.args.backup = self.root / (phase + ".json")
                originals = self.originals()
                self.args.apply, self.args.rollback = True, False
                self.assertEqual(TOOL.run(self.args)["status"], "acknowledged")
                self.assertEqual(stat.S_IMODE(self.args.backup.stat().st_mode), 0o600)
                receipt, = self.audit()
                backup = self.args.backup.read_bytes()
                self.assertEqual(TOOL.digest(backup), receipt[11])
                saved = json.loads(backup)["evidence"]
                self.assertEqual(saved["pair"]["status"], "unavailable")
                self.assertEqual(len(saved["boundaries"]), 2)
                self.assertEqual(self.originals(), originals)
                self.assertRaises(TOOL.ReviewError, TOOL.run, self.args)
                self.args.apply, self.args.rollback = False, True
                self.assertEqual(TOOL.run(self.args)["status"], "rolled_back")
                self.assertIsNotNone(self.audit()[0][-1])
                self.assertEqual(TOOL.run(self.args)["status"], "rolled_back")
                self.assertEqual(self.originals(), originals)

    def test_rollback_needs_only_the_exact_receipt_and_backup(self):
        self.args.apply = True
        TOOL.run(self.args)
        self.args.capture.unlink()
        self.args.transcript.unlink()
        self.args.apply, self.args.rollback = False, True
        with patch.object(self.args, "after_hash", "b" * 64):
            self.assertRaisesRegex(TOOL.ReviewError, "requested incident", TOOL.run, self.args)
        self.assertEqual(TOOL.run(self.args)["status"], "rolled_back")

    def test_wrong_scope_or_hash_and_wrong_failed_phase_are_rejected(self):
        self.args.apply = True
        for field, bad in (("scope", "b" * 64), ("before_hash", "b" * 64),
                           ("after_hash", "b" * 64), ("failed_phase", "before")):
            with self.subTest(field=field), patch.object(self.args, field, bad):
                self.assertRaises(TOOL.ReviewError, TOOL.run, self.args)
        self.assertEqual(self.audit(), [])
        self.assertFalse(self.args.backup.exists())

    def test_nonmatching_failure_or_nonnull_failed_snapshot_is_rejected(self):
        for kwargs in ({"snapshot_override": {}}, {"unavailable": "tool_boundary_budget_exceeded"}):
            with self.subTest(kwargs=kwargs):
                self.create_pair(**kwargs)
                self.assertRaises(TOOL.ReviewError, TOOL.run, self.args)

    def test_missing_transcript_proof_or_handed_off_marker_is_rejected(self):
        original = self.args.transcript.read_text()
        self.args.transcript.write_text(original.replace(self.call, "another-call"))
        self.assertRaisesRegex(TOOL.ReviewError, "transcript", TOOL.run, self.args)
        self.args.transcript.write_text(original)
        with sqlite3.connect(self.args.capture) as db:
            db.execute("UPDATE activity_inbox_v2 SET handed_off=0")
        self.assertRaisesRegex(TOOL.ReviewError, "handed off", TOOL.run, self.args)

    def test_existing_backup_is_not_overwritten_and_tampered_backup_cannot_rollback(self):
        self.args.apply = True
        self.args.backup.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            TOOL.run(self.args)
        self.assertEqual(self.args.backup.read_bytes(), b"existing")
        self.assertEqual(self.audit(), [])
        self.args.backup.unlink()
        TOOL.run(self.args)
        self.args.backup.write_bytes(b"tampered")
        self.args.apply, self.args.rollback = False, True
        with self.assertRaisesRegex(TOOL.ReviewError, "rollback backup"):
            TOOL.run(self.args)
        self.assertIsNone(self.audit()[0][-1])

    def test_concurrent_evidence_change_after_backup_does_not_write_receipt(self):
        self.args.apply = True
        original = TOOL.write_backup

        def replace_boundary(path, data):
            original(path, data)
            with sqlite3.connect(self.args.broker) as db:
                db.execute("UPDATE broker_tool_boundaries SET payload_pruned=1 WHERE phase='after'")

        with patch.object(TOOL, "write_backup", side_effect=replace_boundary):
            self.assertRaises(TOOL.ReviewError, TOOL.run, self.args)
        self.assertEqual(self.audit(), [])
        self.assertTrue(self.args.backup.is_file())


if __name__ == "__main__":
    unittest.main()
