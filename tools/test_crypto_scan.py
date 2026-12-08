import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import crypto_scan  # noqa: E402


def synth_daily_uptrend(n: int = 80, start: float = 50.0) -> list:
    rows = []
    p = start
    for i in range(n):
        p += 0.4 + (i / max(1, n - 1)) * 2.5
        rows.append({"t": i, "o": p - 0.2, "h": p + 1.2, "l": p - 1.0, "c": p})
    return rows


def synth_h4_pullback_long(n: int = 80) -> list:
    rows = []
    p = 200.0
    for i in range(n):
        if i == n - 1:
            low = p - 3
            close = p + 0.5
            high = p + 1
        else:
            low = p - 0.5
            close = p
            high = p + 0.8
        rows.append({"t": i, "o": close, "h": high, "l": low, "c": close})
        p += 0.4
    return rows


class TestCryptoScan(unittest.TestCase):
    def test_score_all_rules_long_mocked(self):
        daily = synth_daily_uptrend()
        h4 = synth_h4_pullback_long()
        out = crypto_scan.score_coin(daily, h4)
        self.assertTrue(out["rules"]["daily_trend"], out)
        self.assertEqual(out["direction"], "long")
        self.assertTrue(out["rules"]["signal"])
        self.assertTrue(out["rules"]["structure_stop"])
        self.assertTrue(out["rules"]["rr"])
        self.assertEqual(out["confidence"], 100)
        self.assertTrue(out["all_pass"])

    def test_run_scan_mocked_info(self):
        daily = synth_daily_uptrend()
        h4 = synth_h4_pullback_long()

        class FakeInfo:
            def candles_snapshot(self, coin, interval, start, end):
                return daily if interval == "1d" else h4

        rows = crypto_scan.run_scan(FakeInfo(), ["BTC"])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["coin"], "BTC")
        self.assertIn("confidence", rows[0])

    def test_confidence_partial(self):
        daily = [{"t": i, "o": 100, "h": 101, "l": 99, "c": 100} for i in range(60)]
        h4 = [{"t": i, "o": 100, "h": 101, "l": 99, "c": 100} for i in range(60)]
        out = crypto_scan.score_coin(daily, h4)
        self.assertLess(out["confidence"], 100)
        self.assertFalse(out["all_pass"])


if __name__ == "__main__":
    unittest.main()