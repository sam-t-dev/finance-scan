import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import swing_levels  # noqa: E402


class TestSwingLevels(unittest.TestCase):
    def test_pivot_low_detected(self):
        lows = [10, 9, 8, 7, 8, 9, 10, 9, 8, 7, 6, 7, 8, 9]
        # index 10 value 6 with lookback 3: indices 7-13, 6 is min
        self.assertTrue(swing_levels.is_pivot_low(lows, 10, 3))
        self.assertEqual(swing_levels.latest_pivot_low(lows), 6.0)

    def test_long_stop_below_swing(self):
        entry = 100.0
        atr = 2.0
        stop, target, basis, sup, res = swing_levels.stops_from_swings(
            side="long", entry=entry, atr=atr, swing_low=95.0, swing_high=110.0
        )
        self.assertEqual(basis, "swing")
        self.assertAlmostEqual(stop, 95.0 - 0.3 * 2.0)
        self.assertAlmostEqual(target, entry + 2 * (entry - stop))

    def test_structure_stop_band(self):
        entry, atr = 100.0, 2.0
        self.assertTrue(swing_levels.structure_stop_rule(entry, 98.5, atr))
        self.assertFalse(swing_levels.structure_stop_rule(entry, 99.9, atr))


if __name__ == "__main__":
    unittest.main()