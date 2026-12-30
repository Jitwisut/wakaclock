"""Bounded synthetic ingest benchmark. No remote targets or user credentials."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime, timezone
import http.client
import json
import math
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import tempfile
import time
from uuid import UUID, uuid4

ROOT = Path(__file__).resolve().parents[2]
BIN = ROOT / "backend/api/target/debug"
HOST = "127.0.0.1"
STREAMS = {"heartbeat": "wakaclock.heartbeat.v1", "ai": "wakaclock.ai-usage.v1"}
DLQ = "wakaclock.ingest.dlq.v1"
AGENTS = [("codex", "openai", "gpt-6.3-astra"), ("claude-code", "anthropic", "claude-sonnet-5-5"),
          ("antigravity", "google", "gemini-4-neon")]
PATHS = {"heartbeat": "/api/v1/users/current/heartbeats.bulk", "ai": "/api/v1/ai/usage"}


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def emit(**data):
    print(json.dumps(data, sort_keys=True), flush=True)


def percentile(samples, percent):
    return round(sorted(samples)[math.ceil(len(samples) * percent / 100) - 1], 2)


def fixture(stream, first, start):
    records = []
    for i, (agent, provider, model) in enumerate(AGENTS, first):
        when = start + i
        if stream == "heartbeat":
            records.append(dict(heartbeat_id=str(uuid4()), entity=f"src/task{i}.rs", entity_type="file",
                                time=float(when), active_seconds=1.0, project="phase8", language="Rust", editor="fixture"))
        else:
            records.append(dict(usage_event_id=str(uuid4()), ai_session_id=f"fixture-{agent}-{i // 30}",
                                occurred_at=datetime.fromtimestamp(when, timezone.utc).isoformat(),
                                agent=agent, provider=provider, model=model, token_source="transcript",
                                input_tokens=100 + i, output_tokens=10 + i, cache_read_tokens=5,
                                cache_write_tokens=0, prompt_count=1, project_hint="phase8"))
    return records


def ack(stream, records, status, data):
    if status != 202 or not isinstance(data, dict):
        return False
    if stream == "heartbeat":
        return data.get("status") == "ok" and data.get("responses") == [
            [{"data": {"id": row["heartbeat_id"]}}, 201] for row in records]
    return (data.get("contract_version") == 2 and data.get("processing_state") == "pending"
            and data.get("accepted") == data.get("received") == len(records)
            and data.get("duplicates_in_batch") == 0)


def request(port, path, payload=None, token=None):
    conn = http.client.HTTPConnection(HOST, port, timeout=15)
    headers = {"Content-Type": "application/json", "X-AtoAxis-Ai-Usage-Contract": "2"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        conn.request("POST" if payload is not None else "GET", path,
                     json.dumps(payload).encode() if payload is not None else None, headers)
        response = conn.getresponse()
        body = response.read()
        try:
            return response.status, json.loads(body)
        except ValueError:
            return response.status, None
    except (OSError, http.client.HTTPException):
        return 0, None
    finally:
        conn.close()


def output(*args):
    return subprocess.check_output(args, timeout=120, text=True).strip()


def wait(check, timeout=90):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(.5)
    raise RuntimeError("timeout waiting for " + check.__name__)


def parse_offsets(text, topic):
    rows = [line.split() for line in text.splitlines() if line.split()[:1] == [topic]]
    require(len(rows) == 1 and rows[0][1] == "0", "missing or unexpected partition")
    row = rows[0]
    if row[2] == "-":
        return None, int(row[3]), None
    committed, end, lag = map(int, row[2:5])
    require(0 <= committed <= end and lag == end - committed, "inconsistent offsets")
    return committed, end, lag


def compare(expected, actual, table):
    delta = Counter(expected)
    delta.subtract(actual)
    missing = sum((+delta).values())
    extra = sum((-delta).values())
    require(not missing and not extra, f"{table}: missing={missing}, extra_or_changed={extra}")


class Lab:
    def __init__(self, stack):
        self.stack = stack
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        require(not any((p / ".env").exists() for p in [self.root, *self.root.parents]), "dotenv unsafe")
        require(not os.getenv("DOCKER_CONTEXT") and not os.getenv("DOCKER_HOST"), "local context only")
        endpoint = output("docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
        require(endpoint.startswith("unix://"), "local Docker required")
        project = "phase8-" + uuid4().hex
        self.dc = ["docker", "--host", endpoint, "compose", "--env-file", os.devnull, "-p", project,
                   "-f", str(ROOT / "docker-compose.kafka-spike.yml")]
        self.rpk = self.dc + ["exec", "-T", "redpanda", "rpk"]
        self.children = {}
        self.expected = {"heartbeat": [], "ai": []}
        self.last_ack = None
        self.origin = int(time.time()) - 3600
        self.ports = {}
        with ExitStack() as sockets:
            for name in ("SERVER", "ATOAXIS_METRICS", "KAFKA_CONSUMER_HEALTH", "AI_USAGE_CONSUMER_HEALTH"):
                sock = sockets.enter_context(socket.socket())
                sock.bind((HOST, 0))
                self.ports[name + "_PORT"] = str(sock.getsockname()[1])
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.root), JWT_SECRET=secrets.token_hex(32),
                        SERVER_HOST=HOST, KAFKA_CONSUMER_HEALTH_HOST=HOST, **self.ports,
                        CLICKHOUSE_URL="http://127.0.0.1:18123", CLICKHOUSE_USER="default",
                        CLICKHOUSE_PASSWORD="default", CLICKHOUSE_DB="wakaclock",
                        POSTGRES_URL="postgres://atoaxis:atoaxis-test@127.0.0.1:15432/atoaxis_k0",
                        ATOAXIS_EVENT_BUS_URL="127.0.0.1:19092", ATOAXIS_INGEST_MODE="kafka",
                        ATOAXIS_AI_USAGE_INGEST_MODE="kafka", ATOAXIS_INGEST_STATE_SOURCE="postgres",
                        ATOAXIS_INGEST_KAFKA_COHORT="all", ATOAXIS_AI_USAGE_KAFKA_COHORT="all",
                        ATOAXIS_JOB_QUEUE_URL="amqp://atoaxis:atoaxis-test@127.0.0.1:15673/%2f")

    def boot(self):
        require(not output(*self.dc, "ps", "-aq"), "project collision")
        self.stack.callback(output, *self.dc, "down", "-v")
        output(*self.dc, "up", "-d", "--wait", "--pull", "never")
        for name, port, exposed in [("postgres", 5432, 15432), ("clickhouse", 8123, 18123),
                                    ("rabbitmq", 5672, 15673), ("redpanda", 19092, 19092)]:
            require(output(*self.dc, "port", name, str(port)) == f"{HOST}:{exposed}", "wrong port")
        output(*self.rpk, "topic", "create", *STREAMS.values(), DLQ, "-p", "1", "-r", "1")
        for name, port in [("wakaclock-server", "SERVER_PORT"), ("heartbeat-enrichment", "KAFKA_CONSUMER_HEALTH_PORT"),
                           ("ai-usage-ingest", "AI_USAGE_CONSUMER_HEALTH_PORT")]:
            log = self.stack.enter_context((self.root / name).open("wb"))
            child = subprocess.Popen([BIN / name], cwd=self.root, env=self.env, stdout=log, stderr=log)
            self.children[name] = child
            self.stack.callback(self.shutdown, child)

            def ready():
                self.running()
                return request(self.ports[port], "/ready")[0] == 200
            wait(ready)
        status, auth = request(self.ports["SERVER_PORT"], "/api/v1/auth/register",
                               dict(username="load-" + secrets.token_hex(6), password=secrets.token_urlsafe(32)))
        require(status == 200, f"registration {status}")
        self.tenant = UUID(auth["data"]["user_id"])
        status, data = request(self.ports["SERVER_PORT"], "/api/v1/users/current/api_key", {}, auth["data"]["token"])
        require(status in (200, 201), f"key creation {status}")
        self.token = data["data"]["api_key"]

    @staticmethod
    def shutdown(child):
        if child.poll() is None:
            child.send_signal(signal.SIGCONT)
            child.terminate()
            try:
                child.wait(timeout=35)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()

    def running(self):
        for name, child in self.children.items():
            require(child.poll() is None, name + " exited unexpectedly")

    def hit(self, item):
        stream, records = item
        started = time.perf_counter()
        status, data = request(self.ports["SERVER_PORT"], PATHS[stream], records, self.token)
        return stream, status, ack(stream, records, status, data), (time.perf_counter() - started) * 1000

    def wave(self, label, clients, count, replay=None):
        self.running()
        items = []
        if replay is None:
            for i in range(count):
                stream = "heartbeat" if i % 2 == 0 else "ai"
                records = fixture(stream, len(self.expected[stream]), self.origin)
                items.append((stream, records))
                self.expected[stream].extend(records)
        else:
            items = replay
        with ThreadPoolExecutor(max_workers=clients) as pool:
            begin = time.perf_counter()
            results = list(pool.map(self.hit, items))
            self.last_ack = time.monotonic()
            elapsed = time.perf_counter() - begin
        errors = sum(not row[2] for row in results)
        for stream in STREAMS:
            rows = [r for r in results if r[0] == stream]
            samples = [r[3] for r in rows]
            emit(wave=label, clients=clients, stream=stream, requests=len(rows),
                 seconds=round(elapsed, 4), statuses=dict(Counter(r[1] for r in rows)), invalid_ack=sum(not r[2] for r in rows),
                 p95_ms=percentile(samples, 95), p99_ms=percentile(samples, 99),
                 ack_per_second=round(sum(r[2] for r in rows) / elapsed, 2))
        emit(wave=label, total_requests=len(items), errors=errors,
             ack_per_second=round((len(items) - errors) / elapsed, 2))
        require(not errors, f"{errors} requests failed or had invalid ACKs")
        return items

    def offsets(self):
        result = {}
        for stream, topic in STREAMS.items():
            group = topic.removesuffix(".v1") + ".fact-sink"
            result[stream] = parse_offsets(output(*self.rpk, "group", "describe", group), topic)
        return result

    def check(self, wave):
        observed = {}
        peak = {}
        final = {}

        def drained():
            self.running()
            final.update(self.offsets())
            for key, (committed, high, lag) in final.items():
                if lag is not None:
                    peak[key] = max(peak.get(key, 0), lag)
                if committed == high and high >= len(self.expected[key]) and lag == 0:
                    observed.setdefault(key, round(time.monotonic() - self.last_ack, 2))
                else:
                    observed.pop(key, None)
            return len(observed) == len(STREAMS)

        wait(drained, 180)
        partitions = output(*self.rpk, "topic", "describe", DLQ, "-p").splitlines()
        require([line.split()[-1] for line in partitions if line.split()[:1] == ["0"]] == ["0"],
                "unexpected dead letters or missing DLQ partition")
        emit(wave=wave, offsets=final, sampled_peak_lag=peak, drain_check_seconds=observed)
        receipts = output(*self.dc, "exec", "-T", "postgres", "psql", "-XqAt", "-U", "atoaxis",
                          "-d", "atoaxis_k0", "-v", "ON_ERROR_STOP=1", "-c",
                          "SELECT usage_event_id FROM ai_usage_ingest_identities "
                          f"WHERE user_id='{self.tenant}' AND published_at IS NOT NULL")
        compare([r["usage_event_id"] for r in self.expected["ai"]], receipts.splitlines(), "published")

        def query(table, columns):
            sql = f"SELECT {columns} FROM wakaclock.{table} WHERE user_id='{self.tenant}' FORMAT TabSeparated"
            return output(*self.dc, "exec", "-T", "clickhouse", "clickhouse-client", "--query", sql).splitlines()
        ids = [r["heartbeat_id"] for r in self.expected["heartbeat"]]
        for table in ("heartbeats", "heartbeats_canonical"):
            compare(ids, query(table, "heartbeat_id"), table)
        intervals = [r["heartbeat_id"] + "\t" + str(int(r["time"]) - 1) + "\t" + str(int(r["time"]))
                     for r in self.expected["heartbeat"]]
        compare(intervals, query("activity_intervals FINAL", "heartbeat_id,`start`,`end`"), "intervals")
        keys = ("usage_event_id", "agent", "model", "input_tokens", "output_tokens",
                "cache_read_tokens", "cache_write_tokens")
        expected = ["\t".join(str(r[k]) for k in keys) for r in self.expected["ai"]]
        compare(expected, query("ai_usage_events", "usage_event_id,ai_agent,ai_model,input_tokens,"
                                "output_tokens,cache_read_tokens,cache_write_tokens"), "usage")
        emit(wave=wave, verified_heartbeat=len(ids), verified_usage=len(expected), dlq=0,
             agent_counts=dict(Counter(r["agent"] for r in self.expected["ai"])),
             input_output_tokens=sum(r["input_tokens"] + r["output_tokens"] for r in self.expected["ai"]))

    def exercise(self):
        self.boot()
        for clients, count in [(1, 24), (4, 48), (12, 96), (24, 144)]:
            label = f"load-{clients}"
            self.wave(label, clients, count)
            self.check(label)
        before = self.offsets()
        workers = [self.children[name] for name in ("heartbeat-enrichment", "ai-usage-ingest")]
        try:
            for child in workers:
                child.send_signal(signal.SIGSTOP)
            pending = self.wave("paused", 8, 32)
            blocked = self.offsets()
            emit(wave="paused", offsets=blocked)
            for key, (ack, high, lag) in blocked.items():
                require(ack == before[key][0] and high - ack == lag == 48, "unexpected paused lag")
        finally:
            for child in workers:
                child.send_signal(signal.SIGCONT)
        self.last_ack = time.monotonic()
        self.check("resumed")
        self.wave("replay", 8, len(pending), pending)
        self.check("replay")
        self.running()


if __name__ == "__main__":
    require(os.getenv("PHASE8_LOAD") == "1", "set PHASE8_LOAD=1 for the disposable local benchmark")
    with ExitStack() as cleanup:
        Lab(cleanup).exercise()
