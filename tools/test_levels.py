import os
import sys
import unittest
from unittest.mock import MagicMock

sys.path.insert(0, os.path.dirname(__file__))
import levels  # noqa: E402


def make_h4(n=40, base=100.0):
    rows = []
    for i in range(n):
        rows.append({"t": i, "o": base, "h": base + 2, "l": base - 2, "c": base + 0.1})
        base += 0.2
    return rows


class TestLevels(unittest.TestCase):
    def test_build_levels_crypto(self):
        info = MagicMock()
        info.candles_snapshot.return_value = make_h4(80)
        out = levels.build_levels(info, "crypto", "BTC", "long")
        self.assertTrue(out["ok"])
        self.assertEqual(out["coin"], "BTC")
        self.assertIn("suggested_stop", out)


if __name__ == "__main__":
    unittest.main()