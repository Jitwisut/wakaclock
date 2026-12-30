"""Opt-in process test. Only run on the disposable kafka-spike Compose project."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "backend/api/target/debug"
PROJECT = os.environ.get("PHASE4_TEST_PROJECT", "")
HOST = "127.0.0.1"
COMPOSE = ["docker", "compose", "--env-file", os.devnull, "-p", PROJECT,
           "-f", str(ROOT / "docker-compose.kafka-spike.yml")]
PSQL = COMPOSE + ["exec", "-T", "postgres", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
                  "-U", "atoaxis", "-d", "atoaxis_k0"]
LOCKS = "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=731092026"


def output(*cmd):
    return subprocess.check_output(cmd, text=True, timeout=10).strip()


def free_port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return str(sock.getsockname()[1])


@unittest.skipUnless(PROJECT, "requires a dedicated Phase 4 test project")
class WorkerLifecycle(unittest.TestCase):
    def setUp(self):
        self.assertRegex(PROJECT, r"^phase4-[a-z0-9]+$")
        endpoint = os.environ.get("DOCKER_HOST") or output(
            "docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        self.assertTrue(endpoint.startswith("unix://"), "use a local Docker socket")
        for service, internal, external in [("postgres", 5432, 15432), ("clickhouse", 8123, 18123),
                                            ("redpanda", 19092, 19092), ("rabbitmq", 5672, 15673)]:
            self.assertEqual(output(*COMPOSE, "port", service, str(internal)), f"{HOST}:{external}")
        self.assertEqual(output(*PSQL, "-c", LOCKS), "0")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.assertFalse(any((p / ".env").exists() for p in [self.directory, *self.directory.parents]),
                         "test working directory must not inherit a dotenv file")
        self.children = {}
        self.addCleanup(self.cleanup_children)

    def cleanup_children(self):
        for child in self.children.values():
            if child.poll() is None:
                child.kill()
            child.wait(timeout=10)

    def start(self, name):
        log = self.directory / name
        with log.open("ab") as stream:
            self.children[name] = subprocess.Popen([str(BIN / name)], env=self.env, cwd=self.directory,
                                                   stdout=stream, stderr=subprocess.STDOUT)

    def wait_for(self, condition, timeout=90):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for name, child in self.children.items():
                if child.poll() is not None:
                    self.fail(f"{name} exited {child.returncode}: " +
                              (self.directory / name).read_text()[-700:])
            if condition():
                return
            time.sleep(.25)
        self.fail("deadline exceeded for " + condition.__name__)

    def exercise(self, mode):
        workers = {"wakaclock-server": "SERVER", "job-worker": "ATOAXIS_JOB_WORKER_HEALTH",
                   "projection-worker": "PROJECTION_WORKER_HEALTH",
                   "ai-session-worker": "AI_SESSION_WORKER_HEALTH",
                   "account-deletion": "ACCOUNT_DELETION_WORKER_HEALTH",
                   "export-worker": "EXPORT_WORKER_HEALTH"}
        if mode == "verify":
            workers.update({"heartbeat-verifier": "KAFKA_CONSUMER_HEALTH",
                            "ai-usage-verifier": "AI_USAGE_VERIFIER_HEALTH"})
        else:
            workers.update({"heartbeat-enrichment": "KAFKA_CONSUMER_HEALTH",
                            "ai-usage-ingest": "AI_USAGE_CONSUMER_HEALTH"})
        self.env = dict(HOME=str(self.directory), PATH=os.environ["PATH"], JWT_SECRET=secrets.token_hex(32),
                        CLICKHOUSE_URL="http://127.0.0.1:18123", CLICKHOUSE_USER="default",
                        CLICKHOUSE_PASSWORD="default", CLICKHOUSE_DB="wakaclock",
                        POSTGRES_URL="postgres://atoaxis:atoaxis-test@127.0.0.1:15432/atoaxis_k0",
                        ATOAXIS_EVENT_BUS_URL="127.0.0.1:19092", ATOAXIS_INGEST_MODE=mode,
                        ATOAXIS_AI_USAGE_INGEST_MODE=mode, ATOAXIS_INGEST_STATE_SOURCE="postgres",
                        ATOAXIS_INGEST_KAFKA_COHORT="all", ATOAXIS_AI_USAGE_KAFKA_COHORT="all",
                        ATOAXIS_JOB_QUEUE_URL="amqp://atoaxis:atoaxis-test@127.0.0.1:15673/%2f",
                        ATOAXIS_EXPORT_MODE="job", ATOAXIS_ACCOUNT_DELETION_MODE="job",
                        ATOAXIS_PROJECTION_REBUILD_MODE="job", ATOAXIS_REPROCESS_MODE="job",
                        ATOAXIS_OBJECT_STORE_S3_ENDPOINT="https://127.0.0.1:1",
                        ATOAXIS_OBJECT_STORE_S3_BUCKET="phase4-test",
                        ATOAXIS_OBJECT_STORE_S3_ACCESS_KEY="test", ATOAXIS_OBJECT_STORE_S3_SECRET_KEY="test",
                        ATOAXIS_METRICS_PORT=free_port())
        ports = {self.env["ATOAXIS_METRICS_PORT"]}
        for prefix in workers.values():
            port = free_port()
            while port in ports:
                port = free_port()
            ports.add(port)
            self.env[prefix + "_HOST"] = HOST
            self.env[prefix + "_PORT"] = port

        def waiting_sessions():
            sql = LOCKS.replace("count(*)", "pid") + " AND NOT granted"
            return set(output(*PSQL, "-c", sql).splitlines())

        def all_waiting():
            return len(waiting_sessions()) == len(workers)

        # This dedicated psql session holds the same lock as the API.
        with subprocess.Popen(PSQL, stdin=subprocess.PIPE, text=True, stdout=subprocess.DEVNULL) as owner:
            owner.stdin.write("SELECT pg_advisory_lock(731092026);\n")
            owner.stdin.flush()
            self.wait_for(lambda: output(*PSQL, "-c", LOCKS + " AND granted") == "1", 10)
            for name in workers:
                self.start(name)
            self.wait_for(all_waiting)
            initial = waiting_sessions()
            interrupted = self.children["job-worker"]
            interrupted.terminate()
            self.assertEqual(interrupted.wait(timeout=10), -signal.SIGTERM)
            self.start("job-worker")
            # A disconnected backend can remain queued until it acquires the
            # advisory lock. Identify the replacement by its new session.
            self.wait_for(lambda: bool(waiting_sessions() - initial))
        self.assertEqual(owner.returncode, 0)

        pending = set(workers)

        def all_ready():
            for name in pending.copy():
                port = self.env[workers[name] + "_PORT"]
                path = "health" if name == "wakaclock-server" else "ready"
                try:
                    with urlopen(f"http://{HOST}:{port}/{path}", timeout=2) as response:
                        if response.status == 200:
                            pending.remove(name)
                except OSError:
                    pass
            return not pending

        try:
            self.wait_for(all_ready)
        finally:
            if pending:
                print("Not ready:", sorted(pending))
        self.assertEqual(output(*PSQL, "-c", LOCKS), "0")
        if mode == "kafka":
            self.interrupt_delivery()
        deadline = time.monotonic() + 60
        for child in self.children.values():
            child.terminate()
        for name, child in self.children.items():
            self.assertEqual(child.wait(timeout=max(0, deadline-time.monotonic())), 0, name)

    def interrupt_delivery(self):
        # Block inside the actual sink, after poll but before the first write.
        # Use a new test tenant so the barrier cannot delay any other record.
        tenant = str(uuid4())
        output(*PSQL, "-c", f"INSERT INTO users (id,username) VALUES ('{tenant}','phase4-{tenant}')")
        heartbeat = "phase4-" + str(uuid4())
        event = f"hb:{heartbeat}:0"
        now = datetime.now(timezone.utc)
        payload = dict(heartbeat_id=heartbeat, revision=0, entity="src/reliability.rs", entity_type="file",
                       date=now.date().isoformat(), time=now.timestamp(), created_at=now.isoformat(),
                       project="phase4", machine="fixture", operating_system="", editor="fixture",
                       user_agent="phase4", dependencies=[], category="coding", is_write=True,
                       actor_type="unknown", actor_confidence=0, is_ai_generated=False, active_seconds=1.0)
        record = json.dumps(dict(event_id=event, event_type="heartbeat.recorded", event_version=1,
                                 tenant_id=tenant, trace_id=event, idempotency_key=event, payload=payload,
                                 occurred_at=now.isoformat(), received_at=now.isoformat(), source="api"))
        rpk = COMPOSE + ["exec", "-T", "redpanda", "rpk"]
        topic = "wakaclock.heartbeat.v1"
        worker = "heartbeat-enrichment"

        def publish():
            subprocess.run(rpk + ["topic", "produce", topic, "-k", tenant], input=record+"\n",
                           text=True, check=True, timeout=10, stdout=subprocess.DEVNULL)

        def offsets():
            report = output(*rpk, "group", "describe", "wakaclock.heartbeat.fact-sink")
            for line in report.splitlines():
                fields = line.split()
                if fields[:2] == [topic, "0"]:
                    return tuple(int(value) if value.isdigit() else None for value in fields[2:5])
            return None

        def counts():
            where = f"WHERE user_id='{tenant}' AND heartbeat_id='{heartbeat}'"
            query = "SELECT " + ", ".join(f"(SELECT count() FROM wakaclock.{table} {where})"
                                          for table in ("heartbeats", "heartbeats_canonical",
                                                        "activity_intervals FINAL"))
            return output(*COMPOSE, "exec", "-T", "clickhouse", "clickhouse-client", "--query", query)

        def hold_account(owner):
            owner.stdin.write(f"SET application_name='phase4-{tenant}';\n"
                              f"SELECT pg_advisory_lock(hashtextextended('account-delete:v1:{tenant}',73111));\n")
            owner.stdin.flush()
            held = ("SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING(pid) "
                    f"WHERE a.application_name='phase4-{tenant}' AND l.locktype='advisory' AND l.granted")
            self.wait_for(lambda: output(*PSQL, "-c", held) == "1", 10)
            publish()
            blocked = ("SELECT count(*) FROM pg_stat_activity a JOIN pg_stat_activity b "
                       f"ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE b.application_name='phase4-{tenant}'")
            self.wait_for(lambda: output(*PSQL, "-c", blocked) == "1", 20)

        with subprocess.Popen(PSQL, stdin=subprocess.PIPE, text=True, stdout=subprocess.DEVNULL) as owner:
            hold_account(owner)
            self.assertEqual(counts(), "0\t0\t0")
            committed, end, _ = offsets()
            self.assertGreater(end, 0)
            self.assertIn(committed, (None, end - 1))
            self.children[worker].kill()
            self.assertEqual(self.children[worker].wait(timeout=10), -signal.SIGKILL)
        self.assertEqual(owner.returncode, 0)
        self.start(worker)
        # Recovery must work before any new activity is published.
        self.wait_for(lambda: offsets() == (end, end, 0), 45)
        self.assertEqual(counts(), "1\t1\t1")
        # Hold the retry beyond Compose's former 10s cutoff. SIGTERM must
        # drain the in-flight batch, then release the consumer cleanly.
        with subprocess.Popen(PSQL, stdin=subprocess.PIPE, text=True, stdout=subprocess.DEVNULL) as owner:
            hold_account(owner)
            self.children[worker].terminate()
            time.sleep(11)
            self.assertIsNone(self.children[worker].poll())
            self.assertEqual(offsets(), (end, end + 1, 1))
        self.assertEqual(owner.returncode, 0)
        self.assertEqual(self.children[worker].wait(timeout=45), 0)
        del self.children[worker]
        self.assertEqual(offsets(), (end + 1, end + 1, 0))
        self.assertEqual(counts(), "1\t1\t1")

    def test_kafka_startup(self):
        self.exercise("kafka")

    def test_verify_startup(self):
        self.exercise("verify")
