"""Opt-in pricing readback against a disposable kafka-spike Compose project."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import unittest
from urllib.request import urlopen
from uuid import uuid4

PROJECT = os.environ.get("PHASE5_TEST_PROJECT")
ROOT = Path(__file__).resolve().parents[2]
TOPIC = "wakaclock.ai-usage.v1"
MODELS = [
    ("openai", "codex", "gpt-6.3-astra", 48400),
    ("anthropic", "claude-code", "claude-sonnet-5-5", 14900),
    ("google", "antigravity", "gemini-4-neon", 18150),
]


def output(*args):
    return subprocess.check_output(args, text=True, timeout=12).strip()


@unittest.skipUnless(PROJECT, "requires a disposable Phase 5 project and test catalog")
class PricingReadback(unittest.TestCase):
    def test_prices_and_replay(self):
        self.assertRegex(PROJECT, r"^phase5-[a-z0-9]+$")
        endpoint = os.environ.get("DOCKER_HOST") or output(
            "docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        self.assertTrue(endpoint.startswith("unix://"))
        dc = ["docker", "compose", "--env-file", os.devnull, "-p", PROJECT,
              "-f", str(ROOT / "docker-compose.kafka-spike.yml")]
        for service, port, published in [("postgres", 5432, 15432), ("clickhouse", 8123, 18123),
                                         ("redpanda", 19092, 19092), ("rabbitmq", 5672, 15673)]:
            self.assertEqual(output(*dc, "port", service, str(port)), f"127.0.0.1:{published}")
        rpk = dc + ["exec", "-T", "redpanda", "rpk"]
        ch = dc + ["exec", "-T", "clickhouse", "clickhouse-client", "--query"]
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        directory = Path(tmp.name)
        path = directory / "history.json"
        catalog = json.loads(Path(os.environ["PHASE5_TEST_HISTORY"]).read_bytes())
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = dict(PATH=os.environ["PATH"], HOME=tmp.name, JWT_SECRET=secrets.token_hex(32),
                   POSTGRES_URL="postgres://atoaxis:atoaxis-test@127.0.0.1:15432/atoaxis_k0",
                   CLICKHOUSE_URL="http://127.0.0.1:18123", CLICKHOUSE_USER="default",
                   CLICKHOUSE_PASSWORD="default", CLICKHOUSE_DB="wakaclock",
                   ATOAXIS_AI_PRICING_HISTORY=str(path), ATOAXIS_EVENT_BUS_URL="127.0.0.1:19092",
                   ATOAXIS_AI_USAGE_INGEST_MODE="kafka", ATOAXIS_AI_USAGE_KAFKA_COHORT="all",
                   ATOAXIS_JOB_QUEUE_URL="amqp://atoaxis:atoaxis-test@127.0.0.1:15673/%2f",
                   KAFKA_CONSUMER_HEALTH_HOST="127.0.0.1", AI_USAGE_CONSUMER_HEALTH_PORT=str(port))
        log = directory / "worker.log"
        with log.open("wb") as stream:
            worker = subprocess.Popen([ROOT / "backend/api/target/debug/ai-usage-ingest"],
                                      cwd=directory, env=env, stdout=stream, stderr=subprocess.STDOUT)

        def cleanup():
            if worker.poll() is None:
                worker.kill()
            worker.wait(timeout=10)
        self.addCleanup(cleanup)

        def until(check):
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                if worker.poll() is not None:
                    self.fail(log.read_text()[-500:])
                if check():
                    return
                time.sleep(.3)
            self.fail(check.__name__ + " timeout: " + log.read_text()[-500:])

        def ready():
            try:
                with urlopen(f"http://127.0.0.1:{port}/ready", timeout=2) as response:
                    return response.status == 200
            except OSError:
                return False

        until(ready)
        tenant = str(uuid4())
        output(*dc, "exec", "-T", "postgres", "psql", "-U", "atoaxis", "-d", "atoaxis_k0",
               "-v", "ON_ERROR_STOP=1", "-c",
               f"INSERT INTO users(id, username) VALUES ('{tenant}','phase5-{tenant}')")
        expected = {}

        def send_batch(amounts):
            self.assertEqual(len(amounts), len(MODELS))
            messages = []
            for (provider, agent, model, _), amount in zip(MODELS, amounts):
                usage_id = str(uuid4())
                event = "au:v1:" + hashlib.sha256(usage_id.encode()).hexdigest()
                when = "2026-12-20T12:00:00Z"
                payload = dict(usage_event_id=usage_id, ai_session_id="test-"+usage_id, agent=agent,
                               provider=provider, model=model, occurred_at=when, token_source="transcript",
                               input_tokens=1000, output_tokens=1000, cache_read_tokens=1000,
                               cache_write_tokens=1000 if provider == "anthropic" else 0, prompt_count=1,
                               project_hint="pricing-fixture")
                if provider == "anthropic":
                    payload["cache_write_1h_tokens"] = 200
                record = dict(event_id=event, trace_id=event, idempotency_key=event, source="cli",
                              event_version=1, event_type="ai.usage.recorded", tenant_id=tenant,
                              occurred_at=when, received_at=when, payload=payload)
                expected[usage_id] = (model, amount)
                messages.append(json.dumps(record))

            def caught_up():
                group = output(*rpk, "group", "describe", "wakaclock.ai-usage.fact-sink")
                for line in group.splitlines():
                    fields = line.split()
                    if fields[:2] == [TOPIC, "0"]:
                        return fields[2].isdigit() and fields[2] == fields[3] and fields[4] == "0"
                return False

            for _ in range(2):
                subprocess.run(rpk + ["topic", "produce", TOPIC, "-k", tenant],
                               input="\n".join(messages)+"\n", text=True, stdout=subprocess.DEVNULL,
                               check=True, timeout=15)
                until(caught_up)
                rows = output(*ch, "SELECT usage_event_id,ai_model,input_tokens,output_tokens,project_id,"
                              "estimated_cost_microusd,pricing_version FROM wakaclock.ai_usage_events "
                              f"WHERE user_id='{tenant}' FORMAT JSONEachRow")
                data = [json.loads(line) for line in rows.splitlines()]
                self.assertEqual(len(data), len(expected))
                self.assertEqual({r["usage_event_id"] for r in data}, set(expected))
                for row in data:
                    model, price = expected[row["usage_event_id"]]
                    self.assertEqual(row["ai_model"], model)
                    self.assertIsNotNone(row["project_id"])
                    self.assertEqual((int(row["input_tokens"]), int(row["output_tokens"])), (1000, 1000))
                    actual = row["estimated_cost_microusd"]
                    self.assertEqual(None if actual is None else int(actual), price, model)
                    if price is None:
                        self.assertIsNone(row["pricing_version"])
                    else:
                        self.assertTrue(row["pricing_version"].startswith("api-standard-estimate-"))

        send_batch([None]*3)  # no catalog at startup
        path.write_text(json.dumps(catalog, sort_keys=True))
        send_batch([row[3] for row in MODELS])
        pending = catalog["providers"]["google"]["models"]["gemini-4-neon"]
        pending["pending"] = True
        checked = catalog["providers"]["anthropic"]["checked_at"]
        catalog["providers"]["anthropic"]["checked_at"] = 1
        path.write_text(json.dumps(catalog, sort_keys=True))
        send_batch([48400, None, None])
        pending["pending"] = False
        catalog["providers"]["anthropic"]["checked_at"] = checked
        catalog["providers"]["openai"]["models"][MODELS[0][2]]["versions"][-1]["rates"][0] += 1
        path.write_text(json.dumps(catalog, sort_keys=True))
        send_batch([None, 14900, 18150])
        path.write_text("{")
        send_batch([None]*3)
        worker.terminate()
        self.assertEqual(worker.wait(timeout=60), 0)
