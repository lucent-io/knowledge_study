import unittest

from capacity_research import pages, rollback, timing


class CapacityResearchTest(unittest.TestCase):
    def test_actual_saved_request(self):
        r = timing()
        self.assertAlmostEqual(r["worker_to_first_ms"], 1320.852, places=2)
        self.assertAlmostEqual(r["outside_server_interval_ms"], 2.929, places=2)
        self.assertAlmostEqual(r["mean_gap_ms"], 19.680, places=2)

    def test_shared_full_pages_only(self):
        p = pages([33, 35], 20, 16)
        self.assertEqual((p["kv_bytes_per_token"], p["pages_without_reuse"], p["pages_after_reuse"],
                          p["tail_padding_slots"], p["physical_MiB"]), (147456, 6, 5, 28, 11.25))
        self.assertEqual(pages([33, 35], 15, 16)["pages_after_reuse"], 6)
        self.assertEqual(pages([32, 32, 32], 32, 16)["pages_after_reuse"], 2)
        with self.assertRaises(ValueError):
            pages([15, 16], 17, 16)

    def test_room_for_proportional_traffic_mix(self):
        self.assertAlmostEqual(rollback(2)["max_fraction_of_offered"], 64/120)
        self.assertAlmostEqual(rollback(3)["max_fraction_of_offered"], .8)
        self.assertEqual(rollback(4)["min_warm_for_all"], 4)
        self.assertAlmostEqual(rollback(2, already_committed=24)["max_fraction_of_offered"], 1/3)
        self.assertEqual(rollback(0)["max_fraction_of_offered"], 0)


if __name__ == "__main__":
    unittest.main()
