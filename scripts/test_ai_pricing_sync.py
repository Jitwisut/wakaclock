"""Run via python3 -B -m unittest discover -s scripts -p test_ai_pricing_sync.py."""
import json
from pathlib import Path
import tempfile
import unittest

import ai_pricing_sync as sync

NOW = 1798221000
OPEN_HEADER = ("| Model | Short context input | Short context output | Short context cached input |"
               " Short context 30m write | Short context 12h write | Long context input |"
               " Long context output | Long context cached input | Long context 30m write | Long context 12h write |")
CLAUDE_HEADER = "| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |"


def open_docs(rate="8", note=""):
    prices = f"""272,000 input tokens, including cached input
### Standard pricing data

{OPEN_HEADER}
| --- |
| gpt-6.3-astra | ${rate} | $40 | $0.40 | $10 | $20 | ${int(rate)*2} | $60 | $0.80 | $20 | $40 |

### Batch
| gpt-6.3-astra | $1 |
"""
    return prices.encode(), ("### December, 2026\n#### Dec 11\nFeature · Model: gpt-6.3-astra · API\n" + note).encode()


def google_docs():
    rows = [("Feature", "Paid Tier, per 1M tokens in USD"), ("Input price", "$3.00"),
            ("Context caching price", "$0.15"), ("Output price (including thinking tokens)", "$15")]
    head = "## Gemini Neon {#gemini-4-neon}\n[`gemini-4-neon`]\nStandard\n<table>"
    data = "".join(f"<tr><td>{label}</td><td>free</td><td>{value}</td></tr>" for label, value in rows)
    return (head + data + "</table>").encode(), b"## November 18, 2026\n* Released `gemini-4-neon`"


def claude_docs():
    return (CLAUDE_HEADER + "\n| --- |\n| Claude Sonnet 5.5 | $2 / MTok | $2.50 / MTok |"
            " $4 / MTok | $0.10 / MTok | $10 / MTok |").encode(), (
                "### October 7, 2026\n* lowered the price of prompt cache reads on Claude Sonnet 5.5 "
                "from $0.20 USD to $0.10 USD per million tokens: half. Cache writes and all other prices are unchanged."
                "\n### September 28, 2026\n* launched `claude-sonnet-5-5`").encode()


class Catalog(unittest.TestCase):
    def test_dated_change_does_not_rewrite_previous_version(self):
        initial = sync.update("openai", {}, open_docs(), NOW)
        note = ("#### Dec 17\nUpdate · Model: gpt-6.3-astra · API\n"
                "Effective December 19, 2026, standard pricing per 1M tokens: "
                "$7 input, $0.40 cached input, and $40 output.")
        docs = open_docs("7", note)
        updated = sync.update("openai", initial, docs, NOW)
        versions = updated["models"]["gpt-6.3-astra"]["versions"]
        self.assertEqual([v["effective"] for v in versions], ["2026-12-11", "2026-12-19"])
        self.assertEqual(versions[0], initial["models"]["gpt-6.3-astra"]["versions"][0])
        self.assertEqual(versions[1]["long"][0], 14000000)
        self.assertTrue(versions[1]["transition"])
        self.assertEqual(updated, sync.update("openai", updated, docs, NOW))

    def test_no_inferred_date_or_mismatched_amount(self):
        prior = sync.update("openai", {}, open_docs(), NOW)
        for note in ("", "#### Dec 20\nReleased gpt-6.3-astra",
                     "#### Dec 20\ngpt-6.3-astra now costs standard pricing per 1M tokens: "
                     "$9 input, $0.40 cached input, and $40 output."):
            result = sync.update("openai", prior, open_docs("7", note), NOW)
            model = result["models"]["gpt-6.3-astra"]
            self.assertTrue(model["pending"])
            self.assertEqual(len(model["versions"]), 1)
            self.assertEqual(model["candidate"]["rates"][0], 7000000)

    def test_cache_only_change_and_hourly_rate(self):
        result = sync.update("anthropic", {}, claude_docs(), NOW)
        versions = result["models"]["claude-sonnet-5-5"]["versions"]
        self.assertEqual([v["rates"][1] for v in versions], [200000, 100000])
        self.assertEqual(versions[1]["rates"][3:], [2500000, 4000000])
        self.assertEqual(versions[1]["effective"], "2026-10-07")

    def test_google_standard_only(self):
        result = sync.update("google", {}, google_docs(), NOW)
        row = result["models"]["gemini-4-neon"]["versions"][0]
        self.assertEqual(row["rates"], [3000000, 150000, 15000000, 0, 0])
        self.assertEqual(row["effective"], "2026-11-18")

    def test_outage_and_schema_drift_preserve_prior_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            docs = {}
            for provider, pair in zip(sync.SOURCES, [open_docs(), claude_docs(), google_docs()]):
                docs.update(zip(sync.SOURCES[provider], pair))
            report = sync.sync(path, docs.__getitem__, NOW)
            self.assertFalse(report["errors"])
            read = lambda: json.loads((path/"history.json").read_bytes())["providers"]
            before = read()
            def partial(url):
                if "openai" in url:
                    raise TimeoutError()
                return b"<html>changed</html>" if "claude" in url else docs[url]
            errors = sync.sync(path, partial, NOW+86400)["errors"]
            self.assertEqual(set(errors), {"openai", "anthropic"})
            after = read()
            self.assertEqual(before["openai"], after["openai"])
            self.assertEqual(before["anthropic"], after["anthropic"])
            self.assertEqual(after["google"]["checked_at"], NOW+86400)
            for feed in after.values():
                for digest in feed["sources"].values():
                    self.assertEqual(sync.sha((path/"evidence"/digest).read_bytes()), digest)

    def test_reject_malformed_or_inexact_values(self):
        for price in ("$0.0000001", "$-1", "free", "$Infinity", "$0", "$10 USD"):
            with self.assertRaises(ValueError):
                sync.money(price)


    def test_google_bounded_offer_ends_before_standard(self):
        notice = ("## December 1, 2026\n* Offer for (`gemini-4-neon`) ended on November 30, 2026. "
                  "Standard paid-tier rates are now $3 per 1M input tokens, $15 per 1M output tokens "
                  "(including thinking tokens), and $0.15 per 1M cached input tokens.")
        docs = google_docs()[0], notice.encode()
        result = sync.update("google", {}, docs, NOW)
        self.assertEqual(result["models"]["gemini-4-neon"]["versions"][0]["effective"], "2026-12-01")

    def test_claude_change_only_applies_if_other_rates_are_unchanged(self):
        prior = sync.update("anthropic", {}, claude_docs(), NOW)
        prices, notes = claude_docs()
        changed = prices.replace(b"$0.10", b"$0.08")
        notes += (b"\n### December 3, 2026\n* lowered the price of prompt cache reads on Claude "
                  b"Sonnet 5.5 from $0.10 USD to $0.08 USD per million tokens: reduced. "
                  b"Cache writes and all other prices are unchanged.")
        for data, pending in [(changed, False), (changed.replace(b"$10 /", b"$9 /"), True)]:
            feed = sync.update("anthropic", prior, [data, notes], NOW)
            model = feed["models"]["claude-sonnet-5-5"]
            self.assertEqual(model["pending"], pending)
            if not pending:
                self.assertEqual(model["versions"][-1]["effective"], "2026-12-03")

    def test_future_ambiguous_and_wrong_model_do_not_activate(self):
        for date, model in [("January 3, 2027", "gpt-6.3-astra"),
                            ("December 8, 2026 at 9:00 UTC", "gpt-6.3-astra"),
                            ("December 8, 2026", "gpt-6.3-astra-other")]:
            note = (f"#### Dec 10\n{model} effective {date}, standard pricing per 1M tokens: "
                    "$7 input, $0.40 cached input, and $40 output.")
            feed = sync.update("openai", {}, open_docs("7", note), NOW)
            self.assertTrue(feed["models"]["gpt-6.3-astra"]["pending"])


class ProductionSchedule(unittest.TestCase):
    def test_daily_and_retry_after_provider_failure(self):
        import contextlib
        import io
        from unittest.mock import patch
        with patch.object(sync, "sync", side_effect=[
            {"errors": {}}, {"errors": {"openai": "TimeoutError"}}, OSError("private")
        ]), contextlib.redirect_stdout(io.StringIO()) as log:
            delays = []
            def wait(seconds):
                delays.append(seconds)
                if len(delays) == 3:
                    raise StopIteration
            with self.assertRaises(StopIteration):
                sync.daily(Path("unused"), wait)
        self.assertEqual(delays, [86400, 3600, 3600])
        self.assertNotIn("private", log.getvalue())

    def test_all_providers_health_integrity_and_expiry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            docs = {}
            for provider, pair in zip(sync.SOURCES, [open_docs(), claude_docs(), google_docs()]):
                docs.update(zip(sync.SOURCES[provider], pair))
            self.assertFalse(sync.healthy(root, NOW))
            sync.sync(root, docs.__getitem__, NOW)
            self.assertTrue(sync.healthy(root, NOW))
            self.assertFalse(sync.healthy(root, NOW - 1))
            self.assertFalse(sync.healthy(root, NOW + 48 * 3600 + 1))
            before = (root/"history.json").read_bytes()
            sync.sync(root, docs.__getitem__, NOW)
            self.assertEqual(before, (root/"history.json").read_bytes())
            (root/"history.json").write_bytes(before + b" ")
            self.assertFalse(sync.healthy(root, NOW))
            (root/"history.json").write_bytes(before)
            evidence = next((root/"evidence").iterdir())
            evidence.write_bytes(b"modified")
            with self.assertRaises(ValueError):
                sync.sync(root, docs.__getitem__, NOW)
            self.assertEqual(before, (root/"history.json").read_bytes())

    def test_sol_promo_without_verified_cache_rate_is_not_published(self):
        prices, _ = open_docs()
        notes = (b"### August, 2026\n#### Aug 21\nUpdate E Model: gpt-5.6-sol\n"
                 b"GPT-5.6 Sol now costs $4 per million input tokens and $20 per million output "
                 b"tokens at least through November 21, 2026.")
        result = sync.update("openai", {}, (prices.replace(b"gpt-6.3-astra", b"gpt-5.6-sol"), notes), NOW)
        timeline = result["models"]["gpt-5.6-sol"]
        self.assertTrue(timeline["pending"])
        self.assertEqual(timeline["versions"], [])
