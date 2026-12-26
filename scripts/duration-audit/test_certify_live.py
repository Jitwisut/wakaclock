"""The live audit must use the same UTC days on every surface."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

import certify_live


class CertificationTests(unittest.TestCase):
    def test_summary_and_filtered_explorer_request_utc(self):
        with patch.object(certify_live, "fetch_json", return_value={}) as fetch:
            args = ("http://localhost:8080", "fixture", "2026-01-01", "2026-01-07")
            certify_live.fetch(*args)
            certify_live.fetch_explorer(*args)
            certify_live.fetch_explorer(*args, "human")
        self.assertEqual(fetch.call_count, 3)
        for call in fetch.call_args_list:
            params = parse_qs(urlparse(call.args[0].full_url).query)
            self.assertEqual(params["timezone"], ["UTC"])

    def test_missing_or_wrong_day_cannot_replace_a_certificate(self):
        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp) / "times.jsonl"
            raw.write_text(json.dumps({"time": 86400}), encoding="utf-8")
            output = Path(tmp) / "report.json"
            output.write_text("previous", encoding="utf-8")
            args = ["certify_live.py", "--key", "test", "--raw", str(raw), "--output", str(output)]
            for zone in ("Asia/Bangkok", "UTC"):
                with self.subTest(zone=zone), patch.object(sys, "argv", args), patch.object(
                    certify_live, "fetch", return_value={"timezone": zone, "days": []}
                ):
                    with self.assertRaisesRegex(ValueError, "confirm UTC|omitted a day"):
                        certify_live.main()
                    self.assertEqual(output.read_text(encoding="utf-8"), "previous")

    def test_missing_or_invalid_durations_are_not_measured_zero(self):
        summary = {f"{key}_seconds": 0 for key in (*certify_live.ACTOR_TYPES, "total")}
        for payload in [summary, {"duration": summary}]:
            self.assertEqual(certify_live.explorer_duration({"summary": payload})["human"], 0)
        with self.assertRaises(KeyError):
            certify_live.explorer_duration({"summary": {"total_seconds": 0}})
        for value in [None, True, -1, float("inf"), float("nan")]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                certify_live.explorer_duration({"summary": dict(summary, human_seconds=value)})

    def test_failed_or_ambiguous_comparison_preserves_the_published_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = root / "times.jsonl"
            raw.write_text('{"time":86400}\n{"time":259200}\n', encoding="utf-8")
            record = root / "certifications/latest.json"
            record.parent.mkdir()
            record.write_text("previous", encoding="utf-8")
            days = [
                {"date": f"1970-01-0{day}", "grand_total": {"total_seconds": 60}}
                for day in (2, 4)
            ]
            zero = {f"{key}_seconds": 0 for key in (*certify_live.ACTOR_TYPES, "total")}
            with patch.object(sys, "argv", ["audit", "--raw", str(raw), "--key", "test"]), \
                    patch.object(certify_live, "HERE", root), \
                    patch.object(certify_live, "fetch", return_value={"timezone": "UTC", "days": days}), \
                    patch.object(certify_live, "fetch_explorer", return_value={"summary": zero}), \
                    patch.object(certify_live, "wakatime_durations", return_value=(60, [])), \
                    patch.object(certify_live.subprocess, "check_output", return_value="fixture"), \
                    patch("builtins.print"):
                self.assertEqual(certify_live.main(), 1)
                days.append(days[0])
                with self.assertRaisesRegex(ValueError, "repeated"):
                    certify_live.main()
                days[-1] = dict(days[0], date="1970-01-03")
                with self.assertRaisesRegex(ValueError, "not accounted"):
                    certify_live.main()
            self.assertEqual(record.read_text(encoding="utf-8"), "previous")
