import contextlib
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

import monitor as m


class Alerts(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.log = self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def reload(self):
        return json.loads((self.root / "state.json").read_bytes())

    def test_consecutive_samples_and_disk_recovery(self):
        state = {}
        signal = "api.ready"
        for now, bad in enumerate([True, True, False, True, True]):
            m.evaluate(state, {signal: bad}, now)
        self.assertEqual(state["outbox"], [])
        m.save(self.root, state)
        state = self.reload()
        for now, bad in enumerate([True, True, False, None, False]):
            m.evaluate(state, {} if bad is None else {signal: bad}, 10 + now)
        self.assertEqual(len(state["outbox"]), 1)
        m.evaluate(state, {signal: False}, 20)
        a, b = state["outbox"]
        self.assertEqual([a["status"], b["status"]], ["firing", "resolved"])
        self.assertEqual(a["incident_id"], b["incident_id"])
        self.assertNotEqual(a["event_id"], b["event_id"])
        m.flush(self.root, state, lambda _: 0, 25)
        self.assertFalse(self.reload()["outbox"])

    def test_limits_and_unknowns(self):
        metrics = {"atoaxis_probe_age_seconds": 45, "atoaxis_redis_enabled": 0,
                   'atoaxis_kafka_committed_lag{stream="heartbeat"}': 1000,
                   'atoaxis_rabbitmq_messages_ready{queue="wakaclock.jobs.dlq"}': 1,
                   'atoaxis_rabbitmq_messages_ready{queue="wakaclock.jobs.retry.30s"}': 99}
        self.assertEqual(m.dependencies(metrics), {"api.probes": True})
        metrics["atoaxis_probe_age_seconds"] = 2
        checks = m.dependencies(metrics)
        self.assertNotIn("dependency.redis", checks)
        self.assertTrue(checks["lag_unknown.ai_usage"])
        self.assertNotIn("lag.ai_usage", checks)
        self.assertTrue(checks["lag.heartbeat"])
        self.assertTrue(checks["rabbitmq.dlq"])
        self.assertFalse(checks["rabbitmq.backlog"])
        metrics['atoaxis_rabbitmq_messages_ready{queue="wakaclock.jobs.export"}'] = 1
        self.assertTrue(m.dependencies(metrics)["rabbitmq.backlog"])

    def test_workers_and_counter_changes(self):
        state = {}
        def sample(service):
            return service[0], {}, {"atoaxis_kafka_dlq_total": count}
        with patch.object(m, "scrape", side_effect=sample) as scrape, patch.object(m, "pricing", return_value={}):
            for count in [10, 0, 0, 1, 1]:
                m.evaluate(state, m.collect(state, 1, 8086), 1)
        self.assertIn(("ai-usage-ingest", 8086), [call.args[0] for call in scrape.call_args_list])
        self.assertEqual({e["signal"] for e in state["outbox"]}, {"api.probes"} |
                         {s + ".kafka_dlq" for s in [*m.SERVICES, "ai-usage-ingest"]})
        self.assertTrue(all(event["status"] == "firing" for event in state["outbox"]))

    def test_pricing(self):
        path = self.root / "status.json"
        providers = ("openai", "anthropic", "google")
        data = json.dumps(dict(schema=1, providers={p: dict(checked_at=10) for p in providers})).encode()
        (self.root / "history.json").write_bytes(data)
        status = {p: dict(active=1, pending=[], checked_at=10) for p in providers}
        status.update(errors={}, history_sha256=hashlib.sha256(data).hexdigest())
        path.write_text(json.dumps(status))
        self.assertFalse(any(m.pricing(11, path).values()))
        self.assertTrue(all(m.pricing(172811, path)["pricing." + p] for p in providers))
        status["errors"] = {"anthropic": "unreachable"}
        status["google"]["pending"] = ["test"]
        path.write_text(json.dumps(status))
        self.assertTrue(m.pricing(11, path)["pricing.anthropic"])
        self.assertTrue(m.pricing(11, path)["pricing.pending.google"])
        (self.root / "history.json").write_bytes(b"{}")
        self.assertEqual(m.pricing(11, path), {"pricing.snapshot": True})

    def test_invalid_destination(self):
        for url in ["http://host", "https://u:p@host", "https://host/#key", "https://host:0", "https://"]:
            with self.assertRaises(ValueError):
                m.destination(url)

    @unittest.skipUnless(os.getenv("PHASE6_HTTPS_TEST") == "1", "requires loopback HTTPS")
    def test_https_retry_after_restart(self):
        config = self.root / "cert.conf"
        config.write_text("[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\n"
                          "subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n")
        key, cert = self.root / "key", self.root / "cert"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout",
                        key, "-out", cert, "-subj", "/CN=localhost", "-days", "1", "-config", config],
                       check=True, capture_output=True)
        events = []

        class Sink(BaseHTTPRequestHandler):
            def do_POST(self):
                events.append((self.headers["Idempotency-Key"], self.headers["Content-Type"],
                               json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(429 if len(events) == 1 else 204)
                self.send_header("Retry-After", "90")
                self.end_headers()

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Sink)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"https://127.0.0.1:{server.server_port}/private-token"
        trusted = ssl.create_default_context(cafile=cert)
        state = {}
        for i in range(3):
            m.evaluate(state, {"api.live": True}, i)
        event, = state["outbox"]
        with self.assertRaises(ssl.SSLError):
            m.send(url, event)
        def deliver(item):
            return m.send(url, item, trusted)
        m.flush(self.root, state, deliver, 10)
        self.assertEqual(self.reload()["retry_at"], 100)
        m.flush(self.root, self.reload(), deliver, 99)
        self.assertEqual(len(events), 1)
        m.flush(self.root, self.reload(), deliver, 100)
        m.flush(self.root, self.reload(), deliver, 101)
        self.assertEqual(events, [(event["event_id"], "application/json", event)] * 2)
        self.assertNotIn("retry_at", self.reload())
        self.assertNotIn("private-token", self.log.getvalue() + str(self.reload()))

    def test_worker_http_checks_and_metrics(self):
        for name, port in [*m.SERVICES.items(), ("ai-usage-ingest", 8084), ("ai-usage-ingest", 8086)]:
            def reply(host, number, path):
                self.assertEqual(host, name)
                expected = 9090 if name == "api" and path == "/metrics" else port
                self.assertEqual(number, expected)
                return "atoaxis_kafka_dlq_total 3\n" if path == "/metrics" else ""
            with patch.object(m, "get", side_effect=reply):
                _, checks, metrics = m.scrape((name, port))
                self.assertFalse(any(checks.values()))
                self.assertEqual(metrics, {"atoaxis_kafka_dlq_total": 3})
            with patch.object(m, "get", return_value=None):
                _, checks, _ = m.scrape((name, port))
                self.assertTrue(all(checks.values()))

    def test_crash_after_receiver_ack_and_monitor_health(self):
        state = {}
        for i in range(3):
            m.evaluate(state, {"api.ready": True}, i)
        def crash(event):
            raise SystemExit
        with self.assertRaises(SystemExit):
            m.flush(self.root, state, crash, 5)
        self.assertEqual(self.reload()["outbox"], state["outbox"])
        def failed(event):
            raise OSError("private-token")
        m.flush(self.root, self.reload(), failed, 5)
        self.assertNotIn("private-token", self.log.getvalue())
        secret = self.root / "secret"
        secret.write_text("https://example.invalid/private-token")
        with (patch.object(m, "ROOT", self.root), patch.object(m, "SECRET", secret),
              patch.object(m.sys, "argv", ["monitor.py", "--health"]),
              patch.object(m.os, "umask"), patch.object(m.time, "time", return_value=40)):
            self.assertEqual(m.main(), 1)
            m.flush(self.root, self.reload(), lambda _: 0, 40)
            self.assertEqual(m.main(), 0)
            with patch.object(m.time, "time", return_value=123):
                self.assertEqual(m.main(), 1)
