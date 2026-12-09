import os
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(__file__))
import hl_trade  # noqa: E402


def _sl_order(coin: str, side: str, *, tpsl=None) -> dict:
    o = {
        "coin": coin,
        "side": side,
        "sz": "1",
        "reduceOnly": True,
        "orderType": "Stop Market",
        "isTrigger": True,
        "triggerPx": "90",
    }
    if tpsl is not None:
        o["tpsl"] = tpsl
    return o


def _live_sl_order(coin: str, side: str, trigger_px: str, oid: int) -> dict:
    """Mirror Hyperliquid frontendOpenOrders payloads (tpsl omitted / null)."""
    return {
        "coin": coin,
        "side": side,
        "sz": "0.5",
        "reduceOnly": True,
        "orderType": "Stop Market",
        "tpsl": None,
        "isTrigger": True,
        "triggerPx": trigger_px,
        "oid": oid,
    }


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

    def test_action_log_no_secrets(self):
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
        ex.order.return_value = {
            "status": "ok",
            "response": {"data": {"statuses": [{"filled": {"totalSz": "1", "avgPx": "100"}}]}},
        }
        secret = "deadbeef_secret_key_material"
        with tempfile.TemporaryDirectory() as tmp:
            log_file = os.path.join(tmp, "actions.log")
            with patch.dict(os.environ, {"HL_ACTION_LOG": log_file, "HL_MAINNET_API_WALLET_KEY": secret}, clear=False):
                hl_trade.execute_trade(plan, dry_run=False, exchange=ex, log_path=log_file)
            with open(log_file, encoding="utf-8") as fh:
                blob = fh.read()
            self.assertIn("update_leverage", blob)
            self.assertNotIn(secret, blob)

    def test_stop_valid_for_mark(self):
        self.assertTrue(hl_trade.stop_valid_for_mark("long", 90, 100))
        self.assertFalse(hl_trade.stop_valid_for_mark("long", 110, 100))
        self.assertTrue(hl_trade.stop_valid_for_mark("short", 110, 100))
        self.assertFalse(hl_trade.stop_valid_for_mark("short", 90, 100))

    def test_resting_sl_order_classify_tpsl_none(self):
        sl = _live_sl_order("BTC", "A", "90000", 1)
        self.assertTrue(hl_trade.is_resting_sl_order(sl, "BTC", "A"))
        tp = {
            "coin": "BTC",
            "side": "A",
            "reduceOnly": True,
            "orderType": "Take Profit Market",
            "tpsl": None,
            "isTrigger": True,
        }
        self.assertFalse(hl_trade.is_resting_sl_order(tp, "BTC", "A"))
        self.assertTrue(hl_trade.is_take_profit_market_order(tp))

    def test_account_summary_trigger_role_without_tpsl(self):
        info = MagicMock()
        info.user_state.return_value = {"marginSummary": {"accountValue": "0"}, "assetPositions": []}
        info.spot_user_state.return_value = {"balances": []}
        info.query_user_abstraction_state.return_value = "disabled"
        info.frontend_open_orders.return_value = [
            _live_sl_order("ETH", "B", "3200", 99),
            {
                "coin": "SOL",
                "side": "B",
                "reduceOnly": True,
                "orderType": "Take Profit Market",
                "tpsl": None,
                "isTrigger": True,
                "triggerPx": "250",
                "oid": 100,
            },
        ]
        out = hl_trade.build_account_summary(info, "0xabc")
        roles = [t["role"] for t in out["restingTriggerOrders"]]
        self.assertIn("sl", roles)
        self.assertIn("tp", roles)


class TestRestoreStops(unittest.TestCase):
    def _info_long_nvda(self, *, with_sl: bool = False):
        info = MagicMock()

        def user_state(_addr, dex):
            if dex == hl_trade.HIP3_DEX:
                return {
                    "assetPositions": [
                        {"position": {"coin": "xyz:NVDA", "szi": "2", "entryPx": "100"}},
                    ],
                }
            return {"assetPositions": []}

        info.user_state.side_effect = user_state
        orders = [_sl_order("xyz:NVDA", "A")] if with_sl else []
        info.frontend_open_orders.return_value = orders
        info.post.return_value = [
            {"universe": [{"name": "xyz:NVDA", "szDecimals": 2, "maxLeverage": 10}]},
            [{"markPx": "100"}],
        ]
        return info

    def test_restore_missing_sl(self):
        info = self._info_long_nvda(with_sl=False)
        journal = [
            {
                "id": 7,
                "status": "open",
                "market": "stock",
                "ticker": "NVDA",
                "side": "long",
                "stop": 88,
                "notes": "orig",
            }
        ]
        ex = MagicMock()
        ex.order.return_value = {
            "status": "ok",
            "response": {"data": {"statuses": [{"resting": {"oid": 4242}}]}},
        }
        patches = []

        def patcher(trade_id, body):
            patches.append((trade_id, body))
            return 200, {"trade": {}}

        with tempfile.TemporaryDirectory() as tmp:
            log_file = os.path.join(tmp, "actions.log")
            out = hl_trade.restore_stops(
                info,
                "0xabc",
                dry_run=False,
                exchange=ex,
                journal_trades=journal,
                journal_patcher=patcher,
                log_path=log_file,
            )
        self.assertEqual(out["checked"], ["xyz:NVDA"])
        self.assertEqual(len(out["restored"]), 1)
        self.assertEqual(out["restored"][0]["coin"], "xyz:NVDA")
        self.assertEqual(out["restored"][0]["oid"], 4242)
        self.assertEqual(out["refused"], [])
        ex.order.assert_called_once()
        self.assertTrue(ex.order.call_args.kwargs.get("reduce_only"))
        self.assertEqual(patches[0][0], 7)
        self.assertIn("SL restored", patches[0][1]["notes"])
        self.assertEqual(patches[0][1]["sl_oid"], "4242")

    def test_skips_when_sl_exists(self):
        info = self._info_long_nvda(with_sl=True)
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=False,
            exchange=ex,
            journal_trades=[],
        )
        self.assertEqual(out["checked"], ["xyz:NVDA"])
        self.assertEqual(out["restored"], [])
        ex.order.assert_not_called()

    def test_skips_when_sl_exists_tpsl_none(self):
        info = self._info_long_nvda(with_sl=False)
        info.frontend_open_orders.return_value = [_live_sl_order("xyz:NVDA", "A", "88", 1)]
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=False,
            exchange=ex,
            journal_trades=[
                {
                    "id": 1,
                    "status": "open",
                    "market": "stock",
                    "ticker": "NVDA",
                    "side": "long",
                    "stop": 88,
                }
            ],
        )
        self.assertEqual(out["restored"], [])
        ex.order.assert_not_called()

    def test_duplicate_resting_sl_counts_as_has_sl(self):
        info = MagicMock()

        def user_state(_addr, dex):
            if dex == hl_trade.MAIN_DEX:
                return {
                    "assetPositions": [{"position": {"coin": "BTC", "szi": "-1", "entryPx": "100000"}}],
                }
            return {"assetPositions": []}

        info.user_state.side_effect = user_state
        info.frontend_open_orders.return_value = [
            _live_sl_order("BTC", "B", "105000", 1),
            _live_sl_order("BTC", "B", "104000", 2),
        ]
        self.assertTrue(hl_trade.has_resting_sl(info, "0xabc", "BTC", "", -1.0))
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=False,
            exchange=ex,
            journal_trades=[{"id": 1, "status": "open", "market": "crypto", "ticker": "BTC", "side": "short", "stop": 105000}],
        )
        self.assertEqual(out["restored"], [])
        ex.order.assert_not_called()

    def test_refuses_invalid_stop(self):
        info = self._info_long_nvda(with_sl=False)
        journal = [
            {
                "id": 1,
                "status": "open",
                "market": "stock",
                "ticker": "NVDA",
                "side": "long",
                "stop": 105,
                "notes": "",
            }
        ]
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=False,
            exchange=ex,
            journal_trades=journal,
        )
        self.assertEqual(out["restored"], [])
        self.assertEqual(out["refused"][0]["reason"], "no_valid_journal_stop")
        ex.order.assert_not_called()

    def test_refuses_missing_journal(self):
        info = self._info_long_nvda(with_sl=False)
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=False,
            exchange=ex,
            journal_trades=[],
        )
        self.assertEqual(out["refused"][0]["reason"], "no_valid_journal_stop")

    def test_dry_run_places_nothing(self):
        info = self._info_long_nvda(with_sl=False)
        journal = [
            {
                "id": 2,
                "status": "open",
                "market": "stock",
                "ticker": "NVDA",
                "side": "long",
                "stop": 88,
            }
        ]
        ex = MagicMock()
        out = hl_trade.restore_stops(
            info,
            "0xabc",
            dry_run=True,
            exchange=ex,
            journal_trades=journal,
        )
        self.assertEqual(out["checked"], ["xyz:NVDA"])
        self.assertEqual(out["restored"], [])
        ex.order.assert_not_called()


if __name__ == "__main__":
    unittest.main()