import os
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(__file__))
import hl_trade  # noqa: E402


class TestHlTrade(unittest.TestCase):
    def positions_empty(self):
        return []

    def test_hip3_coin(self):
        self.assertEqual(hl_trade.hip3_coin("nvda"), "xyz:NVDA")

    def test_resolve_crypto_allowlist(self):
        coin, err = hl_trade.resolve_coin("crypto", "BTC")
        self.assertEqual(coin, "BTC")
        self.assertIsNone(err)
        _, err2 = hl_trade.resolve_coin("crypto", "DOGE")
        self.assertEqual(err2, "crypto_not_allowed")

    def test_dex_for_coin(self):
        self.assertEqual(hl_trade.dex_for_coin("BTC"), "")
        self.assertEqual(hl_trade.dex_for_coin("xyz:NVDA"), "xyz")

    def test_round_perp_price(self):
        self.assertEqual(hl_trade.round_perp_price(1234.56789, 2), 1234.6)

    def test_position_size_risk(self):
        sz = hl_trade.position_size_usd(10_000, 100, 95)
        self.assertAlmostEqual(sz, (10_000 * 0.05) / 5)

    def test_wider_stop_smaller_size(self):
        tight = hl_trade.position_size_usd(10_000, 100, 95)
        wide = hl_trade.position_size_usd(10_000, 100, 85)
        self.assertGreater(tight, wide)

    def test_refuse_spread(self):
        plan = hl_trade.evaluate_trade(
            coin="xyz:NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=101,
            volume_24h_usd=1_000_000,
            positions=self.positions_empty(),
            market_exists=True,
            sz_decimals=2,
            max_leverage_asset=10,
        )
        self.assertFalse(plan["ok"])
        self.assertEqual(plan["reason"], "spread_too_wide")

    def test_refuse_volume_low(self):
        plan = hl_trade.evaluate_trade(
            coin="xyz:NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=50_000,
            positions=self.positions_empty(),
            market_exists=True,
            sz_decimals=2,
            max_leverage_asset=10,
        )
        self.assertEqual(plan["reason"], "volume_too_low")

    def test_refuse_volume_unavailable(self):
        plan = hl_trade.evaluate_trade(
            coin="BTC",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=None,
            positions=self.positions_empty(),
            market_exists=True,
            sz_decimals=4,
            max_leverage_asset=10,
        )
        self.assertEqual(plan["reason"], "volume_unavailable")

    def test_refuse_open_position(self):
        positions = [{"coin": "xyz:NVDA", "szi": "1", "dex": "xyz"}]
        plan = hl_trade.evaluate_trade(
            coin="xyz:NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            positions=positions,
            market_exists=True,
            sz_decimals=2,
            max_leverage_asset=10,
        )
        self.assertEqual(plan["reason"], "position_already_open")

    def test_max_positions_both_dexes(self):
        positions = [{"coin": f"xyz:X{i}", "szi": "1", "dex": "xyz"} for i in range(9)]
        positions.append({"coin": "BTC", "szi": "1", "dex": "main"})
        plan = hl_trade.evaluate_trade(
            coin="xyz:NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            positions=positions,
            market_exists=True,
            sz_decimals=2,
            max_leverage_asset=10,
        )
        self.assertEqual(plan["reason"], "max_open_positions")

    def test_notional_below_min(self):
        plan = hl_trade.evaluate_trade(
            coin="BTC",
            side="long",
            stop=99.99,
            target=120,
            account_value=0.5,
            bid=100,
            ask=100.01,
            volume_24h_usd=200_000,
            positions=self.positions_empty(),
            market_exists=True,
            sz_decimals=4,
            max_leverage_asset=10,
        )
        self.assertEqual(plan["reason"], "notional_below_min")

    def test_long_plan_ok(self):
        plan = hl_trade.evaluate_trade(
            coin="xyz:NVDA",
            side="long",
            stop=90,
            target=120,
            account_value=10_000,
            bid=100,
            ask=100.2,
            volume_24h_usd=200_000,
            positions=self.positions_empty(),
            market_exists=True,
            sz_decimals=2,
            max_leverage_asset=10,
        )
        self.assertTrue(plan["ok"])
        self.assertEqual(plan["max_leverage"], 5)

    def test_parse_ioc_fill(self):
        resp = {
            "status": "ok",
            "response": {"data": {"statuses": [{"filled": {"totalSz": "2.5", "avgPx": "100.2"}}]}},
        }
        sz, px, err = hl_trade.parse_ioc_fill(resp)
        self.assertAlmostEqual(sz, 2.5)
        self.assertAlmostEqual(px, 100.2)
        self.assertIsNone(err)

    def test_parse_ioc_no_fill(self):
        sz, _, err = hl_trade.parse_ioc_fill({"status": "ok", "response": {"data": {"statuses": []}}})
        self.assertEqual(sz, 0.0)
        self.assertEqual(err, "no_fill")

    def test_execute_no_fill(self):
        plan = {
            "ok": True,
            "coin": "xyz:NVDA",
            "side": "long",
            "size": 1.0,
            "entry_limit": 100.0,
            "stop": 90.0,
            "target": 120.0,
            "max_leverage": 5,
            "sz_decimals": 2,
            "account_value": 10_000,
        }
        ex = MagicMock()
        ex.update_leverage.return_value = {"status": "ok"}
        ex.order.return_value = {"status": "ok", "response": {"data": {"statuses": []}}}
        out = hl_trade.execute_trade(plan, dry_run=False, exchange=ex)
        self.assertEqual(out["reason"], "no_fill")
        self.assertEqual(ex.order.call_count, 1)

    def test_execute_stop_failed_closes(self):
        plan = {
            "ok": True,
            "coin": "BTC",
            "side": "long",
            "size": 1.0,
            "entry_limit": 100.0,
            "stop": 90.0,
            "target": 120.0,
            "max_leverage": 5,
            "sz_decimals": 4,
            "account_value": 10_000,
        }
        ex = MagicMock()
        ex.update_leverage.return_value = {"status": "ok"}
        ex.order.side_effect = [
            {"status": "ok", "response": {"data": {"statuses": [{"filled": {"totalSz": "1", "avgPx": "100"}}]}}},
            {"status": "ok", "response": {"data": {"statuses": [{"error": "bad stop"}]}}},
        ]
        ex.market_close.return_value = {"status": "ok"}
        out = hl_trade.execute_trade(plan, dry_run=False, exchange=ex)
        self.assertEqual(out["reason"], "stop_failed")
        ex.market_close.assert_called_once()

    def test_fetch_market_context_xyz(self):
        info = MagicMock()
        info.post.return_value = [
            {"universe": [{"name": "xyz:NVDA", "szDecimals": 2, "maxLeverage": 10}]},
            [{"dayNtlVlm": "150000.5"}],
        ]
        info.l2_snapshot.return_value = {"levels": [[{"px": "100"}], [{"px": "100.2"}]]}
        exists, bid, ask, vol, asset = hl_trade.fetch_market_context(info, "xyz:NVDA")
        self.assertTrue(exists)
        self.assertAlmostEqual(vol, 150000.5)
        info.post.assert_called_with("/info", {"type": "metaAndAssetCtxs", "dex": "xyz"})

    def test_fetch_market_context_main(self):
        info = MagicMock()
        info.post.return_value = [
            {"universe": [{"name": "BTC", "szDecimals": 4, "maxLeverage": 50}]},
            [{"dayNtlVlm": "5000000"}],
        ]
        info.l2_snapshot.return_value = {"levels": [[{"px": "90000"}], [{"px": "90010"}]]}
        exists, _, _, vol, _ = hl_trade.fetch_market_context(info, "BTC")
        self.assertTrue(exists)
        self.assertAlmostEqual(vol, 5000000)
        info.post.assert_called_with("/info", {"type": "metaAndAssetCtxs", "dex": ""})

    def test_main_requires_account(self):
        env = os.environ.copy()
        env.pop("HL_ACCOUNT_ADDRESS", None)
        with patch.dict(os.environ, env, clear=True):
            rc = hl_trade.main(
                ["--market", "stock", "--ticker", "NVDA", "--side", "long", "--stop", "90", "--target", "120", "--dry-run"]
            )
        self.assertEqual(rc, 1)

    def test_unified_account_value_spot_only(self):
        info = MagicMock()
        info.user_state.side_effect = [
            {"marginSummary": {"accountValue": "0"}, "assetPositions": []},
            {"marginSummary": {"accountValue": "0"}, "assetPositions": []},
        ]
        info.spot_user_state.return_value = {"balances": [{"coin": "USDC", "total": "25000"}]}
        info.query_user_abstraction_state.return_value = "unifiedAccount"
        pack = hl_trade.compute_account_value(info, "0xabc")
        self.assertEqual(pack["accountValue"], 25000)
        self.assertEqual(pack["breakdown"]["method"], "unified_spot")

    def test_unified_account_value_no_double_count_with_open_perp(self):
        """Regression: spot USDC total already includes perp margin/upnl; do not add perp accountValue."""
        info = MagicMock()
        info.user_state.side_effect = [
            {
                "marginSummary": {"accountValue": "110.20"},
                "assetPositions": [
                    {"position": {"coin": "ETH", "szi": "0.1", "unrealizedPnl": "1.5"}},
                    {"position": {"coin": "BTC", "szi": "-0.01", "unrealizedPnl": "-0.2"}},
                ],
            },
            {"marginSummary": {"accountValue": "0"}, "assetPositions": []},
        ]
        info.spot_user_state.return_value = {
            "balances": [{"coin": "USDC", "total": "283.13", "hold": "110.18"}]
        }
        info.query_user_abstraction_state.return_value = "unifiedAccount"
        pack = hl_trade.compute_account_value(info, "0xabc")
        self.assertAlmostEqual(pack["accountValue"], 283.13, places=2)
        self.assertEqual(pack["breakdown"]["method"], "unified_spot")
        self.assertAlmostEqual(pack["breakdown"]["perpTotal"], 110.20, places=2)
        self.assertAlmostEqual(pack["breakdown"]["spotUsdcTotal"], 283.13, places=2)
        wrong = pack["breakdown"]["perpTotal"] + pack["breakdown"]["spotUsdcTotal"]
        self.assertGreater(wrong, pack["accountValue"] + 50)

    def test_unified_account_value_drives_risk_cap(self):
        account_value = 283.13
        entry, stop, size = 100.0, 95.0, 1.0
        risk = hl_trade.risk_usd_at_fill(account_value, entry, stop, size)
        risk_cap = account_value * hl_trade.RISK_PCT * hl_trade.RISK_OVERSHOOT_MULT
        inflated_cap = (account_value + 110.20) * hl_trade.RISK_PCT * hl_trade.RISK_OVERSHOOT_MULT
        self.assertLess(risk_cap, inflated_cap)
        self.assertLess(risk, risk_cap + 1)
        sz_unified = hl_trade.position_size_usd(account_value, entry, stop)
        sz_inflated = hl_trade.position_size_usd(account_value + 110.20, entry, stop)
        self.assertLess(sz_unified, sz_inflated)

    def test_perp_only_when_not_unified(self):
        info = MagicMock()
        info.user_state.side_effect = [
            {"marginSummary": {"accountValue": "8000"}, "assetPositions": []},
            {"marginSummary": {"accountValue": "1000"}, "assetPositions": []},
        ]
        info.spot_user_state.return_value = {"balances": [{"coin": "USDC", "total": "5000"}]}
        info.query_user_abstraction_state.return_value = "disabled"
        pack = hl_trade.compute_account_value(info, "0xabc")
        self.assertEqual(pack["accountValue"], 9000)
        self.assertEqual(pack["breakdown"]["method"], "perp_only")

    def test_account_summary_json(self):
        info = MagicMock()

        def user_state(_addr, dex):
            if dex == hl_trade.HIP3_DEX:
                return {
                    "marginSummary": {"accountValue": "0"},
                    "assetPositions": [{"position": {"coin": "xyz:NVDA", "szi": "1", "entryPx": "100", "unrealizedPnl": "2"}}],
                }
            return {"marginSummary": {"accountValue": "0"}, "assetPositions": []}

        info.user_state.side_effect = user_state
        info.spot_user_state.return_value = {"balances": [{"coin": "USDC", "total": "10000"}]}
        info.query_user_abstraction_state.return_value = "unifiedAccount"
        info.frontend_open_orders.return_value = [
            {"coin": "xyz:NVDA", "isTrigger": True, "triggerPx": "90", "sz": "1", "side": "A", "orderType": "Stop Market"}
        ]
        out = hl_trade.build_account_summary(info, "0xabc")
        self.assertEqual(out["accountValue"], 10000)
        self.assertIn("accountValueBreakdown", out)
        self.assertEqual(out["spot"]["usdcTotal"], 10000)
        self.assertEqual(len(out["openPositions"]), 1)
        self.assertEqual(len(out["restingTriggerOrders"]), 2)


if __name__ == "__main__":
    unittest.main()