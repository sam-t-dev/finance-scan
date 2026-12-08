#!/usr/bin/env python3
"""Hyperliquid MAINNET trade helper (main-dex crypto + HIP-3 xyz stocks)."""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

RISK_PCT = 0.05
RISK_OVERSHOOT_MULT = 1.25
MAX_LEVERAGE = 5
MAX_OPEN_POSITIONS = 10
MAX_SPREAD_PCT = 0.005
MIN_VOLUME_USD = 100_000
MIN_NOTIONAL_USD = 10
ENTRY_SLIP_PCT = 0.01
HIP3_PREFIX = "xyz:"
HIP3_DEX = "xyz"
MAIN_DEX = ""
PERP_DEXS = [MAIN_DEX, HIP3_DEX]
CRYPTO_ALLOWLIST = ("BTC", "ETH", "SOL")


def hip3_coin(ticker: str) -> str:
    sym = ticker.strip().upper()
    if not sym or not sym.replace("-", "").isalnum():
        raise ValueError("invalid ticker")
    return f"{HIP3_PREFIX}{sym}"


def resolve_coin(market: str, ticker: str) -> Tuple[Optional[str], Optional[str]]:
    m = (market or "stock").strip().lower()
    sym = (ticker or "").strip().upper()
    if m == "stock":
        if not sym:
            return None, "invalid_ticker"
        return hip3_coin(sym), None
    if m == "crypto":
        if sym not in CRYPTO_ALLOWLIST:
            return None, "crypto_not_allowed"
        return sym, None
    return None, "invalid_market"


def dex_for_coin(coin: str) -> str:
    return HIP3_DEX if str(coin).startswith(HIP3_PREFIX) else MAIN_DEX


def spread_pct(bid: float, ask: float) -> Optional[float]:
    if bid <= 0 or ask <= 0 or ask < bid:
        return None
    mid = (bid + ask) / 2.0
    if mid <= 0:
        return None
    return (ask - bid) / mid


def round_perp_price(px: float, sz_decimals: int) -> float:
    decimals = max(0, 6 - int(sz_decimals))
    return round(float(f"{px:.5g}"), decimals)


def round_size(sz: float, sz_decimals: int) -> float:
    return round(float(sz), int(sz_decimals))


def position_size_usd(account_value: float, entry: float, stop: float) -> float:
    risk_usd = account_value * RISK_PCT
    per_unit = abs(entry - stop)
    if per_unit <= 0:
        return 0.0
    return risk_usd / per_unit


def cap_size_by_leverage(notional: float, account_value: float) -> float:
    cap = account_value * MAX_LEVERAGE
    return min(notional, cap)


def risk_usd_at_fill(account_value: float, entry: float, stop: float, size: float) -> float:
    return abs(entry - stop) * size


def spot_usdc_total(spot_state: Dict[str, Any]) -> float:
    for bal in spot_state.get("balances") or []:
        if bal and str(bal.get("coin") or "").upper() == "USDC":
            return float(bal.get("total") or 0)
    return 0.0


def sum_perp_unrealized(*states: Dict[str, Any]) -> float:
    total = 0.0
    for st in states:
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            total += float(pos.get("unrealizedPnl") or 0)
    return total


def parse_unified_account(abstraction_resp: Any) -> Optional[bool]:
    if abstraction_resp is None:
        return None
    if isinstance(abstraction_resp, str):
        if abstraction_resp in ("unifiedAccount", "u"):
            return True
        if abstraction_resp in ("disabled", "i"):
            return False
        return None
    if isinstance(abstraction_resp, dict):
        for key in ("abstraction", "userAbstraction", "mode", "value"):
            if key not in abstraction_resp:
                continue
            v = abstraction_resp.get(key)
            if v in ("unifiedAccount", "u"):
                return True
            if v in ("disabled", "i"):
                return False
    return None


def is_unified_account(info: Any, address: str) -> Optional[bool]:
    if not hasattr(info, "query_user_abstraction_state"):
        return None
    try:
        return parse_unified_account(info.query_user_abstraction_state(address))
    except Exception:
        return None


def compute_account_value(info: Any, address: str) -> Dict[str, Any]:
    main_st = info.user_state(address, MAIN_DEX)
    xyz_st = info.user_state(address, HIP3_DEX)
    spot_st = info.spot_user_state(address)

    perp_main = float((main_st.get("marginSummary") or {}).get("accountValue") or 0)
    perp_xyz = float((xyz_st.get("marginSummary") or {}).get("accountValue") or 0)
    perp_total = perp_main + perp_xyz
    spot_usdc = spot_usdc_total(spot_st)
    perp_upnl = sum_perp_unrealized(main_st, xyz_st)
    unified = is_unified_account(info, address)

    if unified is True:
        # Unified: collateral lives in spot USDC total; perp marginSummary already mirrors reserved equity.
        account_value = spot_usdc
        method = "unified_spot"
    elif unified is False and perp_total > 0:
        account_value = perp_total
        method = "perp_only"
    else:
        account_value = max(perp_total, spot_usdc + perp_upnl)
        method = "max_fallback"

    return {
        "accountValue": account_value,
        "breakdown": {
            "perpMainAccountValue": perp_main,
            "perpXyzAccountValue": perp_xyz,
            "perpTotal": perp_total,
            "spotUsdcTotal": spot_usdc,
            "perpUnrealizedPnl": perp_upnl,
            "unified": unified,
            "method": method,
        },
    }


def collect_open_positions(info: Any, address: str) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for dex in PERP_DEXS:
        st = info.user_state(address, dex)
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            szi = float(pos.get("szi") or 0)
            if abs(szi) <= 0:
                continue
            out.append({**pos, "dex": dex})
    return out


def count_open_positions(positions: List[Dict[str, Any]], coin: str) -> Tuple[int, bool]:
    open_in_market = False
    count = 0
    for pos in positions:
        count += 1
        if pos.get("coin") == coin:
            open_in_market = True
    return count, open_in_market


def evaluate_trade(
    *,
    coin: str,
    side: str,
    stop: float,
    target: float,
    account_value: float,
    bid: float,
    ask: float,
    volume_24h_usd: Optional[float],
    positions: List[Dict[str, Any]],
    market_exists: bool,
    sz_decimals: int,
    max_leverage_asset: int,
) -> Dict[str, Any]:
    if not market_exists:
        return refuse("market_not_found", coin=coin)

    if side not in ("long", "short"):
        return refuse("invalid_side")

    if volume_24h_usd is None:
        return refuse("volume_unavailable", coin=coin)

    sp = spread_pct(bid, ask)
    if sp is None:
        return refuse("invalid_book")
    if sp > MAX_SPREAD_PCT:
        return refuse("spread_too_wide", spread_pct=sp, limit=MAX_SPREAD_PCT)

    if volume_24h_usd < MIN_VOLUME_USD:
        return refuse("volume_too_low", volume_24h_usd=volume_24h_usd, min=MIN_VOLUME_USD)

    open_count, open_here = count_open_positions(positions, coin)
    if open_here:
        return refuse("position_already_open", coin=coin)
    if open_count >= MAX_OPEN_POSITIONS:
        return refuse("max_open_positions", open=open_count, limit=MAX_OPEN_POSITIONS)

    mid = (bid + ask) / 2.0
    is_long = side == "long"
    raw_entry = mid * (1 + ENTRY_SLIP_PCT) if is_long else mid * (1 - ENTRY_SLIP_PCT)
    entry_limit = round_perp_price(raw_entry, sz_decimals)
    stop_px = round_perp_price(stop, sz_decimals)
    target_px = round_perp_price(target, sz_decimals)

    if is_long and not (stop_px < entry_limit < target_px):
        return refuse("invalid_stops_long", entry=entry_limit, stop=stop_px, target=target_px)
    if not is_long and not (target_px < entry_limit < stop_px):
        return refuse("invalid_stops_short", entry=entry_limit, stop=stop_px, target=target_px)

    units = position_size_usd(account_value, entry_limit, stop_px)
    notional = units * entry_limit
    notional = cap_size_by_leverage(notional, account_value)
    units = notional / entry_limit if entry_limit else 0.0
    size = round_size(units, sz_decimals)
    notional = size * entry_limit

    if size <= 0 or not math.isfinite(size):
        return refuse("size_zero")
    if notional < MIN_NOTIONAL_USD:
        return refuse("notional_below_min", notional_usd=notional, min=MIN_NOTIONAL_USD)

    leverage = min(MAX_LEVERAGE, int(max_leverage_asset or MAX_LEVERAGE))

    return {
        "ok": True,
        "coin": coin,
        "side": side,
        "mid": mid,
        "spread_pct": sp,
        "entry_limit": entry_limit,
        "stop": stop_px,
        "target": target_px,
        "size": size,
        "notional_usd": notional,
        "risk_pct": RISK_PCT,
        "max_leverage": leverage,
        "sz_decimals": sz_decimals,
        "account_value": account_value,
    }


def refuse(reason: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ok": False, "reason": reason}
    out.update(extra)
    return out


def _load_sdk():
    try:
        from hyperliquid.exchange import Exchange
        from hyperliquid.info import Info
        from hyperliquid.utils import constants
    except ImportError as e:
        raise SystemExit("hyperliquid-python-sdk not installed") from e
    return Exchange, Info, constants


def make_info(Info: Any, base_url: str) -> Any:
    return Info(base_url, skip_ws=True, perp_dexs=PERP_DEXS)


def account_address_or_refuse() -> Optional[str]:
    acct = (os.environ.get("HL_ACCOUNT_ADDRESS") or "").strip()
    if not acct:
        return None
    return acct


def meta_and_asset_ctxs_for_dex(info: Any, dex: str) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    raw = info.post("/info", {"type": "metaAndAssetCtxs", "dex": dex})
    if not isinstance(raw, list) or len(raw) < 2:
        raise ValueError("unexpected metaAndAssetCtxs response")
    return raw[0], raw[1]


def fetch_market_context(info: Any, coin: str) -> Tuple[bool, float, float, Optional[float], Optional[Dict[str, Any]]]:
    dex = dex_for_coin(coin)
    meta, ctxs = meta_and_asset_ctxs_for_dex(info, dex)
    universe = meta.get("universe") or []
    idx = next((i for i, u in enumerate(universe) if u.get("name") == coin), None)
    if idx is None:
        return False, 0.0, 0.0, None, None

    asset_info = universe[idx]
    ctx = ctxs[idx] if idx < len(ctxs) else {}
    day_vol_raw = ctx.get("dayNtlVlm")
    volume: Optional[float]
    if day_vol_raw is None or day_vol_raw == "":
        volume = None
    else:
        volume = float(day_vol_raw)

    book = info.l2_snapshot(coin)
    levels = book.get("levels") or [[], []]
    bids, asks = levels[0], levels[1]
    if not bids or not asks:
        return True, 0.0, 0.0, volume, asset_info
    bid = float(bids[0]["px"])
    ask = float(asks[0]["px"])
    return True, bid, ask, volume, asset_info


def parse_ioc_fill(resp: Dict[str, Any]) -> Tuple[float, float, Optional[str]]:
    if resp.get("status") != "ok":
        return 0.0, 0.0, "entry_rejected"
    statuses = (resp.get("response") or {}).get("data", {}).get("statuses") or []
    total_sz = 0.0
    weighted = 0.0
    err: Optional[str] = None
    for st in statuses:
        if not isinstance(st, dict):
            continue
        if "error" in st:
            err = str(st["error"])
            continue
        filled = st.get("filled")
        if not filled:
            continue
        sz = float(filled.get("totalSz") or 0)
        px = float(filled.get("avgPx") or 0)
        if sz <= 0:
            continue
        total_sz += sz
        weighted += sz * px
    if total_sz <= 0:
        return 0.0, 0.0, err or "no_fill"
    return total_sz, weighted / total_sz, None


def action_failed(resp: Dict[str, Any]) -> bool:
    if resp.get("status") != "ok":
        return True
    statuses = (resp.get("response") or {}).get("data", {}).get("statuses") or []
    return any(isinstance(st, dict) and "error" in st for st in statuses)


def execute_trade(plan: Dict[str, Any], *, dry_run: bool, exchange: Any = None) -> Dict[str, Any]:
    if not plan.get("ok"):
        return plan
    if dry_run:
        return {**plan, "dry_run": True, "placed": False}

    if exchange is None:
        wallet_key = os.environ.get("HL_MAINNET_API_WALLET_KEY")
        account = account_address_or_refuse()
        if not wallet_key or not account:
            return refuse("missing_credentials")

        Exchange, Info, constants = _load_sdk()
        import eth_account

        wallet = eth_account.Account.from_key(wallet_key)
        exchange = Exchange(
            wallet,
            constants.MAINNET_API_URL,
            account_address=account,
            perp_dexs=PERP_DEXS,
        )

    coin = plan["coin"]
    is_buy = plan["side"] == "long"
    sz = plan["size"]
    entry = plan["entry_limit"]
    account_value = float(plan.get("account_value") or 0)

    lev_resp = exchange.update_leverage(int(plan["max_leverage"]), coin, is_cross=False)
    if action_failed(lev_resp):
        return refuse("leverage_update_failed", response=lev_resp)

    entry_resp = exchange.order(coin, is_buy, sz, entry, {"limit": {"tif": "Ioc"}})
    filled_sz, avg_px, fill_err = parse_ioc_fill(entry_resp)
    if filled_sz <= 0:
        return refuse("no_fill", detail=fill_err, entry_order=entry_resp)

    filled_sz = round_size(filled_sz, int(plan["sz_decimals"]))
    stop_px = plan["stop"]
    risk = risk_usd_at_fill(account_value, avg_px, stop_px, filled_sz)
    risk_cap = account_value * RISK_PCT * RISK_OVERSHOOT_MULT
    if risk > risk_cap:
        close_resp = exchange.market_close(coin, sz=filled_sz)
        return refuse(
            "risk_exceeded_closed",
            filled_size=filled_sz,
            avg_price=avg_px,
            risk_usd=risk,
            risk_cap_usd=risk_cap,
            close_order=close_resp,
            entry_order=entry_resp,
        )

    stop_resp = exchange.order(
        coin,
        not is_buy,
        filled_sz,
        stop_px,
        {"trigger": {"isMarket": True, "triggerPx": stop_px, "tpsl": "sl"}},
        reduce_only=True,
    )
    if action_failed(stop_resp):
        close_resp = exchange.market_close(coin, sz=filled_sz)
        return refuse(
            "stop_failed",
            filled_size=filled_sz,
            avg_price=avg_px,
            stop_order=stop_resp,
            close_order=close_resp,
            entry_order=entry_resp,
        )

    tp_resp = exchange.order(
        coin,
        not is_buy,
        filled_sz,
        plan["target"],
        {"trigger": {"isMarket": True, "triggerPx": plan["target"], "tpsl": "tp"}},
        reduce_only=True,
    )

    return {
        **plan,
        "dry_run": False,
        "placed": True,
        "filled_size": filled_sz,
        "avg_price": avg_px,
        "risk_usd": risk,
        "entry_order": entry_resp,
        "stop_order": stop_resp,
        "take_profit_order": tp_resp,
        "leverage_order": lev_resp,
    }


def build_account_summary(info: Any, address: str) -> Dict[str, Any]:
    av_pack = compute_account_value(info, address)
    summary: Dict[str, Any] = {
        "account": address,
        "accountValue": av_pack["accountValue"],
        "accountValueBreakdown": av_pack["breakdown"],
        "dexes": {},
    }
    positions_out: List[Dict[str, Any]] = []
    triggers_out: List[Dict[str, Any]] = []

    spot_st = info.spot_user_state(address)
    summary["spot"] = {"usdcTotal": spot_usdc_total(spot_st)}

    for dex in PERP_DEXS:
        st = info.user_state(address, dex)
        ms = st.get("marginSummary") or {}
        av = float(ms.get("accountValue") or 0)
        label = "main" if dex == MAIN_DEX else dex
        summary["dexes"][label] = {
            "accountValue": av,
            "marginSummary": ms,
        }
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            szi = float(pos.get("szi") or 0)
            if abs(szi) <= 0:
                continue
            positions_out.append(
                {
                    "dex": label,
                    "coin": pos.get("coin"),
                    "size": szi,
                    "entryPx": pos.get("entryPx"),
                    "unrealizedPnl": pos.get("unrealizedPnl"),
                    "liquidationPx": pos.get("liquidationPx"),
                    "leverage": pos.get("leverage"),
                }
            )
        for o in info.frontend_open_orders(address, dex) or []:
            if not (o.get("isTrigger") or o.get("isPositionTpsl")):
                continue
            triggers_out.append(
                {
                    "dex": label,
                    "coin": o.get("coin"),
                    "side": o.get("side"),
                    "sz": o.get("sz"),
                    "triggerPx": o.get("triggerPx"),
                    "orderType": o.get("orderType"),
                    "triggerCondition": o.get("triggerCondition"),
                    "reduceOnly": o.get("reduceOnly"),
                    "oid": o.get("oid"),
                }
            )

    summary["openPositions"] = positions_out
    summary["restingTriggerOrders"] = triggers_out
    return summary


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Place Hyperliquid perp trade with guardrails")
    p.add_argument("--account-summary", action="store_true", help="Read-only account JSON")
    p.add_argument("--market", choices=["crypto", "stock"], default="stock")
    p.add_argument("--ticker")
    p.add_argument("--side", choices=["long", "short"])
    p.add_argument("--stop", type=float)
    p.add_argument("--target", type=float)
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args(argv)

    account = account_address_or_refuse()
    if not account:
        print(json.dumps(refuse("missing_account_address")))
        return 1

    _, Info, constants = _load_sdk()
    info = make_info(Info, constants.MAINNET_API_URL)

    if args.account_summary:
        print(json.dumps(build_account_summary(info, account), default=str))
        return 0

    missing = [k for k, v in (("ticker", args.ticker), ("side", args.side), ("stop", args.stop), ("target", args.target)) if v is None]
    if missing:
        print(json.dumps(refuse("missing_trade_args", fields=missing)))
        return 1

    coin, coin_err = resolve_coin(args.market, args.ticker)
    if coin_err:
        print(json.dumps(refuse(coin_err, ticker=args.ticker, market=args.market)))
        return 1

    exists, bid, ask, vol, asset_info = fetch_market_context(info, coin)
    account_value = compute_account_value(info, account)["accountValue"]
    positions = collect_open_positions(info, account)

    sz_decimals = int((asset_info or {}).get("szDecimals") or 0)
    max_lev = int((asset_info or {}).get("maxLeverage") or MAX_LEVERAGE)

    plan = evaluate_trade(
        coin=coin,
        side=args.side,
        stop=args.stop,
        target=args.target,
        account_value=account_value,
        bid=bid,
        ask=ask,
        volume_24h_usd=vol,
        positions=positions,
        market_exists=exists and asset_info is not None,
        sz_decimals=sz_decimals,
        max_leverage_asset=max_lev,
    )

    result = execute_trade(plan, dry_run=args.dry_run)
    print(json.dumps(result, default=str))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())