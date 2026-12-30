import unittest

from dashboard_latency import matches, totals
from load_test import STREAMS, fixture


class DashboardLatencyTests(unittest.TestCase):
    def test_same_ids_do_not_cross_accounts(self):
        items = [(owner, stream, fixture(stream, 0, 100000)) for owner in ("a", "b") for stream in STREAMS]
        for stream in STREAMS:
            items.append(("b", stream, next(batch for t, s, batch in items if t == "a" and s == stream)))
        self.assertEqual(totals(items, "a"), (3, 351))
        self.assertEqual(totals(items, "b"), (6, 702))

    def test_partial_projection_is_not_visible_success(self):
        data = {"summary": {"previous_period": {"current_seconds": 3}},
                "usage": {"sessions": 3, "tokens": {"total": 351}},
                "breakdowns": {"languages": {"items": [{"value": 3}]}}}
        self.assertTrue(matches(data, 3, 351))
        self.assertFalse(matches(data, 3, 352))
        self.assertFalse(matches(data, 4, 351))
        data["usage"]["sessions"] = 2
        self.assertFalse(matches(data, 3, 351))
        data["usage"]["sessions"] = 3
        data["breakdowns"]["languages"]["items"].append({"value": 3})
        self.assertFalse(matches(data, 3, 351))
