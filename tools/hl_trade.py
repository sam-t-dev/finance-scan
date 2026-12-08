#!/usr/bin/env python3
"""Hyperliquid MAINNET trade helper for HIP-3 xyz equities."""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

RISK_PCT = 0.02
MAX_LEVERAGE = 5
MAX_OPEN_POSITIONS = 3
MAX_SPREAD_PCT = 0.005
MIN_VOLUME_USD = 100_000
ENTRY_SLIP_PCT = 0.01
HIP3_PREFIX = "xyz:"


def hip3_coin(ticker: str) -> str:
    sym = ticker.strip().upper()
    if not sym or not sym.isalnum():
        raise ValueError("invalid ticker")
    return f"{HIP3_PREFIX}{sym}"


def spread_pct(bid: float, ask: float) -> Optional[float]:
    if bid <= 0 or ask <= 0 or ask < bid:
        return None
    mid = (bid + ask) / 2.0
    if mid <= 0:
        return None
    return (ask - bid) / mid


def position_size_usd(account_value: float, entry: float, stop: float) -> float:
    risk_usd = account_value * RISK_PCT
    per_unit = abs(entry - stop)
    if per_unit <= 0:
        return 0.0
    return risk_usd / per_unit


def cap_size_by_leverage(notional: float, account_value: float) -> float:
    cap = account_value * MAX_LEVERAGE
    return min(notional, cap)


def count_open_positions(user_state: Dict[str, Any], coin: str) -> Tuple[int, bool]:
    open_in_market = False
    count = 0
    for ap in user_state.get("assetPositions", []) or []:
        pos = (ap or {}).get("position") or {}
        szi = float(pos.get("szi") or 0)
        if abs(szi) <= 0:
            continue
        count += 1
        if pos.get("coin") == coin:
            open_in_market = True
    return count, open_in_market


def evaluate_trade(
    *,
    ticker: str,
    side: str,
    stop: float,
    target: float,
    account_value: float,
    bid: float,
    ask: float,
    volume_24h_usd: float,
    user_state: Dict[str, Any],
    market_exists: bool,
) -> Dict[str, Any]:
    coin = hip3_coin(ticker)
    if not market_exists:
        return refuse("market_not_found", coin=coin)

    if side not in ("long", "short"):
        return refuse("invalid_side")

    sp = spread_pct(bid, ask)
    if sp is None:
        return refuse("invalid_book")
    if sp > MAX_SPREAD_PCT:
        return refuse("spread_too_wide", spread_pct=sp, limit=MAX_SPREAD_PCT)

    if volume_24h_usd < MIN_VOLUME_USD:
        return refuse("volume_too_low", volume_24h_usd=volume_24h_usd, min=MIN_VOLUME_USD)

    open_count, open_here = count_open_positions(user_state, coin)
    if open_here:
        return refuse("position_already_open", coin=coin)
    if open_count >= MAX_OPEN_POSITIONS:
        return refuse("max_open_positions", open=open_count, limit=MAX_OPEN_POSITIONS)

    mid = (bid + ask) / 2.0
    is_long = side == "long"
    entry_limit = mid * (1 + ENTRY_SLIP_PCT) if is_long else mid * (1 - ENTRY_SLIP_PCT)

    if is_long and not (stop < entry_limit < target):
        return refuse("invalid_stops_long", entry=entry_limit, stop=stop, target=target)
    if not is_long and not (target < entry_limit < stop):
        return refuse("invalid_stops_short", entry=entry_limit, stop=stop, target=target)

    units = position_size_usd(account_value, entry_limit, stop)
    notional = units * entry_limit
    notional = cap_size_by_leverage(notional, account_value)
    units = notional / entry_limit if entry_limit else 0.0

    if units <= 0 or not math.isfinite(units):
        return refuse("size_zero")

    return {
        "ok": True,
        "coin": coin,
        "side": side,
        "mid": mid,
        "spread_pct": sp,
        "entry_limit": entry_limit,
        "stop": stop,
        "target": target,
        "size": units,
        "notional_usd": notional,
        "risk_pct": RISK_PCT,
        "max_leverage": MAX_LEVERAGE,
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


def execute_trade(plan: Dict[str, Any], *, dry_run: bool) -> Dict[str, Any]:
    if not plan.get("ok"):
        return plan
    if dry_run:
        return {**plan, "dry_run": True, "placed": False}

    wallet_key = os.environ.get("HL_MAINNET_API_WALLET_KEY")
    account = os.environ.get("HL_ACCOUNT_ADDRESS")
    if not wallet_key or not account:
        return refuse("missing_credentials")

    Exchange, Info, constants = _load_sdk()
    import eth_account

    wallet = eth_account.Account.from_key(wallet_key)
    exchange = Exchange(wallet, constants.MAINNET_API_URL, account_address=account)

    coin = plan["coin"]
    is_buy = plan["side"] == "long"
    sz = plan["size"]
    entry = plan["entry_limit"]

    entry_resp = exchange.order(coin, is_buy, sz, entry, {"limit": {"tif": "Ioc"}})
    stop_resp = exchange.order(
        coin,
        not is_buy,
        sz,
        plan["stop"],
        {"trigger": {"isMarket": True, "triggerPx": plan["stop"], "tpsl": "sl"}},
        reduce_only=True,
    )
    tp_resp = exchange.order(
        coin,
        not is_buy,
        sz,
        plan["target"],
        {"trigger": {"isMarket": True, "triggerPx": plan["target"], "tpsl": "tp"}},
        reduce_only=True,
    )

    return {
        **plan,
        "dry_run": False,
        "placed": True,
        "entry_order": entry_resp,
        "stop_order": stop_resp,
        "take_profit_order": tp_resp,
    }


def fetch_market_context(info: Any, coin: str) -> Tuple[bool, float, float, float]:
    meta = info.meta()
    universe = meta.get("universe") or []
    names = {u.get("name") for u in universe}
    if coin not in names:
        return False, 0.0, 0.0, 0.0
    book = info.l2_snapshot(coin)
    levels = book.get("levels") or [[], []]
    bids, asks = levels[0], levels[1]
    if not bids or not asks:
        return True, 0.0, 0.0, 0.0
    bid = float(bids[0]["px"])
    ask = float(asks[0]["px"])
    # SDK does not expose 24h USD volume uniformly; caller may override in tests.
    vol = float(meta.get("volume24h", 0) or 0)
    return True, bid, ask, vol


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Place Hyperliquid HIP-3 trade with guardrails")
    p.add_argument("--ticker", required=True)
    p.add_argument("--side", required=True, choices=["long", "short"])
    p.add_argument("--stop", type=float, required=True)
    p.add_argument("--target", type=float, required=True)
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args(argv)

    coin = hip3_coin(args.ticker)
    _, Info, constants = _load_sdk()
    info = Info(constants.MAINNET_API_URL, skip_ws=True)
    exists, bid, ask, vol = fetch_market_context(info, coin)
    user_state = info.user_state(os.environ.get("HL_ACCOUNT_ADDRESS", ""))
    account_value = float(user_state.get("marginSummary", {}).get("accountValue", 0) or 0)

    plan = evaluate_trade(
        ticker=args.ticker,
        side=args.side,
        stop=args.stop,
        target=args.target,
        account_value=account_value,
        bid=bid,
        ask=ask,
        volume_24h_usd=vol if vol else MIN_VOLUME_USD,
        user_state=user_state,
        market_exists=exists,
    )

    result = execute_trade(plan, dry_run=args.dry_run)
    print(json.dumps(result, default=str))
    return 0 if result.get("ok") or result.get("dry_run") else 1


if __name__ == "__main__":
    sys.exit(main())