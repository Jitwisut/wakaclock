"""Opt in only with a disposable local phase6-* kafka-spike project."""
import base64
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from threading import Thread
import time
import unittest

from test_reliability import BIN, HOST, ROOT, free_port, output
from monitor import get

PROJECT = os.environ.get("PHASE6_TEST_PROJECT")
TOPIC = "wakaclock.ai-usage.v1"
GROUP = "wakaclock.ai-usage.fact-sink"


@unittest.skipUnless(PROJECT, "requires disposable infrastructure")
class Health(unittest.TestCase):
    def test_probes(self):
        self.assertRegex(PROJECT, "^phase6-[a-z0-9]+$")
        endpoint = os.environ.get("DOCKER_HOST") or output(
            "docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        self.assertTrue(endpoint.startswith("unix://"))
        dc = ["docker", "compose", "--env-file", os.devnull, "-p", PROJECT,
              "-f", str(ROOT / "docker-compose.kafka-spike.yml")]
        for service, port, external in [("postgres", 5432, 15432), ("clickhouse", 8123, 18123),
                                        ("redpanda", 19092, 19092), ("rabbitmq", 5672, 15673),
                                        ("rabbitmq", 15672, 15672)]:
            self.assertEqual(output(*dc, "port", service, str(port)), f"{HOST}:{external}")
        rpk = dc + ["exec", "-T", "redpanda", "rpk"]
        # Seed a known commit before starting probes. No consumers run on this fixture.
        output(*rpk, "group", "seek", GROUP, "--to", "end", "--topics", TOPIC, "--allow-new-topics")
        subprocess.run(rpk + ["topic", "produce", TOPIC], input=b"fixture\n", check=True, timeout=15)

        def offset():
            rows = output(*rpk, "group", "describe", GROUP)
            row, = [line.split() for line in rows.splitlines() if line.startswith(TOPIC)]
            self.assertEqual(int(row[3])-int(row[2]), 1)
            return row[:4]

        before = offset()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.assertFalse(any((d / ".env").exists() for d in (root, *root.parents)))
        requests = []

        class Bucket(BaseHTTPRequestHandler):
            code = 200

            def do_HEAD(self):
                requests.append((self.path, "Authorization" in self.headers))
                self.send_response(self.code)
                self.end_headers()

            def log_message(self, *args):
                pass

        bucket = ThreadingHTTPServer((HOST, 0), Bucket)
        Thread(target=bucket.serve_forever, daemon=True).start()
        self.addCleanup(bucket.server_close)
        self.addCleanup(bucket.shutdown)
        redis = output("docker", "run", "--rm", "-d", "--pull=never", "-p", "127.0.0.1::6379",
                       "redis:7-alpine", "redis-server", "--save", "", "--appendonly", "no")
        self.addCleanup(output, "docker", "stop", "-t", "2", redis)
        redis_addr = output("docker", "port", redis, "6379/tcp")
        self.assertRegex(redis_addr, r"^127\.0\.0\.1:[0-9]+$")
        api, metrics, jobs = free_port(), free_port(), free_port()
        env = dict(PATH=os.environ["PATH"], HOME=str(root), JWT_SECRET=secrets.token_hex(32),
                   REDIS_URL="redis://" + redis_addr, PRESENCE_V2_ENABLED="true",
                   SERVER_HOST=HOST, SERVER_PORT=api, ATOAXIS_METRICS_PORT=metrics,
                   ATOAXIS_JOB_WORKER_HEALTH_HOST=HOST, ATOAXIS_JOB_WORKER_HEALTH_PORT=jobs,
                   CLICKHOUSE_URL="http://127.0.0.1:18123", CLICKHOUSE_USER="default",
                   CLICKHOUSE_PASSWORD="default", CLICKHOUSE_DB="wakaclock",
                   POSTGRES_URL="postgres://atoaxis:atoaxis-test@127.0.0.1:15432/atoaxis_k0",
                   ATOAXIS_EVENT_BUS_URL="127.0.0.1:19092", ATOAXIS_INGEST_MODE="kafka",
                   ATOAXIS_AI_USAGE_INGEST_MODE="kafka", ATOAXIS_INGEST_STATE_SOURCE="postgres",
                   ATOAXIS_INGEST_KAFKA_COHORT="all", ATOAXIS_AI_USAGE_KAFKA_COHORT="all",
                   ATOAXIS_JOB_QUEUE_URL="amqp://atoaxis:atoaxis-test@127.0.0.1:15673/%2f",
                   ATOAXIS_EXPORT_MODE="job", ATOAXIS_ACCOUNT_DELETION_MODE="job",
                   ATOAXIS_PROJECTION_REBUILD_MODE="job", ATOAXIS_REPROCESS_MODE="job",
                   ATOAXIS_OBJECT_STORE_S3_ENDPOINT=f"http://{HOST}:{bucket.server_port}",
                   ATOAXIS_OBJECT_STORE_ALLOW_HTTP="true", ATOAXIS_OBJECT_STORE_S3_BUCKET="phase6-test",
                   ATOAXIS_OBJECT_STORE_S3_ACCESS_KEY="test", ATOAXIS_OBJECT_STORE_S3_SECRET_KEY="test")
        children = []

        def start(name):
            with (root / name).open("ab") as log:
                child = subprocess.Popen([str(BIN / name)], cwd=root, env=env, stdout=log, stderr=log)
            self.addCleanup(child.wait, timeout=10)
            self.addCleanup(child.kill)
            children.append((name, child))

        def wait(condition):
            for _ in range(180):
                for name, child in children:
                    if child.poll() is not None:
                        self.fail((root / name).read_text()[-800:])
                if condition():
                    return
                time.sleep(.25)
            self.fail(str((get(HOST, metrics, "/metrics") or "")[-1000:]))

        def has(metric):
            return metric in (get(HOST, metrics, "/metrics") or "").splitlines()

        start("wakaclock-server")
        wait(lambda: get(HOST, api, "/ready") is not None)
        self.assertIsNotNone(get(HOST, api, "/health"))
        self.assertIsNone(get(HOST, api, "/metrics"))
        start("job-worker")
        wait(lambda: get(HOST, jobs, "/ready") is not None)
        self.assertIn("atoaxis_", get(HOST, jobs, "/metrics"))
        auth = base64.b64encode(b"atoaxis:atoaxis-test").decode()

        def rabbit(path, body=None):
            client = http.client.HTTPConnection(HOST, 15672, timeout=4)
            client.request("POST" if body else "GET", "/api/" + path, body,
                           {"Authorization": "Basic " + auth, "Content-Type": "application/json"})
            response = client.getresponse()
            self.assertEqual(response.status, 200)
            data = json.loads(response.read())
            client.close()
            return data

        dlq = "wakaclock.jobs.dlq"
        queue = "queues/%2F/" + dlq
        previous = rabbit(queue).get("messages_ready", 0)
        result = rabbit("exchanges/%2F/amq.default/publish", json.dumps(dict(
            properties=dict(delivery_mode=2), routing_key=dlq, payload="test", payload_encoding="string")))
        self.assertTrue(result["routed"])
        lag = 'atoaxis_kafka_committed_lag{stream="ai_usage"} 1'
        wait(lambda: has('atoaxis_dependency_up{dependency="rabbitmq"} 1') and has(lag))
        self.assertTrue(has('atoaxis_dependency_up{dependency="s3"} 1'), requests)
        self.assertEqual(set(requests), {("/phase6-test/", True)})
        wait(lambda: rabbit(queue).get("messages_ready", 0) == previous + 1)
        total = rabbit(queue)["messages_ready"]
        depth = f'atoaxis_rabbitmq_messages_ready{{queue="{dlq}"}} {total}'
        wait(lambda: has(depth))
        Bucket.code = 403
        wait(lambda: has('atoaxis_dependency_up{dependency="s3"} 0'))
        self.assertIsNotNone(get(HOST, api, "/ready"))
        Bucket.code = 200
        # Simulate hung dependencies to exercise deadlines, then observe recovery.
        services = ["postgres", "clickhouse", "rabbitmq"]
        try:
            output("docker", "pause", redis)
            output(*dc, "pause", *services)
            wait(lambda: all(has(f'atoaxis_dependency_up{{dependency="{name}"}} 0')
                             for name in services + ["redis"]))
            self.assertIsNone(get(HOST, api, "/ready"))
            self.assertIsNotNone(get(HOST, api, "/live"))
        finally:
            output(*dc, "unpause", *services)
            output("docker", "unpause", redis)
        wait(lambda: get(HOST, api, "/ready") is not None and has(depth))
        try:
            subprocess.run(dc + ["stop", "redpanda"], check=True, timeout=60)
            wait(lambda: has('atoaxis_dependency_up{dependency="kafka_ai_usage"} 0'))
            self.assertIsNone(get(HOST, api, "/ready"))
            self.assertIsNotNone(get(HOST, api, "/live"))
        finally:
            subprocess.run(dc + ["start", "redpanda"], timeout=60, check=True)
        wait(lambda: get(HOST, api, "/ready") is not None and has(lag))
        self.assertTrue(has('atoaxis_dependency_up{dependency="s3"} 1'))
        self.assertEqual(before, offset())
        self.assertEqual(total, rabbit(queue)["messages_ready"])
        self.assertTrue(has(depth))


if __name__ == "__main__":
    unittest.main()
