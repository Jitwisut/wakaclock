import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).parents[2]
spec = importlib.util.spec_from_file_location("tool_boundary", ROOT / "common/tool-boundary-producer.py")
producer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(producer)


def primary_files(files):
    files = list(files)
    contexts = [p for p in files if json.loads(p.read_text()).get('kind') == 'session_context']
    for file in contexts:
        record = json.loads(file.read_text())
        assert set(record['metadata']) == {'context_version', 'native_session', 'repository', 'branch', 'commit_sha', 'reason', 'binding'}
    return [p for p in files if json.loads(p.read_text()).get('kind') != 'session_context']

class BoundaryTests(unittest.TestCase):
    def input(self, root, adapter="codex"):
        return {"tool_event_id": "stable-call", "agent": adapter, "session_id": "session",
                "tool": "shell", "cwd": str(root), "transport": "shell_hook"}

    def bind(self, home, adapter="codex", surface="cli"):
        directory = home / ".wakaclock/native-producer-bindings"
        directory.mkdir(parents=True, exist_ok=True)
        (directory / f"{adapter}-{surface}.json").write_text(json.dumps({"scope_id": "a" * 64}))

    def test_missing_cli_keeps_both_real_boundaries_without_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            file = root / "a.ts"; file.write_text("PRIVATE_BEFORE_SENTINEL\n")
            self.assertEqual(producer.run("before", self.input(root), "/missing/cli", "cli", home), "handoff_pending")
            file.write_text("PRIVATE_AFTER_SENTINEL\nsecond\n")
            self.assertEqual(producer.run("after", self.input(root), "/missing/cli", "cli", home), "handoff_pending")
            records = [json.loads(p.read_text()) for p in primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))]
            self.assertEqual(len(records), 2)
            phases = {r["metadata"]["phase"]: r for r in records}
            self.assertEqual(phases["before"]["metadata"]["snapshot"]["files"]["a.ts"]["line_count"], 1)
            self.assertEqual(phases["after"]["metadata"]["snapshot"]["files"]["a.ts"]["line_count"], 2)
            stored = json.dumps(records)
            self.assertNotIn("PRIVATE_BEFORE_SENTINEL", stored); self.assertNotIn("PRIVATE_AFTER_SENTINEL", stored)
            file.unlink()
            self.assertEqual(json.dumps(records), stored)  # Replay has immutable evidence.

    def test_git_hashes_and_after_numstat_are_frozen_at_boundary(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            def git(*args):
                return subprocess.run(["git", "-C", str(root), *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout
            git("init", "-q"); file = root / "a.ts"; file.write_text("before\n")
            git("add", "a.ts"); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
            _, start = producer.retain("before", self.input(root), "cli", home)
            before = start["metadata"]["snapshot"]["files"]["a.ts"]
            self.assertEqual(before["content_hash"], git("rev-parse", "HEAD:a.ts").decode().strip())
            self.assertIsNone(before["line_count"]); self.assertFalse(before["dirty_before"])
            file.write_text("after\nextra\n")
            _, end = producer.retain("after", self.input(root), "cli", home)
            self.assertEqual(end["metadata"]["numstat"]["a.ts"], {"added": 2, "deleted": 1})
            frozen = json.dumps(end)
            git("add", "a.ts"); git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "later")
            file.write_text("later unrelated data\n")
            self.assertEqual(json.dumps(end), frozen)

    def test_replay_pointer_survives_missing_cli_without_changing_v1_boundaries(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            root = home / "repo"
            root.mkdir()
            self.bind(home)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            (root / "a.ts").write_text("before\n")
            for phase in ("before", "after"):
                data = self.input(root)
                data["_replay_call_id"] = "native-fixture-call"
                self.assertEqual(producer.run(phase, data, "/missing/cli", "cli", home), "handoff_pending")
            records = [json.loads(p.read_text()) for p in primary_files(
                (home / ".wakaclock/native-producer-spool").rglob("*.json")
            )]
            refs = {json.loads(p.read_text())["observation_id"]: json.loads(p.read_text())
                    for p in (home / ".wakaclock/replay-boundary-bindings-v2").rglob("*.json")}
            self.assertEqual(len(refs), 2)
            self.assertFalse((home / ".wakaclock/replay-boundary-bindings").exists())
            expected = producer.replay_activity_id(self.input(root), "native-fixture-call")
            for record in records:
                self.assertNotIn("_replay_call_id", record["metadata"]["input"])
                self.assertEqual(record["metadata"]["boundary_version"], 1)
                reference = refs[record["observation_id"]].copy()
                proof = reference.pop("absence")
                self.assertEqual(proof["version"], 1)
                self.assertNotIn("a.ts", json.dumps(proof))
                self.assertEqual(reference, {
                    "scope_id": record["scope_id"],
                    "observation_id": record["observation_id"],
                    "payload_hash": record["payload_hash"],
                    "activity_id": expected,
                })

    def test_absence_inventory_includes_ignored_symlinks_and_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".gitignore").write_text("private\n")
            (root / "private").write_text("secret")
            (root / "Alias").symlink_to("missing")
            (root / "sub").mkdir()
            snapshot = {"workspace_root": str(root), "files": {"sub/file.rs": {}}}
            proof = producer.absence_inventory(snapshot, "fixture", producer.time.time_ns())
            self.assertEqual(producer.absence_inventory(snapshot, "fixture", 0)["directories"], [])
            def digest(path):
                return producer.hashlib.sha256(("fixture\0" + path).encode()).hexdigest()
            self.assertEqual(proof["directories"], sorted([digest(""), digest("sub")]))
            for name in ("private", "alias", "sub", ".gitignore"):
                self.assertIn(digest(name), proof["occupied"])
            self.assertNotIn(digest("sub/new.rs"), proof["occupied"])
            self.assertNotIn("secret", json.dumps(proof))
            self.assertNotIn("private", json.dumps(proof))

    def test_incomplete_directory_never_certifies_absence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            snapshot = {"workspace_root": str(root), "files": {}}
            (root / "nonascii-ü").touch()
            self.assertEqual(producer.absence_inventory(snapshot, "fixture", producer.time.time_ns())["directories"], [])
            (root / "nonascii-ü").unlink()
            for n in range(1025):
                (root / str(n)).touch()
            self.assertEqual(producer.absence_inventory(snapshot, "fixture", producer.time.time_ns())["directories"], [])

    def test_cli_cannot_be_invoked_before_durable_acceptance(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            def cli(*args, **kwargs):
                if args[0][0] == "git": raise FileNotFoundError("fixture Git unavailable")
                records = primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))
                self.assertEqual(len(records), 1)
                json.loads(records[0].read_text())
                raise FileNotFoundError("missing CLI")
            with patch.object(producer.subprocess, "run", side_effect=cli), patch.object(producer, "capture", return_value=None):
                # A scan unavailable must be explicit, not an empty successful map.
                with patch.object(producer, "capture", side_effect=ValueError("failed scan")):
                    self.assertEqual(producer.run("before", self.input(root), "/missing/cli", "cli", home), "handoff_pending")

    def test_disk_failure_does_not_attempt_cli_or_claim_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            with patch.object(producer.common, "durable_file", side_effect=OSError("full")), patch.object(producer.subprocess, "run") as cli:
                with self.assertRaises(OSError): producer.run("abort", self.input(root), "/cli", "cli", home)
                self.assertTrue(all(call.args[0][0] == "git" for call in cli.call_args_list))

    def test_failed_scan_is_durable_unavailable_not_empty_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); self.bind(home)
            _, record = producer.retain("after", self.input(home / "missing"), "cli", home)
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_measurement_unavailable")

    def test_pause_and_unknown_owner_never_rebind(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir()
            self.assertEqual(producer.run("abort", self.input(root), "/missing", "cli", home), "producer_owner_unconfirmed")
            parked = next(iter(primary_files((home / ".wakaclock/native-producer-spool/unconfirmed").glob("*.json"))))
            original = parked.read_bytes(); self.bind(home)
            self.assertEqual(parked.read_bytes(), original)
            (home / ".wakaclock/runtime-desired.json").write_text(json.dumps({"schema_version": 1, "desired": {"capture": False}}))
            self.assertEqual(producer.run("before", self.input(root), "/missing", "cli", home), "paused_by_user")
            self.assertEqual(len(primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))), 1)

    def test_missing_workspace_never_uses_producer_current_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); self.bind(home)
            input = self.input(home); del input["cwd"]
            _, record = producer.retain("before", input, "cli", home)
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_measurement_unavailable")

    def test_claude_diagnostics_allowlist_and_never_retry_other_errors(self):
        generic = "tool_boundary_measurement_unavailable"
        cases = [
            (ValueError(code), code)
            for code in producer.CLAUDE_MEASUREMENT_CODES - {producer.FILE_CHANGED_DURING_SCAN}
        ] + [
            (OSError("PRIVATE_ERROR_SENTINEL"), generic),
            (ValueError("tool_boundary_scan_failed PRIVATE_ERROR_SENTINEL"), generic),
            (ValueError("tool_boundary_scan_failed", "PRIVATE_ERROR_SENTINEL"), generic),
            (producer.BudgetExceeded(), "tool_boundary_budget_exceeded"),
        ]
        for failure, code in cases:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                with patch.object(producer, "capture", side_effect=failure) as capture:
                    file, record = producer.retain("before", self.input(home, "claude-code"), "cli", home)
                capture.assert_called_once()
                self.assertIsNone(record["metadata"]["snapshot"])
                self.assertEqual(record["metadata"]["numstat"], {})
                self.assertEqual(record["metadata"]["measurement_error"], code)
                self.assertNotIn("PRIVATE_ERROR_SENTINEL", file.read_text())

    def test_claude_symlink_failure_is_specific_and_does_not_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            root = home / "link"
            root.symlink_to(home, target_is_directory=True)
            with patch.object(producer, "capture", wraps=producer.capture) as capture:
                _, record = producer.retain("before", self.input(root, "claude-code"), "cli", home)
            capture.assert_called_once()
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["measurement_error"], "producer_symlink_refused")

    def test_other_adapters_do_not_retry_detected_mutation(self):
        for adapter in ("codex", "cursor", "gemini-cli", "kilo-code"):
            with self.subTest(adapter=adapter), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp)
                with patch.object(producer, "capture", side_effect=producer.FileChangedDuringScan()) as capture:
                    _, record = producer.retain("before", self.input(home, adapter), "cli", home)
                capture.assert_called_once()
                self.assertIsNone(record["metadata"]["snapshot"])
                self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_measurement_unavailable")

    def test_before_evidence_survives_spool_ack_and_later_git_initialization(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            (root / "a.ts").write_text("one\n")
            file, before = producer.retain("before", self.input(root), "cli", home)
            file.unlink()  # Collector has durably handed off the original.
            subprocess.run(["git", "-C", str(root), "init", "-q"], check=True)
            (root / "a.ts").write_text("two\nthree\n")
            _, after = producer.retain("after", self.input(root), "cli", home)
            self.assertFalse(before["metadata"]["snapshot"]["git_backed"])
            self.assertFalse(after["metadata"]["snapshot"]["git_backed"])
            self.assertEqual(after["metadata"]["snapshot"]["files"]["a.ts"]["line_count"], 2)
            self.assertEqual(after["metadata"]["numstat"], {})

    def test_after_and_abort_remove_cached_before_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            (root / "a.ts").write_text("one\n")
            evidence = home / ".wakaclock/tool-boundary-evidence"
            producer.retain("before", self.input(root), "cli", home)
            self.assertEqual(len(list(evidence.rglob("*.before.json"))), 1)
            (root / "a.ts").write_text("one\ntwo\n")
            _, after = producer.retain("after", self.input(root), "cli", home)
            # The cached before snapshot still fed the after measurement.
            self.assertEqual(after["metadata"]["snapshot"]["files"]["a.ts"]["line_count"], 2)
            self.assertEqual(list(evidence.rglob("*.before.json")), [])
            aborted = dict(self.input(root), tool_event_id="aborted-call")
            producer.retain("before", aborted, "cli", home)
            self.assertEqual(len(list(evidence.rglob("*.before.json"))), 1)
            producer.retain("abort", aborted, "cli", home)
            self.assertEqual(list(evidence.rglob("*.before.json")), [])

    def test_before_sweeps_only_week_old_orphaned_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            scope_dir = home / ".wakaclock/tool-boundary-evidence" / ("a" * 64)
            (scope_dir / "stat-cache").mkdir(parents=True)
            old = scope_dir / "old.before.json"; old.write_text("{}")
            recent = scope_dir / "recent.before.json"; recent.write_text("{}")
            other = scope_dir / "notes.json"; other.write_text("{}")
            week = time.time() - 8 * 86400
            for path in (old, other, scope_dir / "stat-cache"):
                os.utime(path, (week, week))
            producer.retain("before", self.input(root), "cli", home)
            self.assertFalse(old.exists())
            self.assertTrue(recent.exists())
            self.assertTrue(other.exists())
            self.assertTrue((scope_dir / "stat-cache").is_dir())
            self.assertEqual(len(list(scope_dir.glob("*.before.json"))), 2)

    def test_cached_before_conflict_stops_before_cli_or_new_spool(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; root.mkdir(); self.bind(home)
            producer.retain("before", self.input(root), "cli", home)
            cache = next((home / ".wakaclock/tool-boundary-evidence").rglob("*.before.json"))
            record = json.loads(cache.read_text()); record["metadata"]["input"]["session_id"] = "foreign"
            cache.write_text(json.dumps(record))
            with patch.object(producer.subprocess, "run") as cli:
                with self.assertRaisesRegex(ValueError, "cached_evidence_conflict"):
                    producer.run("after", self.input(root), "/cli", "cli", home)
                cli.assert_not_called()
            self.assertEqual(len(primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))), 1)

    def test_shell_paths_store_boundary_when_cli_absent(self):
        scripts = [("codex/git-sweep-before.sh", "before"), ("codex/git-sweep-after.sh", "after"),
                   ("codex/tool-abort.sh", "abort"), ("common/git-sweep-before.sh", "before"),
                   ("common/git-sweep-after.sh", "after"), ("cursor/scripts/git-sweep-before.sh", "before"),
                   ("cursor/scripts/git-sweep-after.sh", "after"), ("gemini-cli/scripts/git-sweep-before.sh", "before"),
                   ("gemini-cli/scripts/git-sweep-after.sh", "after"), ("plugins/atoaxis-heartbeat/scripts/git-sweep-before.sh", "before"),
                   ("plugins/atoaxis-heartbeat/scripts/git-sweep-after.sh", "after"), ("plugins/atoaxis-heartbeat/scripts/tool-abort.sh", "abort"),
                   ("kimi-code/hooks/pre-tool-use.sh", "before"), ("kimi-code/hooks/post-tool-use.sh", "after"),
                   ("kimi-code/hooks/post-tool-use-failure.sh", "abort")]
        for script, phase in scripts:
            with self.subTest(script=script), tempfile.TemporaryDirectory() as tmp:
                home = Path(tmp); root = home / "repo"; root.mkdir()
                payload = {"session_id": "s", "tool_use_id": "c", "tool_call_id": "c", "tool_name": "Bash", "cwd": str(root), "tool_input": {"command": "PRIVATE_COMMAND_SENTINEL"}, "tool_response": "PRIVATE_RESPONSE_SENTINEL"}
                env = {**os.environ, "ATOAXIS_PRODUCER_HOME": str(home), "WAKACLOCK_CLI_PATH": str(home / "missing-cli")}
                result = subprocess.run(["bash", str(ROOT / script)], input=json.dumps(payload).encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=root, timeout=20)
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                rows = primary_files((home / ".wakaclock/native-producer-spool/unconfirmed").glob("*.json"))
                self.assertEqual(len(rows), 1, result.stderr.decode())
                text = rows[0].read_text(); record = json.loads(text)
                self.assertEqual(record["metadata"]["phase"], phase)
                self.assertNotIn("PRIVATE_COMMAND_SENTINEL", text); self.assertNotIn("PRIVATE_RESPONSE_SENTINEL", text)



class FastScanTests(unittest.TestCase):
    """Batched hashing and the stat cache must reproduce the original scan exactly."""

    def input(self, root):
        return {"tool_event_id": "stable-call", "agent": "codex", "session_id": "session",
                "tool": "shell", "cwd": str(root), "transport": "shell_hook"}

    def repo(self, tmp):
        root = Path(tmp) / "repo"; root.mkdir()
        self.git(root, "init", "-q")
        (root / "tracked.ts").write_text("one\n")
        self.git(root, "add", "tracked.ts")
        self.git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
        (root / "tracked.ts").write_text("one\ntwo\n")
        (root / "untracked.txt").write_text("a\nb\nc")
        (root / "blob.bin").write_bytes(b"\0" * 70000 + b"tail\n")
        for name in ("tracked.ts", "untracked.txt", "blob.bin"):
            self.age(root / name)
        return root

    def git(self, root, *args):
        return subprocess.run(["git", "-C", str(root), *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout

    def age(self, path, seconds=60):
        # Older than the racy window, so the stat cache may keep the file.
        past = time.time() - seconds
        os.utime(path, (past, past))

    def capture(self, root, cache, deadline=None):
        return producer.capture(self.input(root), "2026-12-08T00:00:00Z", None, deadline, cache)

    def reference(self, root):
        # The original per-file algorithm, kept inline as the oracle.
        snapshot = self.capture(root, None)
        for name, value in snapshot["files"].items():
            if value["tracked"] and not value["dirty_before"]:
                continue
            expected = self.git(root, "hash-object", "--", name).decode().strip()
            self.assertEqual(value["content_hash"], expected, name)
        return snapshot

    def test_cold_and_warm_cache_match_per_file_git_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, cache = self.repo(tmp), Path(tmp) / "cache"
            reference = self.reference(root)
            self.assertEqual(reference["files"]["blob.bin"]["line_count"], None)
            self.assertEqual(reference["files"]["untracked.txt"]["line_count"], 3)
            self.assertEqual(self.capture(root, cache), reference)
            with patch.object(producer, "fingerprint", side_effect=AssertionError("cache must serve unchanged files")):
                self.assertEqual(self.capture(root, cache), reference)

    def test_any_write_invalidates_the_cached_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, cache = self.repo(tmp), Path(tmp) / "cache"
            self.capture(root, cache)
            file = root / "untracked.txt"
            before = os.stat(file)
            file.write_text("x\ny\nz")  # Same size, then the old mtime restored.
            os.utime(file, ns=(before.st_atime_ns, before.st_mtime_ns))
            after = self.capture(root, cache)["files"]["untracked.txt"]
            self.assertEqual(after["content_hash"], self.git(root, "hash-object", "--", "untracked.txt").decode().strip())
            self.assertEqual(after["modified_ns"], before.st_mtime_ns)

    def test_recently_modified_files_are_never_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, cache = self.repo(tmp), Path(tmp) / "cache"
            (root / "fresh.txt").write_text("new\n")
            self.capture(root, cache)
            stored = json.loads(next(cache.glob("*.json")).read_text())["entries"]
            self.assertNotIn("fresh.txt", stored)
            self.assertIn("untracked.txt", stored)

    def test_attribute_change_or_corrupt_cache_rehashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, cache = self.repo(tmp), Path(tmp) / "cache"
            reference = self.capture(root, cache)
            (root / ".gitattributes").write_text("*.txt text\n")
            self.age(root / ".gitattributes")
            calls = []
            real = producer.fingerprint
            with patch.object(producer, "fingerprint", side_effect=lambda *a, **k: calls.append(a[0].name) or real(*a, **k)):
                self.capture(root, cache)
            self.assertIn("untracked.txt", calls)
            (root / ".gitattributes").unlink()
            next(cache.glob("*.json")).write_text("{not json")
            self.assertEqual(self.capture(root, cache), reference)

    def test_name_with_newline_uses_per_path_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, cache = self.repo(tmp), Path(tmp) / "cache"
            odd = root / "line\nbreak.txt"
            odd.write_text("odd\n")
            snapshot = self.capture(root, cache)
            self.assertEqual(snapshot["files"]["line\nbreak.txt"]["content_hash"],
                             self.git(root, "hash-object", "--", "line\nbreak.txt").decode().strip())

    def test_budget_applies_only_to_ten_second_hook_hosts(self):
        for agent in ("claude-code", "gemini-cli"):
            self.assertEqual(producer.hook_deadline({"agent": agent}), producer.STARTED + producer.BUDGET_SECONDS)
        for agent in ("codex", "cursor", "kimi-code-cli", None):
            self.assertIsNone(producer.hook_deadline({"agent": agent}))
        self.assertIsNone(producer.hook_deadline("not a dict"))

    def test_budget_stop_is_explicit_and_keeps_finished_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, home = self.repo(tmp), Path(tmp)
            _, record = producer.retain("before", self.input(root), "cli", home, deadline=time.monotonic() - 1)
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_budget_exceeded")
            cache = Path(tmp) / "cache"
            real, calls = producer.git_hashes, []
            def stop_second(root_, names, deadline):
                calls.append(list(names))
                if len(calls) == 2:
                    raise producer.BudgetExceeded()
                return real(root_, names, deadline)
            with patch.object(producer, "HASH_BATCH_FILES", 1), patch.object(producer, "git_hashes", side_effect=stop_second):
                with self.assertRaises(producer.BudgetExceeded):
                    self.capture(root, cache, deadline=time.monotonic() + 60)
            stored = json.loads(next(cache.glob("*.json")).read_text())["entries"]
            self.assertEqual(list(stored), calls[0])
            calls.clear()
            with patch.object(producer, "git_hashes", side_effect=lambda r, n, d: calls.append(list(n)) or real(r, n, d)):
                self.capture(root, cache)
            self.assertEqual(len(calls[0]), 2)  # Only the files the stopped scan never hashed.

    def test_claude_retries_real_mutation_with_fresh_snapshot_and_same_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, home = self.repo(tmp), Path(tmp)
            input = dict(self.input(root), agent="claude-code")
            _, before = producer.retain("before", input, "cli", home, deadline=time.monotonic() + 10)
            target = root / "tracked.ts"
            target.write_text("before hash\n")
            deadline = time.monotonic() + 10
            original = producer.git_hashes
            calls = []

            def mutate_after_hash(root_, names, deadline_):
                calls.append(deadline_)
                hashes = original(root_, names, deadline_)
                if len(calls) == 1:
                    target.write_text("settled\nsecond line\n")
                    (root / "new.txt").write_text("only present on retry\n")
                return hashes

            with patch.object(producer, "git_hashes", side_effect=mutate_after_hash):
                _, after = producer.retain("after", input, "cli", home, deadline=deadline)
            self.assertEqual(calls, [deadline, deadline])
            self.assertIsNone(after["metadata"]["measurement_error"])
            self.assertEqual(after["metadata"]["snapshot"]["started_at"], after["observed_at"])
            self.assertNotIn("new.txt", before["metadata"]["snapshot"]["files"])
            files = after["metadata"]["snapshot"]["files"]
            self.assertIn("new.txt", files)
            self.assertEqual(files["tracked.ts"]["line_count"], 2)
            self.assertEqual(files["tracked.ts"]["content_hash"],
                             self.git(root, "hash-object", "--", "tracked.ts").decode().strip())
            self.assertEqual(after["metadata"]["numstat"]["tracked.ts"], {"added": 2, "deleted": 1})
            self.assertEqual(len(primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))), 2)

    def test_claude_persistent_mutation_leaves_no_partial_stat_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, home = self.repo(tmp), Path(tmp)
            input = dict(self.input(root), agent="claude-code")
            target = root / "tracked.ts"
            deadline = time.monotonic() + 10
            cache_dir = home / ".wakaclock/tool-boundary-evidence"
            original = producer.git_hashes
            paths = []

            def mutate_after_hash(root_, names, deadline_):
                self.assertEqual(deadline_, deadline)
                self.assertEqual(list(cache_dir.rglob("stat-cache/*.json")), [])
                paths.extend(names)
                hashes = original(root_, names, deadline_)
                if target.name in names:
                    with target.open("a") as file:
                        file.write("PRIVATE_MUTATION_SENTINEL\n")
                return hashes

            with patch.object(producer, "HASH_BATCH_FILES", 1), patch.object(
                    producer, "git_hashes", side_effect=mutate_after_hash):
                file, record = producer.retain("before", input, "cli", home, deadline=deadline)
            self.assertEqual(paths, ["blob.bin", "tracked.ts", "blob.bin", "tracked.ts"])
            self.assertEqual(list(cache_dir.rglob("stat-cache/*.json")), [])
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["numstat"], {})
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_file_changed_during_scan")
            self.assertNotIn("PRIVATE_MUTATION_SENTINEL", file.read_text())
            self.assertEqual(len(primary_files((home / ".wakaclock/native-producer-spool").rglob("*.json"))), 1)

    def test_claude_does_not_start_retry_after_deadline_expires(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            input = dict(self.input(home), agent="claude-code")
            deadline = 11
            with patch.object(producer, "capture", side_effect=producer.FileChangedDuringScan()) as capture, patch.object(
                    producer.time, "monotonic", return_value=deadline):
                _, record = producer.retain("after", input, "cli", home, deadline=deadline)
            capture.assert_called_once()
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["numstat"], {})
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_budget_exceeded")

    def test_claude_budget_stop_on_retry_discards_completed_batches(self):
        with tempfile.TemporaryDirectory() as tmp:
            root, home = self.repo(tmp), Path(tmp)
            input = dict(self.input(root), agent="claude-code")
            deadline = time.monotonic() + 10
            original = producer.git_hashes
            attempts = []

            def stop_second_batch(root_, names, deadline_):
                attempts.extend(names)
                if len(attempts) == 2:
                    raise producer.FileChangedDuringScan()
                if len(attempts) == 4:
                    raise producer.BudgetExceeded()
                return original(root_, names, deadline_)

            with patch.object(producer, "HASH_BATCH_FILES", 1), patch.object(
                    producer, "git_hashes", side_effect=stop_second_batch):
                _, record = producer.retain("before", input, "cli", home, deadline=deadline)
            self.assertEqual(attempts, ["blob.bin", "tracked.ts", "blob.bin", "tracked.ts"])
            self.assertEqual(list((home / ".wakaclock/tool-boundary-evidence").rglob("stat-cache/*.json")), [])
            self.assertIsNone(record["metadata"]["snapshot"])
            self.assertEqual(record["metadata"]["numstat"], {})
            self.assertEqual(record["metadata"]["measurement_error"], "tool_boundary_budget_exceeded")

    def test_claude_hook_identity_ignores_a_cd_between_before_and_after(self):
        scripts = ROOT / "plugins/atoaxis-heartbeat/scripts"
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp); root = home / "repo"; (root / "sub").mkdir(parents=True)
            env = {**os.environ, "ATOAXIS_PRODUCER_HOME": str(home), "WAKACLOCK_CLI_PATH": str(home / "missing-cli")}
            def run(script, cwd, call, **extra):
                payload = {"session_id": "s", "tool_use_id": call, "tool_name": "Bash", "cwd": str(cwd), "tool_input": {}, **extra}
                result = subprocess.run(["bash", str(scripts / script)], input=json.dumps(payload).encode(), stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, env=env, cwd=cwd, timeout=20)
                self.assertEqual(result.returncode, 0, result.stderr.decode())
            def stored():
                spool = home / ".wakaclock/native-producer-spool"
                return [json.loads(p.read_text()) for p in primary_files(spool.rglob("*.json"))]
            def ids(phase):
                return {r["metadata"]["input"]["tool_event_id"] for r in stored() if r["metadata"]["phase"] == phase}
            # A shell call that `cd`s: the Post hook sees another directory.
            run("git-sweep-before.sh", root, "toolu_cd"); run("git-sweep-after.sh", root / "sub", "toolu_cd")
            self.assertEqual(len(ids("before")), 1)
            self.assertEqual(ids("before"), ids("after"))
            # An abort from yet another directory finds the same pending pair.
            run("git-sweep-before.sh", root, "toolu_abort"); run("tool-abort.sh", root / "sub", "toolu_abort")
            self.assertEqual(len(ids("before")), 2)
            self.assertEqual(len(ids("abort")), 1)
            self.assertTrue(ids("abort") <= ids("before"))
            # A different call never shares the identity, and nothing leaks into it.
            self.assertEqual(len(ids("before") | ids("after") | ids("abort")), 2)
            self.assertNotIn(str(root), json.dumps(sorted(ids("before"))))

if __name__ == "__main__":
    unittest.main()
