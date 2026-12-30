"""Bounded concurrent release drill. Never accepts an external API or credentials."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import select
import subprocess
import threading
import time

from dashboard_latency import APP, BROWSER, WORKERS, Dashboard, matches, port, totals
from load_test import HOST, ROOT, STREAMS, emit, fixture, percentile, request, require, wait

ROUNDS = 6
ACCOUNTS = 4


def distribution(values):
    require(values and all(x is not None and x >= 0 for x in values), "invalid latency sample")
    return {"count": len(values), **{f"p{q}_ms": percentile(values, q) for q in (50, 95, 99)}}


def wave_items(accounts, index, origin):
    """Disjoint seconds per round, three stable sessions per account, different tenant totals."""
    items = []
    for i, owner in enumerate(accounts):
        for j in range(i + 1):
            for stream in STREAMS:
                rows = fixture(stream, 3 * (index * (i + 1) + j), origin)
                if stream == "ai":
                    for row in rows:
                        row["ai_session_id"] = "load-" + row["agent"]
                        row["input_tokens"] += i * 100
                items.append((owner, stream, rows))
    return items


def exchange(browser, data, timeout):
    browser.stdin.write(json.dumps(data) + "\n")
    browser.stdin.flush()
    require(select.select([browser.stdout], [], [], timeout)[0], "browser deadline")
    line = browser.stdout.readline().strip()
    require(line, "browser exited before reporting")
    return line


def validate_views(result, expected):
    views = result["views"]
    require(len(views) == ACCOUNTS, "missing concurrent page")
    require(not result["errors"], "dashboard GET failures")
    for i, (view, (seconds, _)) in enumerate(zip(views, expected, strict=True)):
        require(view["theme"] == ("cinema" if i % 2 else "classic"), "unexpected theme")
        require(view["visible_ms"] is not None and view["totals"] ==
                dict(all=seconds, days=seconds, projects=seconds), "stale or cross-account dashboard")


class ConcurrentDashboard(Dashboard):
    def burst(self):
        barrier = threading.Barrier(ACCOUNTS, timeout=10)

        def read(owner):
            barrier.wait()
            start = time.monotonic()
            code, data = request(self.ports["SERVER_PORT"], "/api/v1/dashboard/analytics?" + self.query,
                                 token=self.tokens[owner])
            elapsed = (time.monotonic() - start) * 1000
            return elapsed, code, code == 200 and matches(data, *totals(self.sent, owner))

        with ThreadPoolExecutor(max_workers=ACCOUNTS) as pool:
            results = list(pool.map(read, self.accounts))
        codes = [code for _, code, _ in results]
        emit(analytics_status=codes, throttled=codes.count(429))
        require(all(ok for _, _, ok in results), "burst response mismatch")
        return [ms for ms, _, _ in results]

    def verify(self, replay):
        count = len(self.expected["heartbeat"])

        def done():
            offsets = self.offsets()
            high = count * (2 if replay else 1)
            return (offsets["heartbeat"] == (high, high, 0)
                    and offsets["ai"] == (count, count, 0))

        wait(done, 90)
        self.check("replay" if replay else "concurrent")

        def settled():
            rows = self.jobs()
            return bool(rows) and all("|succeeded|" in row for row in rows)

        wait(settled, 60)
        jobs = self.jobs()
        emit(jobs=jobs, replay=replay)
        return jobs

    def run(self):
        self.binaries = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "backend/api/target")).resolve() / "release"
        for name in [*WORKERS, "wakaclock-server", "heartbeat-enrichment", "ai-usage-ingest"]:
            require((self.binaries / name).is_file(), f"missing release binary {name}")
        web_port = port()
        web = f"http://{HOST}:{web_port}"
        api = f"http://{HOST}:" + self.ports["SERVER_PORT"]
        self.env.update(CORS_ORIGINS=web, ATOAXIS_PROJECTION_REBUILD_MODE="job")
        emit(stage="next_build")
        self.frontend(web_port, api, production=True)
        emit(stage="lab_boot")
        self.boot()
        for name, prefix in WORKERS.items():
            self.worker(name, prefix)
        emit(stage="browser_start")
        today = datetime.now(timezone.utc).date()
        self.origin = int(time.time()) - 120
        require(datetime.fromtimestamp(self.origin, timezone.utc).date() == today, "retry after UTC midnight")
        self.query = f"start={today - timedelta(days=29)}&end={today}&timezone=UTC"
        browser = subprocess.Popen(["node", "-e", BROWSER], cwd=APP, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   text=True, env=dict(PATH=os.environ["PATH"], HOME=str(self.root)))
        self.stack.callback(self.shutdown, browser)
        users = [dict(userId=str(t), token=self.tokens[t], username="fixture") for t in self.accounts]
        config = dict(users=users, web=web, api=api, range=self.query, rounds=ROUNDS)
        require(exchange(browser, config, 180) == "ready", "browser startup")
        visible, reads, bursts = [], [], []
        begin = time.monotonic()
        for index in range(ROUNDS):
            items = wave_items(self.accounts, index, self.origin)
            self.sent.extend(items)
            for _, stream, rows in items:
                self.expected[stream].extend(rows)
            expected = [totals(self.sent, t) for t in self.accounts]
            start = int(time.time() * 1000)
            self.wave(f"concurrent-{index}", 8, len(items), items)
            result = json.loads(exchange(browser, dict(start=start, expected=expected), 45))
            emit(index=index, views=result["views"], errors=result["errors"],
                 throttled=result["errors"].get("429", 0), requests=len(result["requests"]))
            validate_views(result, expected)
            visible.extend(view["visible_ms"] for view in result["views"])
            reads.extend(result["requests"])
            bursts.extend(self.burst())
        require(browser.wait(timeout=15) == 0, "browser failed")
        emit(elapsed_s=round(time.monotonic() - begin, 2), visible=distribution(visible),
             browser_get=distribution(reads), simultaneous_analytics=distribution(bursts))
        jobs = self.verify(False)
        self.wave("replay", 8, len(self.sent), self.sent)
        require(self.verify(True) == jobs, "session job totals changed on replay")
        self.burst()
        self.running()
        emit(verified=True)


if __name__ == "__main__":
    require(os.getenv("PHASE11_LOAD") == "1", "set PHASE11_LOAD=1")
    with ExitStack() as stack:
        ConcurrentDashboard(stack, sustained=True).run()
