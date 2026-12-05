from fractions import Fraction
import unittest
from online_window import bounds, compare, make_window


class RolloutWindowTest(unittest.TestCase):
    def test_hidden_labels_are_unknown_not_failures_or_successes(self):
        b = compare(make_window(), 5)["B"]
        self.assertEqual(b[:3], (Fraction(58, 90), Fraction(70, 90), 12))

    def test_direction_reverses_at_common_mix(self):
        r = compare(make_window(), 15)
        self.assertLess(r["A"][0], r["B"][0])
        self.assertEqual((r["A"][3], r["B"][3]), (Fraction(8, 10), Fraction(7, 10)))
        for v in r.values():
            self.assertEqual((v[0], v[3], v[2]), (v[1], v[4], 0))

    def test_invalid_denominator(self):
        one = make_window()[0]
        for bad in ([], [one, one]):
            with self.assertRaises(ValueError):
                bounds(bad, 5)
