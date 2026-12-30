"""Sample fixed internal endpoints and send transition-only JSON alerts."""
from concurrent.futures import ThreadPoolExecutor
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import ssl
import sys
import tempfile
import time
from urllib.parse import urlsplit
from uuid import uuid4

ROOT = Path("/state/data")
SECRET = Path("/run/secrets/monitor-webhook")
CATALOG = Path("/catalog/data/status.json")
SERVICES = {"api": 8080, "heartbeat-enrichment": 8082, "job-worker": 8081,
            "ai-session-worker": 8085, "projection-worker": 8086,
            "export-worker": 8082, "account-deletion": 8087}
COUNTERS = ("kafka_publish_failures", "kafka_dlq", "kafka_verification_mismatch",
            "job_outbox_publish_failures", "job_dead_lettered", "job_lease_sweep_dead_lettered")
PERIOD = 30


def emit(**fields):
    print(json.dumps(fields, sort_keys=True), flush=True)


def save(root, state):
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as handle:
        try:
            handle.write(json.dumps(state, sort_keys=True).encode())
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(handle.name, root / "state.json")
            directory = os.open(root, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            Path(handle.name).unlink(missing_ok=True)


def destination(url):
    # No redirects or proxies. Never include the URL, response or exception in logs.
    target = urlsplit(url)
    if (target.scheme != "https" or not target.hostname or target.username is not None
            or target.fragment or target.port == 0 or any(c.isspace() for c in url)):
        raise ValueError("invalid webhook")
    return target


def send(url, event, context=None):
    target = destination(url)
    client = http.client.HTTPSConnection(target.hostname, target.port, timeout=5,
                                         context=context or ssl.create_default_context())
    try:
        path = (target.path or "/") + ("?" + target.query if target.query else "")
        client.request("POST", path, body=json.dumps(event).encode(),
                       headers={"Content-Type": "application/json", "Idempotency-Key": event["event_id"]})
        response = client.getresponse()
        if 200 <= response.status < 300:
            return 0
        retry = response.getheader("Retry-After", "")
        return max(PERIOD, int(retry)) if retry.isdecimal() else PERIOD
    finally:
        client.close()


def get(host, port, path):
    client = http.client.HTTPConnection(host, port, timeout=3)
    try:
        client.request("GET", path)
        response = client.getresponse()
        data = response.read(512001)
        if response.status != 200 or len(data) > 512000:
            return None
        return data.decode()
    except (OSError, http.client.HTTPException, UnicodeError):
        return None
    finally:
        client.close()


def scrape(pair):
    service, port = pair
    checks = {f"{service}.ready": get(service, port, "/ready") is None}
    if service == "api":
        checks["api.live"] = get(service, port, "/live") is None
        port = 9090
    text = get(service, port, "/metrics")
    metrics = {}
    for line in (text or "").splitlines():
        key, _, value = line.rpartition(" ")
        if key.startswith("atoaxis_") and value.removeprefix("-").isdigit() and len(value) < 24:
            metrics[key] = int(value)
    checks[f"{service}.metrics"] = not metrics
    return service, checks, metrics


def dependencies(metrics):
    checks = {"api.probes": not 0 <= metrics.get("atoaxis_probe_age_seconds", -1) < 45}
    if checks["api.probes"]:
        return checks
    for name in ("postgres", "clickhouse", "redis", "s3", "rabbitmq", "kafka_heartbeat", "kafka_ai_usage"):
        if name == "redis" and metrics.get("atoaxis_redis_enabled") == 0:
            continue
        checks[f"dependency.{name}"] = metrics.get(f'atoaxis_dependency_up{{dependency="{name}"}}') != 1
    for stream in ("heartbeat", "ai_usage"):
        key = f'atoaxis_kafka_committed_lag{{stream="{stream}"}}'
        checks[f"lag_unknown.{stream}"] = key not in metrics
        if key in metrics:
            checks[f"lag.{stream}"] = metrics[key] >= 1000
    depths = [value for key, value in metrics.items()
              if key.startswith('atoaxis_rabbitmq_messages_ready{queue="wakaclock.jobs.')]
    dlq = 'atoaxis_rabbitmq_messages_ready{queue="wakaclock.jobs.dlq"}'
    checks["rabbitmq.missing_depth"] = dlq not in metrics
    if dlq in metrics:
        checks["rabbitmq.dlq"] = metrics[dlq] > 0
        checks["rabbitmq.backlog"] = sum(depths) - metrics[dlq] >= 100
    return checks


def pricing(now, path=CATALOG):
    try:
        status = json.loads(path.read_bytes())
        history = path.with_name("history.json").read_bytes()
        if hashlib.sha256(history).hexdigest() != status["history_sha256"]:
            return {"pricing.snapshot": True}
        catalog = json.loads(history)
        if catalog["schema"] != 1:
            return {"pricing.snapshot": True}
        checks = {"pricing.snapshot": False}
        for provider in ("openai", "anthropic", "google"):
            feed = status.get(provider)
            checks["pricing." + provider] = (provider in status["errors"] or not feed
                or feed["checked_at"] != catalog["providers"][provider]["checked_at"]
                or feed["active"] <= 0 or not 0 <= now - feed["checked_at"] <= 172800)
            if feed:
                checks["pricing.pending." + provider] = bool(feed["pending"])
        return checks
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return {"pricing.snapshot": True}


def collect(state, now, ai_port):
    checks = pricing(now)
    previous = state.setdefault("counters", {})
    services = dict(SERVICES, **{"ai-usage-ingest": ai_port})
    with ThreadPoolExecutor(max_workers=len(services)) as pool:
        for service, signals, metrics in pool.map(scrape, services.items()):
            checks.update(signals)
            if service == "api":
                checks.update(dependencies(metrics))
            for name in COUNTERS:
                value = metrics.get(f"atoaxis_{name}_total")
                if value is None:
                    continue
                key = f"{service}.{name}"
                old = previous.get(key, value)
                checks[key] = value > old or (value < old and value > 0)
                previous[key] = value
    return checks


def evaluate(state, checks, now):
    alarms = state.setdefault("alarms", {})
    outbox = state.setdefault("outbox", [])
    for key, item in alarms.items():
        if key not in checks:
            item["count"] = 0  # missing samples never imply recovery
    for key, bad in sorted(checks.items()):
        item = alarms.setdefault(key, {"open": False, "count": 0})
        if bad == item["open"]:
            item["count"] = 0
            continue
        item["count"] += 1
        # A counter increase is already an observed event, not a noisy gauge.
        threshold = (1 if key.split(".")[-1] in COUNTERS else 3) if bad else 2
        if item["count"] < threshold:
            continue
        item.update(open=bad, count=0)
        if bad:
            item["incident"] = str(uuid4())
        event = dict(event_id=str(uuid4()), incident_id=item["incident"], signal=key,
                     status="firing" if bad else "resolved", observed_at=now, system="atoaxis")
        outbox.append(event)
        emit(**event)
    state["checked_at"] = now


def flush(root, state, deliver, now):
    # Persist before sending. A crash between response and save retries the
    # same event_id; the receiver can deduplicate using Idempotency-Key.
    save(root, state)
    if state.get("retry_at", 0) > now:
        return
    for event in state["outbox"][:4]:
        try:
            delay = deliver(event)
        except (ValueError, OSError, http.client.HTTPException):
            delay = PERIOD
        if delay:
            state["retry_at"] = now + delay
            emit(status="delivery_failed", event_id=event["event_id"], retry_at=state["retry_at"])
            save(root, state)
            break
        state.pop("retry_at", None)
        state["outbox"].pop(0)
        save(root, state)


def main():
    os.umask(0o077)
    path = ROOT / "state.json"
    try:
        destination(SECRET.read_text().strip())
    except (ValueError, OSError):
        emit(status="invalid_webhook")
        return 1
    if sys.argv[1:] == ["--health"]:
        state = json.loads(path.read_bytes())
        return int(not 0 <= time.time()-state["checked_at"] <= 120 or bool(state.get("retry_at", 0)
                   and state["outbox"]))
    with (ROOT / "monitor.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(path.read_bytes()) if path.exists() else {}
        while True:
            now = int(time.time())
            evaluate(state, collect(state, now, int(os.environ["AI_PORT"])), now)
            flush(ROOT, state, lambda event: send(SECRET.read_text().strip(), event), now)
            time.sleep(PERIOD)


if __name__ == "__main__":
    sys.exit(main())
