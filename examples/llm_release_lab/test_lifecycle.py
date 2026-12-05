import unittest
from copy import deepcopy
from dataclasses import replace

import lifecycle as lab


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        cfg = {"template": "rule-v1", "separator": "｜"}
        self.a = lab.release({"include_date": False}, cfg)
        self.b = lab.release({"include_date": True}, cfg)
        self.h = lab.dataset("holdout-v2", lab.HOLDOUT)

    def gate(self, ms=45, b_rows=None):
        return lab.evaluate(self.a, self.b, lab.HOLDOUT, lab.RUBRIC,
                            lab.batch(self.a, lab.HOLDOUT, 40), b_rows if b_rows is not None
                            else lab.batch(self.b, lab.HOLDOUT, ms))

    def test_early_blocks_never_route_to_candidate(self):
        for mode, outcome in (("leak", "BLOCKED_DATA"), ("incomplete", "BLOCKED_CHECKPOINT"),
                              ("stale-gate", "BLOCKED_GATE"), ("wrong-evidence", "REPAIR_RETRIEVAL")):
            with self.subTest(mode=mode):
                r = lab.run(mode)
                self.assertEqual((r["outcome"], r["route"]), (outcome, "A"))
                self.assertNotIn("observe", [e["stage"] for e in r["events"]])
                self.assertTrue(r["holdout_unchanged"])

    def test_an_alias_or_a_translated_question_does_not_hide_a_leak(self):
        for rows in (lab.TRAIN + (replace(lab.HOLDOUT[0], id="another-id"),),
                     lab.TRAIN + (replace(lab.CASE, id="translated-17"),)):
            with self.assertRaises(ValueError):
                lab.validate_splits(rows, lab.HOLDOUT)

    def test_checkpoint_and_supervised_signal_flow_into_export(self):
        job = {"id": "run-17", "training": lab.dataset("data-v3", lab.TRAIN)}
        m, shards = lab.make_checkpoint(job, lab.TRAIN)
        self.assertTrue(lab.recover(m, shards, job)["include_date"])
        stripped = [replace(e, expected=e.expected.split("｜")[0]) for e in lab.TRAIN]
        other = {**job, "training": lab.dataset("data-modified", stripped)}
        m2, s2 = lab.make_checkpoint(other, stripped)
        self.assertFalse(lab.recover(m2, s2, other)["include_date"])
        for victim, damaged in ((job, {**shards, "adapter": s2["adapter"]}), (other, shards),
                                (job, {"adapter": shards["adapter"]})):
            with self.assertRaises(ValueError):
                lab.recover(m, damaged, victim)

    def test_paired_quality_deadline_and_identity_are_all_checked(self):
        green = self.gate()
        self.assertEqual((green["a_good"], green["b_good"], green["wins"]), (2, 4, ["h1", "h2"]))
        self.assertTrue(lab.admits(green, self.a, self.b, self.h, lab.RUBRIC))
        obs = lab.batch(self.b, lab.HOLDOUT, 45)
        obs["h1"]["ms"] = None
        red = self.gate(b_rows=obs)
        self.assertEqual(red["b_good"], 3)
        self.assertEqual(red["critical_bad"], ["h1"])
        self.assertFalse(lab.admits(red, self.a, self.b, self.h, lab.RUBRIC))
        obs["h1"]["actual"] = lab.digest(self.a)
        with self.assertRaises(ValueError):
            self.gate(b_rows=obs)
        del obs["h1"]
        with self.assertRaises(ValueError):
            self.gate(b_rows=obs)
        self.assertFalse(self.gate(ms=101)["allow"])

    def test_gate_cannot_be_reused_after_mutating_any_binding(self):
        ok = self.gate()
        changed = deepcopy(self.b)
        changed["config"]["template"] = "rule-v2"
        for a, b, h, rules in ((self.a, changed, self.h, lab.RUBRIC),
                              (changed, self.b, self.h, lab.RUBRIC),
                              (self.a, self.b, {**self.h, "digest": "different"}, lab.RUBRIC),
                              (self.a, self.b, self.h, {**lab.RUBRIC, "deadline_ms": 200})):
            self.assertFalse(lab.admits(ok, a, b, h, rules))

    def test_declaring_a_dataset_is_not_evidence_of_reading_it(self):
        job = {"id": "run-17", "training": lab.dataset("data-v3", lab.TRAIN)}
        edited = (replace(lab.TRAIN[0], expected="edited under the same id"),) + lab.TRAIN[1:]
        with self.assertRaisesRegex(ValueError, "actual training rows"):
            lab.make_checkpoint(job, edited)

    def test_the_snapshot_used_to_answer_is_part_of_the_gate_identity(self):
        previous = self.gate()
        updated = dict(lab.FACTS, returns=("可退", "06-30"))
        b2 = lab.release(self.b["adapter"], self.b["config"], updated)
        updated["returns"] = ("可退", "99-99")  # external dictionary cannot mutate the frozen copy
        self.assertEqual(lab.predict(b2, "returns", True), "可退｜06-30")
        self.assertEqual(lab.predict(self.b, "returns", True), "可退｜05-01")
        self.assertFalse(lab.admits(previous, self.a, b2, self.h, lab.RUBRIC))

    def test_thin_good_or_single_slice_window_cannot_promote(self):
        thin = lab.run("thin")
        self.assertEqual((thin["outcome"], thin["route"]), ("CONTINUE_CANARY", "CANARY"))
        pos = [e for e in thin["events"] if e["stage"] == "observe"]
        self.assertEqual([e["decision"] for e in pos], ["INSUFFICIENT"])
        same_slice = [replace(lab.CASE, id=str(i)) for i in range(4)]
        checked = lab.inspect_window(same_slice, lab.batch(self.b, same_slice, 45), self.b, lab.RUBRIC)
        self.assertEqual(lab.window_status(same_slice, checked)[0], "INSUFFICIENT")
        good = lab.run("pass")
        self.assertEqual((good["outcome"], good["route"]), ("SIMULATED_PROMOTION", "B"))
        evidence = [e for e in good["events"] if e["stage"] == "observe"]
        self.assertEqual([e["decision"] for e in evidence], ["INSUFFICIENT", "MATURE", "MATURE"])
        for event in evidence[1:]:
            row = event["evidence"]
            self.assertEqual((row["routed_a"], row["routed_b"]), (36, 4))
            self.assertEqual(row["b_slices"], {"asks_date": 2, "no_date": 2})

    def test_canary_recovery_records_real_binding_and_isolates_feedback(self):
        r = lab.run("rollback")
        audit = {e["stage"]: e["evidence"] for e in r["events"]}
        self.assertEqual((r["outcome"], r["route"]), ("ROLLED_BACK", "A"))
        self.assertEqual(audit["observe"]["b_window"]["critical_bad"], ["live-0"])
        self.assertEqual((audit["route"]["b_inflight"], audit["drain"]["b_inflight"]), (1, 0))
        self.assertEqual(audit["drain"]["last_finished_on"], audit["export"]["candidate"])
        self.assertNotEqual(audit["route"]["new_target"], audit["drain"]["last_finished_on"])
        self.assertEqual((r["feedback"]["case"], r["feedback"]["ms"]), ("live-0", 140))
        self.assertTrue(r["holdout_unchanged"])


if __name__ == "__main__":
    unittest.main()
