import unittest
from unittest.mock import patch

import load_test as load


class LoadChecks(unittest.TestCase):
    def test_heartbeat_ack_requires_every_id_in_order(self):
        rows = load.fixture("heartbeat", 0, 1700000000)
        replies = [[{"data": {"id": r["heartbeat_id"]}}, 201] for r in rows]
        for values in ([], replies[:2], replies[::-1], [replies[0]] * 3):
            self.assertFalse(load.ack("heartbeat", rows, 202, dict(status="ok", responses=values)))
        self.assertTrue(load.ack("heartbeat", rows, 202, dict(status="ok", responses=replies)))

    def test_ai_pending_contract(self):
        rows = load.fixture("ai", 0, 1700000000)
        self.assertEqual({r["agent"] for r in rows}, {"codex", "claude-code", "antigravity"})
        data = dict(contract_version=2, processing_state="pending", received=3, accepted=3, duplicates_in_batch=0)
        self.assertTrue(load.ack("ai", rows, 202, data))
        for key, value in [("contract_version", 1), ("processing_state", "stored"),
                           ("received", 2), ("accepted", 1), ("duplicates_in_batch", 1)]:
            self.assertFalse(load.ack("ai", rows, 202, {**data, key: value}))
        for code in (0, 200, 400, 409, 429, 503):
            self.assertFalse(load.ack("ai", rows, code, data))

    def test_equal_counts_do_not_mask_duplicates_or_changed_tokens(self):
        originals = ["a 1", "b 2"]
        load.compare(originals, originals[::-1], "fixture")
        for actual in (["a 1", "a 1"], ["a 2", "b 1"], originals[:1], originals * 2):
            with self.assertRaises(RuntimeError):
                load.compare(originals, actual, "fixture")

    def test_percentiles_nearest_rank(self):
        self.assertEqual(load.percentile(range(100, 0, -1), 95), 95)
        self.assertEqual(load.percentile([7], 99), 7)

    def test_no_remote_docker(self):
        with patch.dict(load.os.environ, {"DOCKER_HOST": "tcp://example.invalid:2375"}), load.ExitStack() as stack:
            with self.assertRaises(RuntimeError):
                load.Lab(stack)

    def test_offsets_must_be_consistent(self):
        self.assertEqual(load.parse_offsets("topic 0 7 9 2", "topic"), (7, 9, 2))
        self.assertEqual(load.parse_offsets("topic 0 - 9 -", "topic"), (None, 9, None))
        for report in ("", "topic 0 7 9 0", "topic 1 5 5 0", "topic 0 5 5 0\ntopic 1 6 6 0"):
            with self.assertRaises(RuntimeError):
                load.parse_offsets(report, "topic")

    def test_partition_watermarks_cannot_cancel_each_other(self):
        rows = "topic 0 12 15 3\ntopic 1 8 11 3"
        self.assertEqual(load.parse_offsets(rows, "topic", 2), (20, 26, 6))
        pending = "topic 0 - 2 -\ntopic 1 8 8 0"
        self.assertEqual(load.parse_offsets(pending, "topic", 2), (None, 10, None))
        for text in ("topic 0 5 6 1", "topic 0 5 6 1\ntopic 0 3 3 0",
                     "topic 0 7 6 0\ntopic 1 3 4 0"):
            with self.assertRaises(RuntimeError):
                load.parse_offsets(text, "topic", 2)

    def test_replayed_ids_use_their_own_credentials(self):
        lab = object.__new__(load.Lab)
        lab.ports = {"SERVER_PORT": "1234"}
        lab.tokens = {"one": "first", "two": "second"}
        rows = load.fixture("ai", 0, 1700000000)
        with patch.object(load, "request", return_value=(503, None)) as send:
            for owner in ("one", "two", "one"):
                lab.hit((owner, "ai", rows))
        self.assertEqual([call.args[3] for call in send.call_args_list], ["first", "second", "first"])
