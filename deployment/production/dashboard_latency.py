"""Opt-in loopback-only Dashboard drill with disposable accounts and a clean Next app."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import select
import shutil
import socket
import subprocess
import time

from load_test import HOST, ROOT, STREAMS, Lab, emit, fixture, output, percentile, request, require, wait

APP = ROOT / "frontend/app"
WORKERS = {"job-worker": "ATOAXIS_JOB_WORKER_HEALTH", "projection-worker": "PROJECTION_WORKER_HEALTH",
           "ai-session-worker": "AI_SESSION_WORKER_HEALTH"}


def port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return str(sock.getsockname()[1])


def matches(data, seconds, tokens):
    return (data["summary"]["previous_period"]["current_seconds"] == seconds
            and data["usage"]["tokens"]["total"] == tokens and data["usage"]["sessions"] == 3
            and sum(row["value"] for row in data["breakdowns"]["languages"]["items"]) == seconds)


def totals(items, owner):
    rows = [row for tenant, kind, batch in items if tenant == owner and kind == "ai" for row in batch]
    return (sum(len(batch) for tenant, kind, batch in items if tenant == owner and kind == "heartbeat"),
            sum(row[k] for row in rows for k in ("input_tokens", "output_tokens", "cache_read_tokens",
                                                  "cache_write_tokens")))


# Pass the ephemeral sessions only through stdin. Block any non-lab browser traffic.
BROWSER = r"""
const {chromium} = require('playwright');
const readline = require('node:readline').createInterface({input: process.stdin});
const lines = readline[Symbol.asyncIterator]();
(async () => {
  const cfg = JSON.parse((await lines.next()).value);
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const errors = {};
    const requests = [];
    async function openPage(auth, i) {
      const cinema = i % 2 === 1;
      const context = await browser.newContext({timezoneId:'UTC', locale:'en-US', serviceWorkers:'block'});
      await context.route('**/*', route => [cfg.web,cfg.api].includes(new URL(route.request().url()).origin)
        ? route.continue() : route.abort());
      await context.addCookies([{name:'theme_preset', value:cinema?'cinema':'default', url:cfg.web}]);
      await context.addInitScript(a => localStorage.setItem('wakaclock-session',JSON.stringify(a)),auth);
      const page = await context.newPage();
      const seen = [], totals = {};
      let navigations = 0;
      page.on('framenavigated', frame => { if(frame === page.mainFrame()) navigations++; });
      const sent = new Map();
      page.on('request', r => {
        if (r.method()==='GET' && new URL(r.url()).origin===cfg.api) sent.set(r,performance.now());
      });
      page.on('requestfailed', r => {
        if(sent.delete(r)) errors.network=(errors.network||0)+1;
      });
      page.on('requestfinished', r => {
        if(sent.has(r)) requests.push(performance.now()-sent.get(r));
        sent.delete(r);
      });
      page.on('response', async response => {
        const url = new URL(response.url());
        if (url.origin !== cfg.api || response.request().method() !== 'GET') return;
        if (!response.ok()) {errors[response.status()]=(errors[response.status()]||0)+1;return;}
        if(url.pathname.endsWith('/summaries')) totals.days=(await response.json()).days.reduce((n,d)=>n+d.grand_total.total_seconds,0);
        if(url.pathname.endsWith('/projects/analytics')) totals.projects=(await response.json()).items.reduce((n,d)=>n+d.total_seconds,0);
        if(url.pathname.endsWith('/all_time_since_today')) totals.all=(await response.json()).data.total_seconds;
        if (url.pathname.endsWith('/dashboard/analytics')) {
          const d = await response.json();
          seen.push([d.summary.previous_period.current_seconds, d.usage.tokens.total, d.usage.sessions]);
        }
      });
      await page.goto(cfg.web+'/dashboard/wakaclock?'+cfg.range,{timeout:90000,waitUntil:'domcontentloaded'});
      await page.getByText('No heartbeats were recorded in this range.',{exact:true}).first().waitFor({timeout:45000});
      if (!seen.length || seen.at(-1)[0] !== 0 || seen.at(-1)[1] > 0) throw Error('initial state');
      const preset = await page.evaluate(()=>document.body.dataset.themePreset);
      if ((preset==='cinema') !== cinema) throw Error('unexpected theme '+preset);
      return {page,seen,totals,nav:()=>navigations,initial:navigations};
    }
    const pages = [];
    if (cfg.rounds) pages.push(...await Promise.all(cfg.users.map(openPage)));
    else for (const [i, auth] of cfg.users.entries()) pages.push(await openPage(auth,i));
    console.log('ready');
    for (let round=0; round<(cfg.rounds||1); round++) {
      const {start, expected} = JSON.parse((await lines.next()).value);
      const views = await Promise.all(pages.map(async ({page,seen,totals,nav,initial},i) => {
      const [seconds,tokens] = expected[i];
      const card = page.getByText('Reported tokens',{exact:true}).first();
      const end = start + 35000;
      while (Date.now()<end) {
        const last = seen.at(-1);
        if (totals.days===seconds && totals.projects===seconds && totals.all===seconds && last[0]===seconds && last[1]===tokens && last[2]===3 && await card.isVisible()
            && await card.locator('..').getByText(tokens.toLocaleString('en-US'),{exact:true}).isVisible()
            && await page.locator('span').filter({hasText:new RegExp('^'+seconds+' *heartbeats$','i')}).first().isVisible()) {
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
          if(nav()!==initial) throw Error('unexpected reload');
          return {theme:i%2?'cinema':'classic',visible_ms:Date.now()-start,totals,reads:seen.length};
        }
        await page.waitForTimeout(100);
      }
      return {theme:i%2?'cinema':'classic',last:seen.at(-1),visible_ms:null,totals,reads:seen.length};
      }));
      if(cfg.rounds) console.log(JSON.stringify({views,errors,requests:requests.splice(0)}));
      else for(const view of views) console.log(JSON.stringify(view));
    }
  } finally {await browser.close();readline.close();}
})().catch(e=>{console.error(e.message.slice(0,350));process.exit(1)});
"""


class Dashboard(Lab):
    def worker(self, name, prefix):
        health = port()
        log = self.stack.enter_context((self.root / name).open("wb"))
        env = dict(self.env, **{prefix + "_PORT": health, prefix + "_HOST": HOST})
        child = subprocess.Popen([self.binaries / name], cwd=self.root, env=env, stdout=log, stderr=log)
        self.children[name] = child
        self.stack.callback(self.shutdown, child)
        wait(lambda: not self.running() and request(health, "/ready")[0] == 200)

    def frontend(self, web_port, api, production=False):
        dest = self.root / "web"
        for file in output("git", "-C", str(APP), "ls-files", "-co", "--exclude-standard", "-z").split("\0"):
            if not file or any(p.startswith(".env") for p in Path(file).parts):
                continue
            source = APP / file
            if not source.is_file() or source.is_symlink():
                continue
            (dest / file).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, dest / file)
        (dest / "node_modules").symlink_to(APP / "node_modules", target_is_directory=True)
        env = dict(PATH=os.environ["PATH"], HOME=str(self.root), NEXT_TELEMETRY_DISABLED="1",
                   NEXT_PUBLIC_WAKACLOCK_API_URL=api, ATOAXIS_VALIDATION_BUILD="1")
        log = self.stack.enter_context((self.root / "next.log").open("wb"))
        next_cli = ["node", "node_modules/next/dist/bin/next"]
        if production:
            env["NEXT_PUBLIC_APP_URL"] = f"http://{HOST}:{web_port}"
            result = subprocess.run([*next_cli, "build", "--webpack"], cwd=dest, env=env,
                                    stdout=log, stderr=log, timeout=600)
            if result.returncode:
                raise RuntimeError("isolated Next build failed: " + (self.root / "next.log").read_text()[-1200:])
        mode = ["start"] if production else ["dev", "--webpack"]
        child = subprocess.Popen([*next_cli, *mode,
                                  "-H", HOST, "-p", web_port], cwd=dest, env=env, stdout=log, stderr=log)
        self.stack.callback(self.shutdown, child)
        def ready():
            require(child.poll() is None, "Next exited")
            with socket.socket() as sock:
                return sock.connect_ex((HOST, int(web_port))) == 0
        wait(ready)

    def analytics(self, tenant):
        status, data = request(self.ports["SERVER_PORT"], "/api/v1/dashboard/analytics?" + self.query,
                               token=self.tokens[tenant])
        require(status == 200, f"analytics status {status}")
        return matches(data, *totals(self.sent, tenant))

    def jobs(self):
        rows = output(*self.dc, "exec", "-T", "postgres", "psql", "-XqAt", "-U", "atoaxis",
                      "-d", "atoaxis_k0", "-c", "SELECT kind,status,count(*) FROM async_jobs GROUP BY 1,2")
        return rows.splitlines()

    def run(self):
        web_port = port()
        web = f"http://{HOST}:{web_port}"
        api = f"http://{HOST}:" + self.ports["SERVER_PORT"]
        self.env.update(CORS_ORIGINS=web, ATOAXIS_PROJECTION_REBUILD_MODE="job")
        self.boot()
        for name, prefix in WORKERS.items():
            self.worker(name, prefix)
        self.frontend(web_port, api)
        today = datetime.now(timezone.utc).date()
        self.origin = int(time.time()) - 60
        require(datetime.fromtimestamp(self.origin, timezone.utc).date() == today, "retry after UTC midnight")
        self.query = f"start={today - timedelta(days=29)}&end={today}&timezone=UTC"
        users = self.accounts[:2]
        for i, tenant in enumerate(self.accounts):
            for j in range(i + 1):
                for stream in STREAMS:
                    batch = fixture(stream, j * 3, self.origin)
                    self.sent.append((tenant, stream, batch))
                    self.expected[stream].extend(batch)
        cfg = dict(api=api, web=web, range=self.query, expected=[totals(self.sent, t) for t in users],
                   users=[dict(userId=str(t), token=self.tokens[t], username="fixture") for t in users])
        browser = subprocess.Popen(["node", "-e", BROWSER], cwd=APP, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   text=True, env=dict(PATH=os.environ["PATH"], HOME=str(self.root)))
        self.stack.callback(self.shutdown, browser)
        browser.stdin.write(json.dumps(cfg) + "\n")
        browser.stdin.flush()
        require(select.select([browser.stdout], [], [], 300)[0], "browser startup timeout")
        require(browser.stdout.readline().strip() == "ready", "browser startup")
        start = time.monotonic()
        browser.stdin.write(json.dumps(dict(start=int(time.time() * 1000), expected=cfg["expected"])) + "\n")
        browser.stdin.flush()
        self.wave("dashboard", 4, len(self.sent), self.sent)
        emit(ack_ms=round((self.last_ack-start)*1000))

        def observe(name, check):
            wait(check, 60)
            emit(stage=name, observed_ms=round((time.monotonic()-start)*1000))

        def jobs_done():
            rows = self.jobs()
            return (any(row.startswith("ai.session.reconcile|succeeded|") and int(row.split("|")[2]) >= 12
                        for row in rows) and all("|succeeded|" in row for row in rows))

        def facts():
            sql = ("SELECT (SELECT count() FROM wakaclock.activity_intervals FINAL),"
                   "(SELECT count() FROM wakaclock.ai_usage_events)")
            return output(*self.dc, "exec", "-T", "clickhouse", "clickhouse-client", "--query", sql) == "30\t30"

        with ThreadPoolExecutor(max_workers=4) as pool:
            checks = [pool.submit(observe, name, check) for name, check in [
                ("facts", facts), ("jobs", jobs_done),
                ("analytics", lambda: all(self.analytics(t) for t in self.accounts)),
                ("kafka", lambda: all(c == h == 30 and lag == 0 for c, h, lag in self.offsets().values()))]]
            try:
                for check in checks:
                    check.result()
            finally:
                emit(jobs=self.jobs())
        self.check("dashboard")
        stdout, _ = browser.communicate(timeout=50)
        require(browser.returncode == 0, "browser failed")
        views = [json.loads(line) for line in stdout.splitlines()]
        emit(views=views)
        samples = []
        for i in range(16):
            begin = time.perf_counter()
            require(self.analytics(self.accounts[i % 4]), "incorrect dashboard")
            samples.append((time.perf_counter()-begin)*1000)
        emit(samples=len(samples), p50_ms=percentile(samples, 50), p95_ms=percentile(samples, 95))
        self.wave("replay", 4, len(self.sent), self.sent)
        # Duplicate heartbeat messages can enter Kafka again, while usage IDs
        # are filtered by the API. Wait for the new offsets before readback.
        def replay_drained():
            current = self.offsets()
            return current["heartbeat"] == (60, 60, 0) and current["ai"] == (30, 30, 0)

        wait(replay_drained, 60)
        self.check("replay")
        require(jobs_done() and all(self.analytics(t) for t in self.accounts), "replay mismatch")
        require(len(views) == 2 and all(v["visible_ms"] for v in views), "stale dashboard after 35s")


if __name__ == "__main__":
    require(os.getenv("PHASE10_DASHBOARD") == "1", "set PHASE10_DASHBOARD=1")
    with ExitStack() as stack:
        Dashboard(stack, sustained=True).run()
