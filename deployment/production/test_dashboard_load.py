import unittest

from dashboard_load import ACCOUNTS, ROUNDS, distribution, totals, validate_views, wave_items


class ConcurrentTests(unittest.TestCase):
    def test_sessions_stay_stable_and_events_are_unique(self):
        accounts = range(ACCOUNTS)
        items = [item for i in range(ROUNDS) for item in wave_items(accounts, i, 100000)]
        self.assertEqual(len(items), 120)
        for kind, field in [("ai", "usage_event_id"), ("heartbeat", "heartbeat_id")]:
            ids = [r[field] for _, k, rows in items if k == kind for r in rows]
            self.assertEqual(len(ids), 180)
            self.assertEqual(len(set(ids)), len(ids))
        for owner in accounts:
            sessions = {r["ai_session_id"] for t, k, rows in items if k == "ai" and owner == t for r in rows}
            self.assertEqual(len(sessions), 3)
            self.assertEqual(totals(items, owner)[0], (owner+1)*18)
        self.assertEqual(len({totals(items, t)[1] for t in accounts}), ACCOUNTS)

    def test_wrong_account_or_timeout_never_passes(self):
        expected = [(i, 100) for i in range(1, 5)]
        views = [dict(theme="classic" if i % 2 else "cinema", visible_ms=40,
                      totals=dict(days=i, all=i, projects=i)) for i, _ in expected]
        result = dict(errors={}, views=views)
        validate_views(result, expected)
        for change in [dict(visible_ms=None), dict(theme="cinema"), dict(totals=views[2]["totals"])]:
            with self.assertRaises(RuntimeError):
                validate_views(dict(result, views=[dict(views[0], **change), *views[1:]]), expected)
        with self.assertRaises(RuntimeError):
            validate_views(dict(result, errors={"429": 1}), expected)

    def test_tail_latency_includes_slow_requests(self):
        self.assertEqual(distribution(list(range(1, 101))),
                         dict(count=100, p50_ms=50, p95_ms=95, p99_ms=99))
        with self.assertRaises(RuntimeError):
            distribution([12, None])
