"""Loopback-only release Dashboard capacity drill. No credentials or targets from the CLI."""
import asyncio
from collections import Counter
from contextlib import ExitStack, nullcontext
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
from uuid import uuid4

import aiohttp

from dashboard_latency import Dashboard, WORKERS, matches
from dashboard_load import distribution
from load_test import DLQ, HOST, ROOT, STREAMS, compare, emit, fixture, output, request, require, wait

LEVELS = (100, 250, 500, 750, 1000)
PERIOD = 15
TIMEOUT = 15
PANELS = ("dashboard/analytics", "status_bar/today", "summaries", "all_time_since_today", "projects/analytics")


def verify(panel, data, tokens):
    if panel == "dashboard/analytics":
        return matches(data, 3, tokens)
    if panel == "status_bar/today":
        return data["heartbeat_count"] == 3 and data["total_seconds"] == 3
    if panel == "summaries":
        return sum(d["grand_total"]["total_seconds"] for d in data["days"]) == 3
    if panel == "all_time_since_today":
        return data["data"]["total_seconds"] == 3
    if panel == "projects/analytics":
        return sum(d["total_seconds"] for d in data["items"]) == 3
    raise ValueError("unexpected panel")


def summary(samples, elapsed):
    codes = Counter(code for code, _ in samples)
    successes = [ms for code, ms in samples if code == "200"]
    return dict(status=dict(codes), errors=len(samples)-len(successes), throttled=codes["429"],
                goodput=round(len(successes)/elapsed, 2),
                successful_ms=distribution(successes) if successes else None)


def sql_rows(owner, secret):
    digest = hashlib.sha256(secret.encode()).hexdigest()
    return (f"INSERT INTO users(id,username) VALUES ('{owner}','p12-{owner.hex[:16]}');"
            "INSERT INTO user_ingest_access(user_id,status,trial_ends_at,updated_at) "
            f"VALUES ('{owner}','trialing',now()+interval '14 days',now());"
            "INSERT INTO api_keys(id,user_id,name,key_hash,key_prefix) VALUES "
            f"('{uuid4()}','{owner}','fixture','{digest}','phase12');")


class Capacity(Dashboard):
    def pg(self, sql):
        result = subprocess.run([*self.dc, "exec", "-T", "postgres", "psql", "-XqAt", "-U", "atoaxis",
                                 "-d", "atoaxis_k0", "-v", "ON_ERROR_STOP=1"], input=sql, text=True,
                                capture_output=True, timeout=90)
        require(result.returncode == 0, "fixture database command failed")
        return result.stdout.splitlines()

    def ch(self, sql):
        return output(*self.dc, "exec", "-T", "clickhouse", "clickhouse-client", "--query",
                      sql + " FORMAT TabSeparated").splitlines()

    def prepare_accounts(self):
        require(self.pg("SELECT count(*) FROM users;") == ["0"], "nonempty test database")
        self.sums = {}
        self.origin = int(time.time()) - 30
        statements = ["BEGIN;"]
        for index in range(max(LEVELS)):
            owner = uuid4()
            self.accounts.append(owner)
            self.tokens[owner] = secrets.token_urlsafe(32)
            statements.append(sql_rows(owner, self.tokens[owner]))
            for kind in STREAMS:
                rows = fixture(kind, 0, self.origin)
                if kind == "ai":
                    rows[0]["input_tokens"] += index
                    self.sums[owner] = sum(r["input_tokens"]+r["output_tokens"]+r["cache_read_tokens"] for r in rows)
                self.sent.append((owner, kind, rows))
        self.pg("\n".join([*statements, "COMMIT;"]))

        # Mirror registration's ClickHouse identity. Never write a login password or raw key.
        identities = "".join(f"{t}\tp12-{t.hex[:16]}\t1\n" for t in self.accounts)
        subprocess.run([*self.dc, "exec", "-T", "clickhouse", "clickhouse-client", "--query",
                        "INSERT INTO wakaclock.users (user_id,username,is_active) FORMAT TabSeparated"],
                       input=identities, text=True, timeout=60, check=True)

    def audit(self, replay=False):
        count = len(self.accounts)*3
        end = count * (2 if replay else 1)

        def complete():
            self.running()
            offsets = self.offsets()
            if offsets["ai"] != (count, count, 0) or offsets["heartbeat"] != (end, end, 0):
                return False
            return self.pg("SELECT count(*) FROM async_jobs WHERE status != 'succeeded';") == ["0"]

        wait(complete, 900)
        partitions = output(*self.rpk, "topic", "describe", DLQ, "-p").splitlines()
        require([s.split()[-1] for s in partitions if s.split() and s.split()[0].isdigit()] ==
                ["0"] * self.partitions, "dead letters")
        beats, intervals, usage, ids, sessions = [], [], [], [], []
        for owner, kind, rows in self.sent:
            for row in rows:
                if kind == "heartbeat":
                    key = f"{owner}\t{row['heartbeat_id']}"
                    beats.append(key)
                    t = int(row["time"])
                    intervals.append(f"{key}\t{t-1}\t{t}")
                else:
                    ids.append(f"{owner}|{row['usage_event_id']}")
                    sessions.append(f"{owner}|{row['ai_session_id']}")
                    fields = ("usage_event_id", "agent", "model", "input_tokens", "output_tokens",
                              "cache_read_tokens", "cache_write_tokens")
                    usage.append(str(owner)+"\t"+"\t".join(str(row[k]) for k in fields))
        for table in ("heartbeats", "heartbeats_canonical"):
            compare(beats, self.ch(f"SELECT user_id,heartbeat_id FROM wakaclock.{table}"), table)
        compare(intervals, self.ch("SELECT user_id,heartbeat_id,`start`,`end` FROM wakaclock.activity_intervals FINAL"),
                "intervals")
        compare(usage, self.ch("SELECT user_id,usage_event_id,ai_agent,ai_model,input_tokens,output_tokens,"
                               "cache_read_tokens,cache_write_tokens FROM wakaclock.ai_usage_events"), "usage")
        compare(ids, self.pg("SELECT user_id,usage_event_id FROM ai_usage_ingest_identities "
                             "WHERE published_at IS NOT NULL;"), "receipts")
        jobs = self.pg("SELECT j.user_id,j.params->>'ai_session_id',j.id,count(o.id) FROM async_jobs j "
                       "LEFT JOIN outbox_events o ON o.aggregate_id=j.id AND o.event_type=j.kind "
                       "WHERE j.kind='ai.session.reconcile' AND j.status='succeeded' GROUP BY j.id;")
        compare(sessions, ["|".join(s.split("|")[:2]) for s in jobs], "session jobs")
        require(all(s.endswith("|1") for s in jobs), "outbox mismatch")
        if replay:
            compare(self.original_jobs, jobs, "replay jobs")
        self.original_jobs = jobs
        emit(audit="replay" if replay else "seed", heartbeat=len(beats), usage=len(usage), jobs=len(jobs),
             tokens_including_cache=sum(self.sums.values()), offsets=self.offsets(), dlq=0)

    def admissions(self, offset):
        with (self.root / "wakaclock-server").open("rb") as stream:
            stream.seek(offset)
            rows = [json.loads(line)["fields"] for line in stream if b'"dashboard_admitted"' in line]
        require(rows, "no backend admission evidence")
        peak = max(row["active"] for row in rows)
        require(0 < peak <= 24, "backend read cap exceeded")
        return dict(admitted=len(rows), backend_peak=peak, backend_wait_ms=distribution([r["wait_us"]/1000 for r in rows]))

    async def stage(self, n, burst, bounded=False, server_only=False, overlap=False):
        active = peak = 0
        require(not overlap or (burst and server_only), "overlap needs unbounded Analytics")
        panels = PANELS[:1] if burst else PANELS
        samples = {key: [] for key in panels}
        require(not (bounded and server_only), "incompatible limits")
        limit = 0 if server_only else (64 if bounded else 2*n)
        slots = nullcontext() if server_only else asyncio.Semaphore(limit)
        if server_only:
            offset = (self.root / "wakaclock-server").stat().st_size
        queue_ms = []
        connector = aiohttp.TCPConnector(limit=limit)
        timeout = aiohttp.ClientTimeout(total=TIMEOUT, ceil_threshold=60)
        async with aiohttp.ClientSession(connector=connector, timeout=timeout, cookie_jar=aiohttp.DummyCookieJar()) as http:
            async def fetch(owner, panel):
                nonlocal active, peak
                headers = {"Authorization": "Bearer " + self.tokens[owner]}
                query = "timezone=UTC" if panel in ("status_bar/today", "all_time_since_today") else self.query
                url = f"http://{HOST}:{self.ports['SERVER_PORT']}/api/v1/{panel}?{query}"
                start = time.monotonic()
                acquired = False
                try:
                    # The deadline covers waiting for a slot AND receiving the response.
                    async with asyncio.timeout_at(asyncio.get_running_loop().time() + TIMEOUT):
                        async with slots:
                            acquired = True
                            queue_ms.append((time.monotonic()-start)*1000)
                            active += 1
                            peak = max(peak, active)
                            try:
                                async with http.get(url, headers=headers, allow_redirects=False) as response:
                                    code = str(response.status)
                                    if response.status == 200:
                                        data = await response.json()
                                        require(verify(panel, data, self.sums[owner]), f"incorrect {panel} readback")
                                    else:
                                        await response.read()
                            finally:
                                active -= 1
                except asyncio.TimeoutError:
                    code = "timeout" if acquired else "queue_timeout"
                    if not acquired:
                        queue_ms.append((time.monotonic()-start)*1000)
                except aiohttp.ClientConnectionError:
                    code = "connection"
                samples[panel].append((code, (time.monotonic()-start)*1000))
                return code == "200"

            async def user(i):
                if not burst:
                    await asyncio.sleep(max(0, begin + PERIOD*i/n - time.monotonic()))
                start = time.monotonic()
                ok = True
                if overlap:
                    results = await asyncio.gather(fetch(self.accounts[i], panels[0]),
                                                   fetch(self.accounts[i], panels[0]))
                    return all(results), (time.monotonic()-start)*1000
                for k in range(0, len(panels), 2):
                    batch = await asyncio.gather(*(fetch(self.accounts[i], p) for p in panels[k:k+2]))
                    ok = ok and all(batch)
                return ok, (time.monotonic()-start)*1000

            begin = time.monotonic()
            users = await asyncio.gather(*(user(i) for i in range(n)))
            elapsed = time.monotonic()-begin
        completed = [ms for ok, ms in users if ok]
        stats = summary([r for batch in samples.values() for r in batch], elapsed)
        evidence = self.admissions(offset) if server_only else {}
        if overlap:
            require(n <= evidence["admitted"] <= 2*n, "missing admission evidence")
        emit(mode="overlap" if overlap else "burst" if burst else "spread", users=n, peak_inflight=peak, elapsed_s=round(elapsed, 3),
             http_limit=limit, queue_ms=distribution(queue_ms),
             complete=len(completed), within_period=sum(ms <= PERIOD*1000 for ms in completed),
             page_ms=distribution(completed) if completed else None,
             panels={p: summary(rows, elapsed) for p, rows in samples.items()}, **stats, **evidence)
        return stats["errors"]

    def recovered(self):
        self.running()
        if request(self.ports["SERVER_PORT"], "/ready")[0] != 200:
            return False
        return self.analytics(self.accounts[0])

    def analytics(self, tenant):
        code, data = request(self.ports["SERVER_PORT"], "/api/v1/dashboard/analytics?"+self.query,
                             token=self.tokens[tenant])
        return code == 200 and matches(data, 3, self.sums[tenant])

    def run(self):
        self.binaries = Path(os.environ.get("CARGO_TARGET_DIR", ROOT/"backend/api/target")).resolve() / "release"
        self.env.update(ATOAXIS_PROJECTION_REBUILD_MODE="job")
        server_only = os.getenv("PHASE13_BACKEND") == "1"
        if server_only:
            require(os.getenv("PHASE12_LIMIT64") != "1" and os.getenv("PHASE12_AUDIT_ONLY") != "1",
                    "disable Phase 12 flags for backend capacity")
            self.env["RUST_LOG"] = "warn,dashboard_admission=debug"
        self.boot()
        for name, prefix in WORKERS.items():
            self.worker(name, prefix)
        today = datetime.now(timezone.utc).date()
        require(datetime.fromtimestamp(self.origin, timezone.utc).date() == today, "retry after midnight UTC")
        self.query = f"start={today-timedelta(days=29)}&end={today}&timezone=UTC"
        phase14 = os.getenv("PHASE14_COMPARE") == "1"
        if phase14:
            require(server_only, "enable PHASE13_BACKEND for Phase 14")
            code, data = request(self.ports["SERVER_PORT"], "/api/v1/dashboard/analytics?"+self.query,
                                 token=self.tokens[self.accounts[0]])
            require(code == 200 and data["summary"]["previous_period"]["current_seconds"] == 0
                    and data["usage"]["tokens"].get("total") is None, "expected empty account")
            emit(empty_before_seed=True)
        self.wave("seed", 8, len(self.sent), self.sent)
        self.audit()
        # Verify replay before stressing the read path, even if the lab later fails.
        self.wave("replay", 8, len(self.sent), self.sent)
        self.audit(True)
        if os.environ.get("PHASE12_AUDIT_ONLY") == "1":
            emit(verified=True, audit_only=True)
            return
        bounded = os.environ.get("PHASE12_LIMIT64") == "1"
        levels = LEVELS[3:] if bounded else LEVELS[:3]
        if server_only:
            # Fail closed with an old binary or a missing tracing filter.
            wait(self.recovered, 60)
            self.admissions(0)
            emit(preflight=100)
            require(not asyncio.run(self.stage(100, True, server_only=True)), "warmup failed")
            levels = (1000,)
        for n in levels:
            for burst in (False, True):
                wait(self.recovered, 60)
                emit(start=n, burst=burst)
                errors = asyncio.run(self.stage(n, burst, bounded, server_only))
                if errors:
                    time.sleep(5)
                wait(self.recovered, 60)
            if phase14:
                for repeat in range(2):
                    emit(overlap_round=repeat+1)
                    require(not asyncio.run(self.stage(100, True, server_only=True, overlap=True)),
                            "overlap read failed")
                    wait(self.recovered, 60)
            self.audit(True)
            emit(audited_after_users=n)
        emit(verified=True)


if __name__ == "__main__":
    require(os.getenv("PHASE12_CAPACITY") == "1", "set PHASE12_CAPACITY=1")
    with ExitStack() as stack:
        Capacity(stack, sustained=True).run()
