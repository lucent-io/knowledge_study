import copy
import json
import unittest

from release_research import SAMPLE, full_fingerprint, identity, replay


class EvidenceProbeTest(unittest.TestCase):
    def setUp(self):
        self.s = json.loads(SAMPLE.read_text())

    def test_both_runs(self):
        for run in self.s["runs"].values():
            for row in run["requests"]:
                identity(self.s["releases"], row)
                r = replay(row, run["config"]["rps"])
                self.assertAlmostEqual(r["completion_from_due_ms"], r["client_lag_ms"] + row["latency_ms"], places=4)

    def test_false_release(self):
        row = copy.copy(self.s["runs"]["burst"]["requests"][0])
        row["release"] = "A" if row["release"] == "B" else "B"
        with self.assertRaises(ValueError):
            identity(self.s["releases"], row)

    def test_same_fields_in_different_order(self):
        a = self.s["releases"]["A"]
        self.assertEqual(full_fingerprint(dict(reversed(list(a.items())))), a["fingerprint"])
        self.assertNotEqual(full_fingerprint(dict(a, max_output_tokens=127)), a["fingerprint"])

    def test_corrupt_intervals_or_confused_clocks(self):
        row = self.s["runs"]["burst"]["requests"][11]
        for bad in (dict(row, itl_ms=[]), dict(row, dispatch_lag_ms=row["queue_ms"])):
            with self.assertRaises(ValueError):
                replay(bad, 4)
