import base64
import contextlib
import io
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import preflight as gate


class ProductionConfig(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in (".env.example", "compose.yaml"):
            shutil.copyfile(gate.HERE / name, self.root / name)
        self.env = self.root / ".env"
        sample = (self.root / ".env.example").read_text()
        self.values = dict(re.findall(r"^([A-Z0-9_]+)=(.+)$", sample, re.M))
        # A developer shell may already export real credentials. Keep them
        # out of the isolated Compose render, including optional variables.
        clean_env = patch.dict(os.environ)
        clean_env.start()
        self.addCleanup(clean_env.stop)
        for key in self.values.keys() | gate.OPTIONAL | {k for k in os.environ if k.startswith("COMPOSE_")}:
            os.environ.pop(key, None)
        for name, value in self.values.items():
            self.values[name] = re.sub("<[^>]+>", "fixture", value)
        self.values.update(JWT_SECRET=secrets.token_hex(32),
                           ATOAXIS_WORKER_JWT_SECRET=secrets.token_hex(32),
                           ATOAXIS_KMS_KEY_ID=base64.b64encode(secrets.token_bytes(32)).decode(),
                           ATOAXIS_EVENT_BUS_URL="broker.internal:9092",
                           INTERNAL_API_SECRET=secrets.token_hex(32),
                           ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN=secrets.token_hex(32))
        self.write()

    def write(self, suffix=""):
        self.env.write_text("".join(f"{k}={v}\n" for k, v in self.values.items()) + suffix)
        self.env.chmod(0o600)

    def blocked(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            self.assertEqual(gate.main(self.root), 1)
        self.assertIn("BLOCKED", output.getvalue())
        for key in ("JWT_SECRET", gate.WORKER_KEY, gate.MASTER, "POSTGRES_URL"):
            if self.values.get(key):
                self.assertFalse(self.values[key] in output.getvalue())

    def test_compose_isolated_worker_credentials_and_permissions(self):
        gate.check(self.root)
        path = self.root / "compose.yaml"
        source = path.read_text()
        for before, after in [('65532:65532', '0:0'), ('127.0.0.1:8080:8080', '8080:8080'),
                              ('<<: *worker-env', '<<: *worker-env\n      INTERNAL_API_SECRET: leak')]:
            with self.subTest(before=before):
                self.assertIn(before, source)
                path.write_text(source.replace(before, after, 1))
                self.blocked()

    def test_shutdown_deadline_is_enforced_before_start(self):
        path = self.root / "compose.yaml"
        original = path.read_text()
        for override in ("", "stop_grace_period: 10s", "stop_grace_period: 60s\n  stop_signal: SIGKILL"):
            with self.subTest(override=override), patch.object(gate, "compose_model") as launch:
                path.write_text(original.replace("stop_grace_period: 60s", override))
                self.blocked()
                launch.assert_not_called()

    def test_original_template_without_optional_credentials(self):
        del self.values["INTERNAL_API_SECRET"]
        del self.values["ATOAXIS_OBJECT_STORE_S3_SESSION_TOKEN"]
        self.write()
        gate.check(self.root)

    def test_missing_env_and_unfilled_template_fail_before_compose(self):
        with patch.object(subprocess, "run") as run:
            self.env.unlink()
            self.blocked()
            shutil.copyfile(self.root / ".env.example", self.env)
            self.env.chmod(0o600)
            self.blocked()
            run.assert_not_called()

    def test_compose_failure_never_prints_raw_diagnostics(self):
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(
                1, ["docker"], stderr=self.values["JWT_SECRET"])) as run:
            self.blocked()
            run.assert_called_once()

    def test_file_permissions_and_link(self):
        self.env.chmod(0o644)
        self.blocked()
        target = self.env.rename(self.root / "private")
        target.chmod(0o600)
        self.env.symlink_to(target)
        self.blocked()

    def test_ambiguous_or_unsafe_inputs_fail_before_compose(self):
        with patch.object(subprocess, "run") as run:
            for line in ("JWT_SECRET=duplicate", "ALLOW_INSECURE_JWT_SECRET=1",
                         "COMPOSE_FILE=other", "TOKEN=${JWT_SECRET}", "INVALID"):
                self.write(line)
                self.blocked()
            self.write()
            with patch.dict(os.environ, {"JWT_SECRET": "override"}):
                self.blocked()
            run.assert_not_called()

    def test_missing_weak_or_reused_secrets_and_plaintext(self):
        original = self.values.copy()
        for name, value in [
            ("JWT_SECRET", "wakaclock-dev-secret-change-me"), ("JWT_SECRET", "x"*40),
            (gate.WORKER_KEY, original["JWT_SECRET"]), (gate.MASTER, "not-base64"),
            ("CLICKHOUSE_PASSWORD", original["JWT_SECRET"]),
            ("JWT_SECRET", base64.b64decode(original[gate.MASTER]).hex().upper()),
            (gate.MASTER, base64.b64encode(b"x"*31).decode()), ("REDIS_URL", "redis://:pw@host"),
            ("POSTGRES_URL", "postgres://a:b@host/db?sslmode=require&sslmode=disable"),
            ("CLICKHOUSE_URL", "http://host"), ("ATOAXIS_JOB_QUEUE_URL", "amqp://a:b@host"),
            ("POSTGRES_MAX_CONNECTIONS", "0"), ("PRESENCE_V2_ENABLED", "tru"),
            ("ATOAXIS_EVENT_BUS_URL", "localhost:9092"), ("ATOAXIS_EVENT_BUS_URL", "broker:99999"),
            ("ATOAXIS_EVENT_BUS_TLS", "false"), ("CORS_ORIGINS", "*"),
            ("CORS_ORIGINS", original["CORS_ORIGINS"] + ",https://foo.test/path"),
            ("ATOAXIS_APP_URL", "https://different.test"), ("TRUSTED_PROXY_IPS", "0.0.0.0"),
            ("CLICKHOUSE_PASSWORD", "<password>"), ("ATOAXIS_KMS_KEY_ID", None),
        ]:
            with self.subTest(name=name), patch.object(subprocess, "run") as run:
                self.values = original.copy()
                if value is None:
                    del self.values[name]
                else:
                    self.values[name] = value
                self.write()
                self.blocked()
                run.assert_not_called()

    def test_streams_choose_one_role_each_and_check_its_real_port(self):
        for heartbeat in ("verify", "kafka"):
            for usage in ("verify", "kafka"):
                with self.subTest(heartbeat=heartbeat, usage=usage):
                    self.values.update(ATOAXIS_INGEST_MODE=heartbeat,
                                       ATOAXIS_AI_USAGE_INGEST_MODE=usage,
                                       ATOAXIS_INGEST_KAFKA_COHORT="percent:10")
                    self.write()
                    model = gate.check(self.root)
                    services = model["services"]
                    self.assertEqual(len(services), 10)
                    hb = services["heartbeat-enrichment"]
                    ai = services["ai-usage-ingest"]
                    expected_hb = "heartbeat-verifier" if heartbeat == "verify" else "heartbeat-enrichment"
                    expected_ai = "ai-usage-verifier" if usage == "verify" else "ai-usage-ingest"
                    self.assertEqual(hb["entrypoint"], ["/usr/local/bin/" + expected_hb])
                    self.assertEqual(ai["entrypoint"], ["/usr/local/bin/" + expected_ai])
                    self.assertEqual(hb["healthcheck"]["test"][-1], "http://127.0.0.1:8082/ready")
                    port = 8086 if usage == "verify" else 8084
                    self.assertEqual(ai["healthcheck"]["test"][-1], f"http://127.0.0.1:{port}/ready")
                    self.assertNotIn("heartbeat-verifier", services)
                    self.assertNotIn("ai-usage-verifier", services)
                    gate.compose_model(self.root, model, ["config", "--quiet"])

    def test_wrong_mode_binary_or_health_target_blocks_before_start(self):
        path = self.root / "compose.yaml"
        source = path.read_text()
        self.values.update(ATOAXIS_INGEST_MODE="verify", ATOAXIS_AI_USAGE_INGEST_MODE="verify")
        self.write()
        for original, broken in [
                ("${PREFLIGHT_HEARTBEAT_BIN:?run preflight.py}", "heartbeat-enrichment"),
                ("${PREFLIGHT_AI_BIN:?run preflight.py}", "ai-usage-ingest"),
                ("8081/ready", "8080/health"),
                ("127.0.0.1:8080:8080", "127.0.0.1:8888:8080"),
                ("${PREFLIGHT_AI_PORT:?run preflight.py}/ready", "8080/health")]:
            self.assertIn(original, source)
            path.write_text(source.replace(original, broken))
            with patch.object(gate, "compose_model") as launch:
                self.blocked()
                launch.assert_not_called()

    def test_unsafe_rollout_settings_stop_before_compose(self):
        original = self.values.copy()
        for key, value in [("ATOAXIS_INGEST_MODE", "direct"),
                           ("ATOAXIS_AI_USAGE_INGEST_MODE", "other"),
                           ("ATOAXIS_INGEST_KAFKA_COHORT", "percent:101"),
                           ("ATOAXIS_AI_USAGE_KAFKA_COHORT", "users:bad"),
                           ("ATOAXIS_INGEST_STATE_SOURCE", "clickhouse"),
                           ("ATOAXIS_REPROCESS_MODE", "sync")]:
            with self.subTest(key=key), patch.object(subprocess, "run") as run:
                self.values = {**original, key: value}
                self.write()
                self.blocked()
                run.assert_not_called()

    def test_plain_compose_cannot_resolve_without_preflight(self):
        result = subprocess.run(
            ["docker", "compose", "--env-file", ".env", "-f", "compose.yaml", "config", "--quiet"],
            cwd=self.root, capture_output=True, timeout=30,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"preflight.py", result.stderr)

    def test_start_uses_only_checked_snapshot_and_fails_closed(self):
        model = gate.check(self.root)
        self.assertFalse(any(key.startswith("x-") for key in model))
        with patch.object(gate, "check_webhook_file"), patch.object(gate, "check", return_value=model), patch.object(gate, "compose_model") as invoke:
            invoke.return_value.stdout = b"api\njob-worker\n"
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(gate.main(self.root, up=True), 0)
            inventory, start = invoke.call_args_list
            self.assertEqual(inventory.args[2][:3], ["ps", "--all", "--orphans"])
            self.assertIs(inventory.args[1], start.args[1])
            self.assertEqual(start.args[2], ["up", "--detach", "--wait", "--no-build"])
            for legacy in (b"heartbeat-verifier", b"ai-usage-verifier"):
                invoke.reset_mock()
                invoke.return_value.stdout = legacy
                with contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(gate.main(self.root, up=True), 1)
                invoke.assert_called_once()
        with patch.object(gate, "compose_model", side_effect=subprocess.TimeoutExpired("config", 30)) as invoke:
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(gate.main(self.root, up=True), 1)
            invoke.assert_called_once()

    def test_project_override_and_snapshot_drift_block(self):
        with patch.dict(os.environ, COMPOSE_PROJECT_NAME="alternate"):
            self.blocked()
        with patch.object(gate, "compose_model") as render:
            render.return_value.stdout = b"{}"
            self.blocked()
            render.assert_called_once()

    def test_pricing_writer_has_no_credentials_and_consumers_cannot_write(self):
        model = gate.check(self.root)
        services = model["services"]
        self.assertFalse(services["pricing-sync"].get("environment"))
        for name in services:
            mounts = services[name].get("volumes", [])
            if name in {"api", "ai-usage-ingest"}:
                self.assertTrue(mounts[0]["read_only"])
            elif name not in {"pricing-sync", "monitor"}:
                self.assertEqual(mounts, [])
        path = self.root / "compose.yaml"
        source = path.read_text()
        for original, changed in [
                ("    image: atoaxis-pricing:local", "    image: atoaxis-pricing:local\n    env_file: .env"),
                ("        read_only: true", "        read_only: false"),
                ("    volumes: *pricing-reader", "    volumes: []"),
                ("    volumes: [\"ai-pricing:/catalog\"]", "    volumes: [\"/tmp:/catalog\"]"),
                ("    read_only: true", "    read_only: false"),
                ("/catalog/data/history.json", "/tmp/history.json"),
                ("  ai-pricing:\n", "  ai-pricing:\n    name: other\n")]:
            with self.subTest(change=changed):
                self.assertIn(original, source)
                path.write_text(source.replace(original, changed, 1))
                self.blocked()

    def test_monitor_isolated_and_metrics_private(self):
        path = self.root / "compose.yaml"
        source = path.read_text()
        for old, new in [
                ("    secrets: [monitor-webhook]", "    env_file: .env"),
                ("    read_only: true", '    ports: ["9090:9090"]'),
                ("monitor-state:/state", "ai-pricing:/state"),
                ("/etc/atoaxis/monitor-webhook", "/etc/other"),
                ("    env_file: .env", "    env_file: .env\n    secrets: [monitor-webhook]"),
                ('ATOAXIS_METRICS_PORT: "9090"', 'ATOAXIS_METRICS_PORT: "9091"'),
                ("8080/ready", "8080/live")]:
            with self.subTest(old=old):
                self.assertIn(old, source)
                path.write_text(source.replace(old, new, 1))
                self.blocked()

    def test_secret_permissions(self):
        path = self.root / "hook"
        path.write_text("https://example.invalid/test")
        path.chmod(0o644)
        with self.assertRaises(gate.Blocked):
            gate.check_webhook_file(path)
        link = self.root / "symlink"
        link.symlink_to(path)
        with self.assertRaises(gate.Blocked):
            gate.check_webhook_file(link)
