import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import hl_trade  # noqa: E402


class TestHlTrade(unittest.TestCase):
    def base_state(self):
        return {"assetPositions": [], "marginSummary": {"accountValue": "10000"}}

    def test_hip3_coin(self):
        self.assertEqual(hl_trade.hip3_coin("nvda"), "xyz:NVDA")

    def test_position_size_risk(self):
        sz = hl_trade.position_size_usd(10_000, 100, 95)
        self.assertAlmostEqual(sz, (10_000 * 0.02) / 5)

    def test_refuse_spread(self):
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=101,
            volume_24h_usd=1_000_000,
            user_state=self.base_state(),
            market_exists=True,
        )
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["reason"], "spread_too_wide")

    def test_refuse_volume(self):
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=50_000,
            user_state=self.base_state(),
            market_exists=True,
        )
        self.assertEqual(plan["reason"], "volume_too_low")

    def test_refuse_open_position(self):
        st = {
            "assetPositions": [{"position": {"coin": "xyz:NVDA", "szi": "1"}}],
            "marginSummary": {"accountValue": "10000"},
        }
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            user_state=st,
            market_exists=True,
        )
        self.assertEqual(plan["reason"], "position_already_open")

    def test_refuse_max_positions(self):
        positions = [{"position": {"coin": f"xyz:X{i}", "szi": "1"}} for i in range(3)]
        st = {"assetPositions": positions, "marginSummary": {"accountValue": "10000"}}
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            user_state=st,
            market_exists=True,
        )
        self.assertEqual(plan["reason"], "max_open_positions")

    def test_long_plan_ok(self):
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            user_state=self.base_state(),
            market_exists=True,
        )
        self.assertTrue(plan["ok"])
        self.assertLess(plan["entry_limit"], plan["target"])
        self.assertGreater(plan["entry_limit"], plan["stop"])
        self.assertLessEqual(plan["notional_usd"], 10_000 * hl_trade.MAX_LEVERAGE)

    def test_dry_run_no_sdk_orders(self):
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            user_state=self.base_state(),
            market_exists=True,
        )
        out = hl_trade.execute_trade(plan, dry_run=True)
        self.assertTrue(out.get("dry_run"))
        self.assertFalse(out.get("placed"))

    def test_missing_market(self):
        plan = hl_trade.evaluate_trade(
            ticker="NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            user_state=self.base_state(),
            market_exists=False,
        )
        self.assertEqual(plan["reason"], "market_not_found")


if __name__ == "__main__":
    unittest.main()