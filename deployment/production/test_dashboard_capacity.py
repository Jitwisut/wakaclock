import unittest
from uuid import uuid4

from dashboard_capacity import PANELS, sql_rows, summary, verify


class CapacityChecks(unittest.TestCase):
    def test_error_rates_include_timeout_and_throttling(self):
        result = summary([("200", 20), ("timeout", 15000), ("429", 12), ("500", 1)], 2)
        self.assertEqual(result["goodput"], .5)
        self.assertEqual(result["errors"], 3)
        self.assertEqual(result["throttled"], 1)
        self.assertEqual(result["successful_ms"]["p99_ms"], 20)
        self.assertIsNone(summary([("connection", 0)], 1)["successful_ms"])

    def test_fixture_key_is_not_sent_to_database_as_plaintext(self):
        secret = "fixture-private-value"
        self.assertNotIn(secret, sql_rows(uuid4(), secret))

    def test_each_panel_must_match(self):
        data = [{"summary": {"previous_period": {"current_seconds": 3}},
                 "usage": {"tokens": {"total": 351}, "sessions": 3},
                 "breakdowns": {"languages": {"items": [{"value": 3}]}}},
                {"heartbeat_count": 3, "total_seconds": 3},
                {"days": [{"grand_total": {"total_seconds": 3}}]},
                {"data": {"total_seconds": 3}}, {"items": [{"total_seconds": 3}]}]
        for path, payload in zip(PANELS, data, strict=True):
            self.assertTrue(verify(path, payload, 351))
        self.assertFalse(verify(PANELS[0], data[0], 352))
        self.assertFalse(verify(PANELS[1], dict(data[1], heartbeat_count=4), 351))
        self.assertFalse(verify(PANELS[2], {"days": data[2]["days"] * 2}, 351))
        self.assertFalse(verify(PANELS[3], {"data": {"total_seconds": 2}}, 351))
        self.assertFalse(verify(PANELS[4], {"items": []}, 351))


class HTTPChecks(unittest.IsolatedAsyncioTestCase):
    async def test_burst_checks_every_account_and_counts_throttle_without_retry(self):
        from unittest.mock import patch
        from aiohttp import web
        from aiohttp.test_utils import TestServer
        from dashboard_capacity import Capacity

        seen = []
        async def respond(req):
            seen.append(req.headers["Authorization"])
            return web.Response(status=429)

        app = web.Application()
        app.router.add_get("/api/v1/dashboard/analytics", respond)
        async with TestServer(app, host="127.0.0.1") as server:
            lab = object.__new__(Capacity)
            lab.accounts = list(range(10))
            lab.tokens = {n: f"fixture{n}" for n in lab.accounts}
            lab.query = "timezone=UTC"
            lab.ports = {"SERVER_PORT": server.port}
            with patch("dashboard_capacity.emit") as emit:
                self.assertEqual(await lab.stage(10, True), 10)
                result = emit.call_args.kwargs
                self.assertEqual(result["throttled"], 10)
                self.assertEqual(result["complete"], 0)
                self.assertEqual(result["within_period"], 0)
                self.assertIsNone(result["page_ms"])
            self.assertCountEqual(seen, ["Bearer " + token for token in lab.tokens.values()])

    async def test_limit64_includes_queue_in_latency_and_deadline(self):
        import asyncio
        from unittest.mock import patch
        from aiohttp import web
        from aiohttp.test_utils import TestServer
        from dashboard_capacity import Capacity

        active = peak = 0
        release = asyncio.Event()
        full = asyncio.Event()

        async def respond(req):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            if active == 64:
                full.set()
            try:
                await release.wait()
                return web.json_response({})
            finally:
                active -= 1

        app = web.Application()
        app.router.add_get("/api/v1/dashboard/analytics", respond)
        async with TestServer(app, host="127.0.0.1") as server:
            lab = object.__new__(Capacity)
            lab.accounts = list(range(128))
            lab.tokens = {n: f"fixture{n}" for n in lab.accounts}
            lab.sums = {n: 1 for n in lab.accounts}
            lab.query = "timezone=UTC"
            lab.ports = {"SERVER_PORT": server.port}
            with patch("dashboard_capacity.emit") as emit, patch("dashboard_capacity.verify", return_value=True):
                task = asyncio.create_task(lab.stage(128, True, bounded=True))
                try:
                    await asyncio.wait_for(full.wait(), 5)
                    await asyncio.sleep(.05)
                finally:
                    release.set()
                self.assertEqual(await task, 0)
                result = emit.call_args.kwargs
                self.assertEqual(peak, 64)
                self.assertEqual(result["peak_inflight"], 64)
                self.assertEqual(result["queue_ms"]["count"], 128)
                self.assertGreaterEqual(result["queue_ms"]["p95_ms"], 50)
                self.assertGreaterEqual(result["page_ms"]["p95_ms"], result["queue_ms"]["p95_ms"])
                release.clear()
                try:
                    with patch("dashboard_capacity.TIMEOUT", .5):
                        self.assertEqual(await lab.stage(128, True, bounded=True), 128)
                    self.assertGreater(emit.call_args.kwargs["status"]["queue_timeout"], 0)
                finally:
                    release.set()

    async def test_server_only_sends_over_64_and_requires_server_evidence(self):
        import asyncio
        import json
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from unittest.mock import patch
        from aiohttp import web
        from aiohttp.test_utils import TestServer
        from dashboard_capacity import Capacity

        arrived = asyncio.Event()
        count = 0

        async def respond(req):
            nonlocal count
            count += 1
            if count == 100:
                arrived.set()
            await asyncio.wait_for(arrived.wait(), 5)
            with log.open("a") as stream:
                print(json.dumps({"fields": {"message": "dashboard_admitted", "active": 24,
                                             "wait_us": 2000}}), file=stream)
            return web.json_response({})

        app = web.Application()
        app.router.add_get("/api/v1/dashboard/analytics", respond)
        with TemporaryDirectory() as directory:
            lab = object.__new__(Capacity)
            lab.root = Path(directory)
            log = lab.root / "wakaclock-server"
            log.touch()
            with self.assertRaises(RuntimeError):
                lab.admissions(0)
            async with TestServer(app, host="127.0.0.1") as server:
                lab.accounts = list(range(100))
                lab.tokens = {n: f"fixture{n}" for n in lab.accounts}
                lab.sums = {n: 1 for n in lab.accounts}
                lab.query = "timezone=UTC"
                lab.ports = {"SERVER_PORT": server.port}
                with patch("dashboard_capacity.emit") as emit, patch("dashboard_capacity.verify", return_value=True):
                    self.assertEqual(await lab.stage(100, True, server_only=True), 0)
                    result = emit.call_args.kwargs
                    self.assertEqual(result["http_limit"], 0)
                    self.assertEqual(result["peak_inflight"], 100)
                    self.assertEqual(result["backend_peak"], 24)
                    self.assertEqual(result["backend_wait_ms"]["p95_ms"], 2)
                    self.assertEqual(await lab.stage(100, True, server_only=True, overlap=True), 0)
                    paired = emit.call_args.kwargs
                    self.assertEqual(paired["mode"], "overlap")
                    self.assertEqual(paired["status"], {"200": 200})
                    self.assertEqual(paired["admitted"], 200)
                    self.assertEqual(paired["http_limit"], 0)
            log.write_text(log.read_text().replace('"active": 24', '"active": 25'))
            with self.assertRaises(RuntimeError):
                lab.admissions(0)
