#!/usr/bin/env python3
"""Daily, local USD token catalog. No credentials, user data or ingest requests.

Run with Python 3.9+; set ATOAXIS_AI_PRICING_HISTORY on the server to the
resulting history.json. Nonzero exit means at least one source needs attention.
The files in evidence/ are immutable, content-addressed public documents.
Run at load and every 86400 seconds with /usr/bin/python3 -I -B and the
absolute path of this file. A missing or invalid configured snapshot leaves
new events unpriced. Check status.json for pending models and source errors.
A successful refresh updates checked_at only for that provider. New event
times more than 48 hours beyond its last verification remain unpriced.
"""
import argparse
import copy
import datetime as dt
from decimal import Decimal
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

ROOT = Path.home() / ".atoaxis-parity/ai-pricing"
SOURCES = {
    "openai": ("https://developers.openai.com/api/docs/pricing.md",
               "https://developers.openai.com/api/docs/changelog.md"),
    "anthropic": ("https://platform.claude.com/docs/en/about-claude/pricing.md",
                  "https://platform.claude.com/docs/en/release-notes/overview.md"),
    "google": ("https://aistudio.google.com/docs/pricing",
               "https://aistudio.google.com/docs/changelog"),
}

# Reviewed historical anchors from the original catalog. A release date alone
# never authorizes applying a different current price back to launch.
# Values are thousandths of USD per million tokens (input, read, output).
ANCHORS = {
    "gpt-5.6-luna": ("2026-07-30", 200, 20, 1200),
    "gpt-5.6-terra": ("2026-07-30", 2000, 200, 12000),
    "gpt-6-astra": ("2026-09-03", 10000, 1000, 50000),
    "gpt-6-sol": ("2026-09-22", 2000, 200, 10000),
    "gpt-6-luna": ("2026-09-22", 100, 10, 500),
    "gpt-6.1-sol": ("2026-09-29", 2000, 100, 10000),
    "gpt-6.1-terra": ("2026-10-26", 1000, 50, 5000),
    "gpt-6.2-astra": ("2026-11-17", 8000, 400, 40000),
    "gpt-6.2-sol": ("2026-11-17", 2000, 100, 10000),
    "gpt-6.3-astra": ("2026-12-11", 8000, 400, 40000),
    "claude-opus-4-5": ("2025-11-24", 5000, 500, 25000),
    "claude-opus-4-7": ("2026-04-16", 5000, 500, 25000),
    "claude-opus-4-6": ("2026-02-05", 5000, 500, 25000),
    "claude-sonnet-4-6": ("2026-02-17", 3000, 300, 15000),
    "claude-haiku-4-5": ("2025-10-15", 1000, 100, 5000),
    "claude-fable-5-1": ("2026-09-01", 10000, 250, 50000),
    "claude-opus-4-8": ("2026-05-28", 5000, 500, 25000),
    "claude-opus-5": ("2026-07-24", 5000, 500, 25000),
    "claude-sonnet-5": ("2026-06-30", 2000, 200, 10000),
    "claude-fable-5": ("2026-06-09", 10000, 1000, 50000),
    "claude-opus-5-5": ("2026-09-22", 4000, 200, 20000),
    "claude-sonnet-5-5": ("2026-10-07", 2000, 100, 10000),
    "claude-haiku-5-5": ("2026-10-07", 100, 10, 500),
    "claude-fable-5-2": ("2026-11-09", 8000, 200, 40000),
    "claude-opus-5-6": ("2026-12-21", 4000, 200, 20000),
    "claude-sonnet-5-6": ("2026-12-21", 2000, 100, 10000),
    "gemini-4-hydrogen": ("2026-11-12", 1500, 75, 7500),
    "gemini-4-neon": ("2026-11-18", 3000, 150, 15000),
    "gemini-helium": ("2026-12-18", 1500, 75, 7500),
}

def money(text):
    if not re.fullmatch(r"\$\d+(?:\.\d{1,6})?", text):
        raise ValueError("unexpected USD amount")
    amount = int(Decimal(text[1:]) * 1_000_000)
    if not 0 < amount <= 1_000_000_000:
        raise ValueError("out of range")
    return amount


def unique(rows, model, value):
    if model in rows:
        raise ValueError("duplicate model")
    rows[model] = value


def table(text, header):
    if text.count(header) != 1:
        raise ValueError("unexpected pricing table")
    body = text.split(header)[1].split("\n\n", 1)[0]
    for line in body.strip().splitlines()[1:]:
        if not line.startswith("|") or not line.endswith("|"):
            raise ValueError("broken markdown table")
        yield [s.strip() for s in line[1:-1].split("|")]


def openai(text):
    if "272,000 input tokens, including cached input" not in text:
        raise ValueError("unknown context threshold")
    header = ("| Model | Short context input | Short context output | Short context cached input |"
              " Short context 30m write | Short context 12h write | Long context input |"
              " Long context output | Long context cached input | Long context 30m write | Long context 12h write |")
    rows = {}
    if text.count("### Standard pricing data\n") != 1:
        raise ValueError("ambiguous standard pricing section")
    standard = text.split("### Standard pricing data\n", 1)[1].strip().split("\n\n", 1)[0]
    for model, *fields in table(standard, header):
        if not re.fullmatch(r"gpt-\d+(?:\.\d+)?-[a-z]+", model):
            continue
        if len(fields) != 10:
            raise ValueError("missing context rates")
        def tier(offset):
            i, o, c = map(money, fields[offset:offset+3])
            return [i, c, o, 0, 0]
        unique(rows, model, dict(rates=tier(0), threshold=272000, long=tier(5)))
    return rows


def anthropic(text):
    rows, high = {}, {}
    header = "| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |"
    for label, *fields in table(text, header):
        match = re.fullmatch(r"Claude ([A-Za-z]+) (\d+(?:\.\d+)?)(?: \(for prompts (up to|over) 100,000 tokens\))?", label)
        if not match:
            continue
        name, version, level = match.groups()
        model = "claude-" + name.lower() + "-" + version.replace(".", "-")
        i, short, hour, c, o = [money(re.sub(r" / MTok(?:<sup>\d+</sup>)?$", "", f)) for f in fields]
        rates = [i, c, o, short, hour]
        if level == "over":
            unique(high, model, rates)
        else:
            unique(rows, model, dict(rates=rates, threshold=100000 if level else None, long=None))
    for model, row in rows.items():
        if row["threshold"]:
            row["long"] = high.pop(model)
    if high:
        raise ValueError("unpaired context tier")
    return rows


def google(text):
    rows = {}
    for section in re.split(r"(?m)^## ", text):
        match = re.match(r"Gemini \w+ \{#(gemini-(?:\d+-)?[a-z]+)\}\s", section)
        if not match or match[1] == "gemini-embedding" or "\nStandard\n" not in section:
            continue
        model = match[1]
        if f"[\x60{model}\x60]" not in section:
            raise ValueError("model identifier changed")
        part = section.split("\nStandard\n", 1)[1].strip()
        if not part.startswith("<table>"):
            raise ValueError("missing standard table")
        cells = []
        for tr in re.findall(r"(?s)<tr>(.*?)</tr>", part.split("</table>", 1)[0]):
            cells.append([" ".join(s.split()) for s in re.findall(r"(?s)<t[hd]>(.*?)</t[hd]>", tr)])
        if not cells or cells[0][-1] != "Paid Tier, per 1M tokens in USD":
            raise ValueError("unknown Gemini tier")
        values = []
        for label in ("Input price", "Context caching price", "Output price (including thinking tokens)"):
            [value] = [r[-1] for r in cells if len(r) == 3 and r[0] == label]
            values.append(money(value.removesuffix(" Implicit caching only (explicit caching is not supported).")))
        unique(rows, model, dict(rates=values + [0, 0], threshold=None, long=None))
    return rows


PARSERS = {"openai": openai, "anthropic": anthropic, "google": google}


def notices(provider, text):
    """Keep announcements separate even when several share one date."""
    day = year = None
    lines = []
    for line in text.splitlines() + ["### END"]:
        heading = re.match(r"^#{2,4} (.*)", line)
        if heading or (provider != "openai" and line.startswith("* ")):
            if day and lines:
                yield day, " ".join(" ".join(lines).split())
            lines = []
        if heading:
            day = None
            label = heading[1].split(" {")[0]
            if provider == "openai":
                if re.fullmatch(r"[A-Z][a-z]+, \d{4}", label):
                    year = label[-4:]
                elif year and re.fullmatch(r"[A-Z][a-z]{2} \d{1,2}", label):
                    day = dt.datetime.strptime(label+" "+year, "%b %d %Y").date().isoformat()
            elif re.fullmatch(r"[A-Z][a-z]+ \d{1,2}, \d{4}", label):
                day = dt.datetime.strptime(label, "%B %d, %Y").date().isoformat()
        elif day:
            lines.append(line)


def anchor_matches(provider, model, row, items):
    anchor = ANCHORS.get(model)
    if not anchor:
        return False
    date, a, b, c = anchor
    expected = [a, b, c, 0, 0]
    if provider == "anthropic":
        if model != "claude-haiku-5-5" and row["long"] is not None:
            return False
        expected[3:] = [a * 5 // 4, a * 2]
    if row["rates"] != [n * 1000 for n in expected]:
        return False
    if provider == "openai":
        if row["long"] != [a*2000, b*2000, c*1500, 0, 0]:
            return False
    if model == "claude-haiku-5-5" and row["long"] != [n*5000 for n in expected]:
        return False
    if model == "claude-sonnet-5-5":
        return any(d == date and "Claude Sonnet 5.5 from $0.20 USD to $0.10 USD" in text
                   for d, text in items)
    return any(d == date and re.search(r"(?<![\w-])"+re.escape(model)+r"(?![\w-])", text)
               for d, text in items)


def dated_change(model, row, previous, items):
    """Recognize provider-specific change notices, binding every changed field."""
    found = set()
    for day, text in items:
        if previous and day <= previous["effective"]:
            continue
        if model.startswith("gemini-") and f"(`{model}`)" in text:
            change = re.search(
                r"ended on ([A-Z][a-z]+ \d{1,2}, \d{4})\. Standard paid-tier rates are now "
                r"(\$[\d.]+) per 1M input tokens, (\$[\d.]+) per 1M output tokens"
                r"(?: \(including thinking tokens\))?, and (\$[\d.]+) per 1M cached input tokens", text)
            if change and text.count("$") == 3:
                end = dt.datetime.strptime(change[1], "%B %d, %Y").date()
                if (end + dt.timedelta(days=1)).isoformat() == day and row["rates"] == [
                        money(change[2]), money(change[4]), money(change[3]), 0, 0]:
                    found.add(day)
        if model.startswith("claude-") and previous:
            change = re.search(
                r"(?:lowered|raised) the price of prompt cache reads on Claude (\w+) ([\d.]+) "
                r"from (\$[\d.]+) USD to (\$[\d.]+) USD per million tokens:", text)
            if change and "Cache writes and all other prices are unchanged." in text:
                key = "claude-" + change[1].lower() + "-" + change[2].replace(".", "-")
                before = copy.deepcopy(row)
                before["rates"][1] = money(change[3])
                if (key == model and row["rates"][1] == money(change[4])
                        and all(previous[k] == v for k, v in before.items())
                        and not re.search(r"effective|starting|until|scheduled|as of", text, re.I)):
                    found.add(day)
        if model.startswith("gpt-") and "Standard pricing per 1M tokens for prompts with up to 272K input tokens" in text:
            if "Released [" not in text or f"Model: {model} " not in text or previous:
                continue
            name = re.escape(model.rsplit("-", 1)[0] + " " + model.rsplit("-", 1)[1])
            label = name + ": " if text.count("Model: ") > 1 else r"272K input tokens is "
            rate = re.search(label + r"(\$[\d.]+) input, (\$[\d.]+) cached input, "
                             r"(?:(\$[\d.]+) cache write, )?and (\$[\d.]+) output\.", text, re.I)
            if rate and not re.search(r"effective|starting|until|scheduled|as of|introductory", text, re.I):
                i, c, o = money(rate[1]), money(rate[2]), money(rate[4])
                if row["rates"] == [i, c, o, 0, 0] and row["long"] == [2*i, 2*c, 3*o//2, 0, 0]:
                    found.add(day)
    if len(found) > 1:
        raise ValueError("conflicting dates")
    return next(iter(found), None)


def confirmed_date(model, row, previous, items):
    """Only accept explicit, model-specific standard rates in a dated notice.
    A price mentioned for another model, a launch without amounts, an offer,
    or a future schedule with no exact date cannot date a price change.
    """
    candidates = set()
    for published, text in items:
        if previous and published <= previous["effective"]:
            continue
        if not re.search(r"(?<![\w-])"+re.escape(model)+r"(?![\w-])", text):
            continue
        if re.search(r"batch|fast mode|promo|introductory|priority|regional|preview|through |until ", text, re.I):
            continue
        ids = set(re.findall(r"\b(?:gpt|gemini|claude)-[a-z0-9.-]+", text.lower()))
        if {i.rstrip(".") for i in ids} != {model}:
            continue
        # Only explicit effective dates or launch / present-tense change statements.
        dates = re.findall(r"(?:effective|starting|from) ([A-Z][a-z]+ \d{1,2}, \d{4})", text, re.I)
        if len(dates) == 1 and not re.search(r"\d{1,2}:\d{2}|Pacific|UTC|GMT", text):
            date = dt.datetime.strptime(dates[0], "%B %d, %Y").date().isoformat()
        elif dates or re.search(r"effective|starting|will |beginning|scheduled|as of|tomorrow", text, re.I):
            continue
        elif re.search(r"released |launched |now costs|now priced", text, re.I):
            date = published
        else:
            continue
        if not re.search(r"standard (?:API )?pric", text, re.I):
            continue
        if not re.search(r"per (?:1M|million|MTok)", text, re.I):
            continue
        # Require all chargeable classes, in order, on one standard-rate line.
        amounts = re.search(
            r"\$(\d+(?:\.\d+)?) input, \$(\d+(?:\.\d+)?) cached input, (?:and )?"
            r"\$(\d+(?:\.\d+)?) output"
            r"(?:, \$(\d+(?:\.\d+)?) 5m writes, (?:and )?\$(\d+(?:\.\d+)?) 1h writes)?", text)
        if not amounts or text.count("$") != sum(x is not None for x in amounts.groups()):
            continue
        if [money("$"+x) if x else 0 for x in amounts.groups()] != row["rates"]:
            continue
        if row["long"]:
            # A changed context policy requires separate evidence. For OpenAI
            # verify both advertised multipliers against the live Long columns.
            i, c, o, _, _ = row["rates"]
            if row["threshold"] != 272000 or row["long"] != [2*i, 2*c, o*3//2, 0, 0]:
                continue
        candidates.add(date)
    if len(candidates) > 1:
        raise ValueError("conflicting dates")
    return next(iter(candidates), None)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()


def version(date, row, sources, transition):
    fields = dict(row, effective=date, transition=transition, sources=sources)
    return dict(fields, digest=sha(encode(fields)))


def update(provider, prior, docs, now):
    rows = PARSERS[provider](docs[0].decode())
    items = list(notices(provider, docs[1].decode()))
    if not rows or not items or now < prior.get("checked_at", 0):
        raise ValueError("empty source or clock regression")
    today = dt.datetime.fromtimestamp(now, dt.timezone.utc).date().isoformat()
    sources = {url: sha(doc) for url, doc in zip(SOURCES[provider], docs)}
    models = copy.deepcopy(prior.get("models", {}))
    for model in sorted(set(rows) | set(models)):
        timeline = models.setdefault(model, {"versions": [], "pending": True})
        versions = timeline["versions"]
        # Promotional input/output alone cannot establish historical cache rates.
        old = versions[-1] if versions else None
        row = rows.get(model)
        if old and row and all(row[k] == old[k] for k in row):
            # A reversion after an unexplained change is not proof of continuity.
            if not timeline["pending"]:
                continue
        date = None
        if row:
            if not old and anchor_matches(provider, model, row, items):
                date = ANCHORS[model][0]
            else:
                dates = {dated_change(model, row, old, items),
                         confirmed_date(model, row, old, items)} - {None}
                date = dates.pop() if len(dates) == 1 else None
        if not date or date > today or (old and date <= old.get("through", old["effective"])):
            timeline.update(pending=True, candidate=row)
            continue
        if model == "claude-sonnet-5-5" and not old and date == "2026-10-07":
            if any(d == "2026-09-28" and model in t for d, t in items):
                before = copy.deepcopy(row)
                before["rates"][1] = 200000
                versions.append(version("2026-09-28", before, sources, False))
        transition = bool(versions) or date == "2026-07-30" or model == "gemini-4-carbon"
        versions.append(version(date, row, sources, transition))
        timeline["pending"] = False
        timeline.pop("candidate", None)
    return dict(checked_at=now, sources=sources, models=models)


def fetch(url):
    # Fixed first-party endpoints only. Never follow a redirect to another origin.
    result = subprocess.run(["/usr/bin/curl", "-q", "-fsS", "--proto", "=https",
                             "--connect-timeout", "8", "--max-time", "30",
                             "--max-filesize", "4000000", "-w", "%{http_code}", url],
                            stdout=subprocess.PIPE, check=True, timeout=35)
    if result.stdout[-3:] != b"200" or len(result.stdout) > 4000003:
        raise ValueError("unexpected HTTP response")
    return result.stdout[:-3]


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def sync(root, get=fetch, now=None):
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    evidence = root / "evidence"
    evidence.mkdir(mode=0o700, exist_ok=True)
    path = root / "history.json"
    with (root / "sync.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(path.read_bytes()) if path.exists() else {"schema": 1, "providers": {}}
        if state["schema"] != 1:
            raise ValueError("unknown schema")
        feeds = state["providers"]
        verified = set()
        for provider, feed in feeds.items():
            for timeline in feed["models"].values():
                for v in timeline["versions"]:
                    data = {k: value for k, value in v.items() if k != "digest"}
                    if v["digest"] != sha(encode(data)):
                        raise ValueError("modified historical version")
                    if set(v["sources"]) != set(SOURCES[provider]):
                        raise ValueError("unexpected historical source")
                    for digest in v["sources"].values():
                        if digest in verified:
                            continue
                        if not re.fullmatch("[0-9a-f]{64}", digest) or sha((evidence / digest).read_bytes()) != digest:
                            raise ValueError("missing or modified historical evidence")
                        verified.add(digest)
        errors = {}
        for provider, urls in SOURCES.items():
            try:
                docs = [get(url) for url in urls]
                for doc in docs:
                    file = evidence / sha(doc)
                    if not file.exists():
                        atomic(file, doc)
                    elif file.read_bytes() != doc:
                        raise ValueError("evidence mismatch")
                feeds[provider] = update(provider, feeds.get(provider, {}), docs, now or int(time.time()))
            except (OSError, ValueError, IndexError, KeyError, subprocess.SubprocessError) as exc:
                errors[provider] = type(exc).__name__
        payload = encode(state)
        if len(payload) > 2_000_000:
            raise ValueError("snapshot too large")
        if feeds:
            # A compact audit trail also preserves unresolved observations when
            # a subsequent price or schema replaces the pending candidate.
            snapshots = root / "snapshots"
            snapshots.mkdir(mode=0o700, exist_ok=True)
            if path.exists():
                old_data = path.read_bytes()
                if old_data != payload:
                    atomic(snapshots / (sha(old_data) + ".json"), old_data)
            atomic(path, payload)
        report = {"errors": errors, "history_sha256": sha(payload) if feeds else None}
        for provider, feed in feeds.items():
            models = feed["models"]
            pending = sorted(m for m, t in models.items() if t["pending"])
            report[provider] = dict(active=len(models)-len(pending), pending=pending,
                                    checked_at=feed["checked_at"])
        atomic(root / "status.json", encode(report))
        return report


def healthy(root, now):
    """Independent of API readiness. Pending models are reported separately."""
    try:
        status = json.loads((root / "status.json").read_bytes())
        data = (root / "history.json").read_bytes()
        if len(data) > 2_000_000 or sha(data) != status["history_sha256"]:
            return False
        catalog = json.loads(data)
        return catalog["schema"] == 1 and not status["errors"] and all(
            status[name]["active"] > 0
            and status[name]["checked_at"] == catalog["providers"][name]["checked_at"]
            and 0 <= now - status[name]["checked_at"] <= 48 * 3600
            for name in SOURCES
        )
    except (ValueError, KeyError, TypeError, OSError):
        return False


def daily(root, wait=time.sleep):
    while True:
        try:
            status = sync(root)
            print(json.dumps(status, sort_keys=True), flush=True)
            failed = bool(status["errors"])
        except (OSError, ValueError, KeyError, TypeError) as exc:
            # Never log a document, rate candidate or environment on errors.
            print(json.dumps({"sync_error": type(exc).__name__}), flush=True)
            failed = True
        wait(3600 if failed else 86400)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=ROOT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--daily", action="store_true")
    mode.add_argument("--health", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    if args.health:
        sys.exit(int(not healthy(args.directory, int(time.time()))))
    if args.daily:
        daily(args.directory)
    else:
        status = sync(args.directory)
        print(json.dumps(status, sort_keys=True))
        sys.exit(int(bool(status["errors"])))
