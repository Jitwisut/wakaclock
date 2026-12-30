"""Synthetic disaster recovery. Docker is opt-in, local-only, with no published ports."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from uuid import uuid4

import recovery as dr


class Bundle(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.src = self.root / "source"
        self.src.mkdir()
        for part in dr.PARTS:
            (self.src / part).write_bytes(os.urandom(64))
        self.sealed = self.root / "sealed"
        self.target = self.root / "restore"
        self.digest = dr.seal(self.src, self.sealed, "cut1")

    def test_round_trip_and_no_overwrite(self):
        dr.verify(self.sealed, self.digest, "cut1", self.target)
        with self.assertRaises(FileExistsError):
            dr.verify(self.sealed, self.digest, "cut1", self.target)
        with self.assertRaises(FileExistsError):
            dr.seal(self.src, self.sealed, "cut2")
        self.assertEqual(dr.transfer(self.target), dr.transfer(self.src))

    def test_every_component_required_and_checked(self):
        for name in dr.PARTS:
            path = self.sealed / name
            original = path.read_bytes()
            path.unlink()
            with self.assertRaises(ValueError):
                dr.verify(self.sealed, self.digest, "cut1")
            path.write_bytes(bytes([original[0] ^ 1]) + original[1:])
            with self.assertRaises(ValueError):
                dr.verify(self.sealed, self.digest, "cut1", self.target)
            self.assertFalse(self.target.exists())
            path.write_bytes(original)

    def test_manifest_tampering_and_wrong_cut(self):
        with self.assertRaises(ValueError):
            dr.verify(self.sealed, self.digest, "cut2")
        path = self.sealed / dr.MANIFEST
        path.write_bytes(path.read_bytes() + b" ")
        with self.assertRaises(ValueError):
            dr.verify(self.sealed, self.digest, "cut1")

    def test_no_nested_target(self):
        with self.assertRaises(ValueError):
            dr.verify(self.sealed, self.digest, "cut1", self.sealed / "nested")
        dr.verify(self.sealed, self.digest, "cut1")

    def test_cli_restore_and_invalid_digest(self):
        def run(*args):
            return subprocess.run([sys.executable, "-B", dr.__file__, *args, "--checkpoint", "cli"],
                                  capture_output=True, text=True, timeout=10)
        bundle = self.root / "cli"
        result = run("seal", self.src, bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        digest = result.stdout.strip()
        self.assertRegex(digest, "^[a-f0-9]{64}$")
        self.assertEqual(run("verify", bundle, "--digest", digest).returncode, 0)
        self.assertEqual(run("stage", bundle, self.target, "--digest", "wrong").returncode, 1)
        self.assertFalse(self.target.exists())
        self.assertEqual(run("stage", bundle, self.target, "--digest", digest).returncode, 0)
        self.assertEqual(dr.transfer(self.target), dr.transfer(self.src))
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o700)

    def test_empty_extra_and_link_rejected(self):
        path = self.src / "redis"
        path.write_bytes(b"")
        with self.assertRaises(ValueError):
            dr.seal(self.src, self.target, "cut1")
        path.unlink()
        path.symlink_to(self.src / "postgres")
        with self.assertRaises(OSError):
            dr.seal(self.src, self.target, "cut1")
        (self.sealed / ".env").touch()
        with self.assertRaises(ValueError):
            dr.verify(self.sealed, self.digest, "cut1")


IMAGES = {
    "postgres": ("postgres:16", "/var/lib/postgresql/data", ["-e", "POSTGRES_PASSWORD=fixture"], []),
    "clickhouse": ("clickhouse/clickhouse-server:24.10", "/var/lib/clickhouse", [], []),
    "redis": ("redis:7-alpine", "/data", [], ["redis-server", "--appendonly", "yes"]),
    "rabbitmq": ("rabbitmq:3.13-management", "/var/lib/rabbitmq", [], []),
    "kafka": ("redpandadata/redpanda:v24.1.8", "/var/lib/redpanda/data", [],
              ["redpanda", "start", "--overprovisioned", "--smp=1", "--memory=1G", "--reserve-memory=0M",
               "--check=false", "--node-id=0", "--kafka-addr=127.0.0.1:9092",
               "--advertise-kafka-addr=127.0.0.1:9092", "--rpc-addr=127.0.0.1:33145",
               "--advertise-rpc-addr=127.0.0.1:33145"]),
}
HELPER = "redis:7-alpine"


def docker(*args, **kwargs):
    result = subprocess.run(["docker", *args], stdout=kwargs.pop("stdout", subprocess.PIPE),
                            stderr=subprocess.PIPE, timeout=120, **kwargs)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace")[-500:])
    return (result.stdout or b"").decode().strip()


@unittest.skipUnless(os.getenv("PHASE7_DRILL") == "1", "requires disposable local Docker")
class Drill(unittest.TestCase):
    def setUp(self):
        endpoint = os.getenv("DOCKER_HOST") or docker("context", "inspect", "--format",
                                                    "{{.Endpoints.docker.Host}}")
        self.assertTrue(endpoint.startswith("unix://"))
        self.assertFalse(os.getenv("DOCKER_CONTEXT"))
        self.assertFalse(os.getenv("DOCKER_TLS_VERIFY"))
        self.prefix = "phase7-" + uuid4().hex
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.active = {}
        self.event = str(uuid4())
        self.topic = "wakaclock.ai-usage.v1"
        self.group = "wakaclock.ai-usage.fact-sink"

    def remove_volume(self, volume):
        owner = docker("volume", "inspect", "--format", '{{index .Labels "drill"}}', volume)
        self.assertEqual(owner, self.prefix)
        docker("volume", "rm", volume)

    def volumes(self, stage):
        volumes = {}
        for part in dr.PARTS:
            name = f"{self.prefix}-{stage}-{part}"
            docker("volume", "create", "--label", f"drill={self.prefix}", name)
            self.addCleanup(self.remove_volume, name)
            volumes[part] = name
        return volumes

    def start(self, volumes):
        for part, (image, path, options, command) in IMAGES.items():
            cid = docker("run", "-d", "--pull=never", "--network=none", "--hostname", "dr-node",
                         "--label", f"drill={self.prefix}", "-v", f"{volumes[part]}:{path}",
                         *options, image, *command)
            self.active[part] = cid
        probes = dict(postgres=["psql", "-U", "postgres", "-c", "SELECT 1"],
                      clickhouse=["clickhouse-client", "-q", "SELECT 1"], redis=["redis-cli", "PING"],
                      rabbitmq=["rabbitmqadmin", "list", "queues"],
                      kafka=["rpk", "topic", "list"])
        for part, probe in probes.items():
            for attempt in range(90):
                try:
                    self.execute(part, *probe)
                    break
                except RuntimeError:
                    if attempt == 89 or docker("inspect", "-f", "{{.State.Running}}", self.active[part]) != "true":
                        print(part, docker("logs", "--tail", "5", self.active[part])[-500:])
                        raise
                    time.sleep(.5)

    def stop(self):
        failures = []
        for part, cid in list(self.active.items()):
            docker("stop", "-t", "45", cid)
            code = docker("inspect", "-f", "{{.State.ExitCode}}", cid)
            docker("rm", "-v", cid)
            del self.active[part]
            if code == "137":
                failures.append(part)
        self.assertFalse(failures, "forced shutdown during backup")

    def execute(self, part, *args, **kwargs):
        return docker("exec", "-i", self.active[part], *args, **kwargs)

    def helper(self, volume, *cmd, write=False, **kwargs):
        return docker("run", "--rm", "--pull=never", "--network=none", "--read-only", "-i",
                      "-v", volume + ":/snapshot:" + ("rw" if write else "ro"),
                      "--entrypoint", "sh", HELPER, "-ec", 'cd /snapshot; ' + cmd[0], **kwargs)

    def seed(self, volumes):
        event = self.event
        self.execute("postgres", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-c",
                     f"CREATE TABLE receipts(id uuid PRIMARY KEY, tokens int); INSERT INTO receipts VALUES ('{event}',42)")
        self.execute("clickhouse", "clickhouse-client", "--multiquery", "-q",
                     "CREATE TABLE usage_fixture(id UUID, tokens UInt64) ENGINE=MergeTree ORDER BY id;"
                     f"INSERT INTO usage_fixture VALUES ('{event}',42)")
        self.execute("redis", "redis-cli", "SET", "fixture", event)
        self.execute("rabbitmq", "rabbitmqadmin", "declare", "queue", "name=dr", "durable=true")
        self.execute("rabbitmq", "rabbitmqadmin", "publish", "routing_key=dr", "payload=" + event,
                     'properties={"delivery_mode":2}')
        self.execute("kafka", "rpk", "topic", "create", self.topic, "-p", "1", "-r", "1")
        self.execute("kafka", "rpk", "topic", "produce", self.topic, input=b"acknowledged\n")
        self.execute("kafka", "rpk", "group", "seek", self.group, "--to", "end",
                     "--topics", self.topic, "--allow-new-topics")
        self.execute("kafka", "rpk", "topic", "produce", self.topic, input=(event + "\n").encode())
        history = json.dumps({"schema": 1, "fixture": event}).encode()
        files = {"objects": {"blob": os.urandom(65536)},
                 "ai-pricing": {"history.json": history, "status.json": json.dumps(
                     {"history_sha256": hashlib.sha256(history).hexdigest()}).encode()},
                 "monitor-state": {"state.json": json.dumps({"outbox": [{"event_id": event}]}).encode()}}
        self.file_hashes = {}
        for part, content in files.items():
            for name, data in content.items():
                self.helper(volumes[part], f"mkdir -p data; cat >data/{name}", write=True, input=data)
                self.file_hashes[part, name] = hashlib.sha256(data).hexdigest()

    def check_data(self, volumes):
        expected = self.event + "\t42"
        self.assertEqual(self.execute("postgres", "psql", "-U", "postgres", "-At", "-F", "\t",
                                      "-c", "SELECT id,tokens FROM receipts"), expected)
        self.assertEqual(self.execute("clickhouse", "clickhouse-client", "-q",
                                      "SELECT id,tokens FROM usage_fixture"), expected)
        self.assertEqual(self.execute("redis", "redis-cli", "GET", "fixture"), self.event)
        report = self.execute("kafka", "rpk", "group", "describe", self.group)
        rows = [line.split()[:5] for line in report.splitlines() if line.startswith(self.topic)]
        self.assertEqual(rows, [[self.topic, "0", "1", "2", "1"]])
        self.assertEqual(self.execute("kafka", "rpk", "topic", "consume", self.topic, "-p", "0",
                                      "-o", "1", "-n", "1", "-f", "%v"), self.event)
        queue = self.execute("rabbitmq", "rabbitmqctl", "-q", "list_queues", "name",
                             "messages_ready", "messages_unacknowledged")
        self.assertIn("dr\t1\t0", queue.splitlines())
        for (part, name), digest in self.file_hashes.items():
            self.assertEqual(self.helper(volumes[part], f"sha256sum data/{name}").split()[0], digest)

    def test_offline_recovery(self):
        source = self.volumes("source")
        target = self.volumes("target")
        self.addCleanup(self.stop)
        self.start(source)
        self.seed(source)
        self.check_data(source)
        self.stop()
        exports = self.root / "exports"
        exports.mkdir()
        sealed, staged = self.root / "sealed", self.root / "staged"
        started = time.monotonic()
        for name, volume in source.items():
            with (exports / name).open("xb") as dest:
                self.helper(volume, "tar -czf - .", stdout=dest)
        digest = dr.seal(exports, sealed, self.prefix)
        print("sealed in seconds", round(time.monotonic() - started, 1))
        started = time.monotonic()
        dr.verify(sealed, digest, self.prefix, staged)
        with self.assertRaises(FileExistsError):
            dr.verify(sealed, digest, self.prefix, staged)
        for name, volume in target.items():
            with (staged / name).open("rb") as src:
                self.helper(volume, 'test -z "$(ls -A)"; tar -xzf -', write=True, stdin=src)
        self.start(target)
        self.check_data(target)
        # Read only the restored test queue, after verifying the initial depth.
        rows = self.execute("rabbitmq", "rabbitmqadmin", "-f", "raw_json", "get", "queue=dr",
                            "ackmode=ack_requeue_false", "count=2")
        self.assertEqual([item["payload"] for item in json.loads(rows)], [self.event])
        inserted = self.execute("postgres", "psql", "-U", "postgres", "-At", "-c",
                                f"INSERT INTO receipts VALUES ('{self.event}',42) ON CONFLICT DO NOTHING")
        self.assertEqual(inserted, "INSERT 0 0")
        print("restored and verified in seconds", round(time.monotonic() - started, 1))
