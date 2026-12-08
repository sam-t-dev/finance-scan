#!/usr/bin/env python3
"""Read-only swing-based stop and 2R target for any Hyperliquid perp."""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any, List, Optional

import hl_trade
from swing_levels import H4_BARS, H4_INTERVAL, levels_from_candles


def fetch_candles(info: Any, coin: str, interval: str, bars: int) -> List[dict]:
    end_ms = int(time.time() * 1000)
    if interval.endswith("h"):
        ms_per = int(interval[:-1]) * 3600 * 1000
    elif interval.endswith("d"):
        ms_per = int(interval[:-1]) * 86400 * 1000
    else:
        ms_per = 3600 * 1000
    start_ms = end_ms - bars * ms_per
    rows = info.candles_snapshot(coin, interval, start_ms, end_ms)
    if not isinstance(rows, list):
        return []
    return sorted(rows, key=lambda r: int(r.get("t") or 0))


def build_levels(info: Any, market: str, ticker: str, side: str) -> dict:
    coin, err = hl_trade.resolve_coin(market, ticker)
    if err or not coin:
        return {"ok": False, "reason": err or "invalid_coin"}
    h4 = fetch_candles(info, coin, H4_INTERVAL, H4_BARS)
    if len(h4) < 20:
        return {"ok": False, "reason": "insufficient_candles", "coin": coin}
    body = levels_from_candles(h4, side)
    body["ok"] = True
    body["coin"] = coin
    body["market"] = market
    body["ticker"] = ticker.strip().upper()
    return body


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Swing stop / 2R target levels (read-only)")
    p.add_argument("--market", choices=["crypto", "stock"], required=True)
    p.add_argument("--ticker", required=True)
    p.add_argument("--side", choices=["long", "short"], required=True)
    args = p.parse_args(argv)

    _, Info, constants = hl_trade._load_sdk()
    info = hl_trade.make_info(Info, constants.MAINNET_API_URL)
    out = build_levels(info, args.market, args.ticker, args.side)
    print(json.dumps(out, default=str))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())