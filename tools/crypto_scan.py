#!/usr/bin/env python3
"""BabyPips-style technical scan for Hyperliquid main-dex BTC, ETH, SOL (read-only)."""

from __future__ import annotations

import argparse
import json
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

SCAN_COINS = ("BTC", "ETH", "SOL")
MIN_RR = 2.0
ATR_MULT = 1.5
PULLBACK_BAND_PCT = 0.015
EMA_FAST = 20
EMA_SLOW = 50
ATR_PERIOD = 14
DAILY_INTERVAL = "1d"
H4_INTERVAL = "4h"
DAILY_BARS = 120
H4_BARS = 200


def ema_series(values: Sequence[float], period: int) -> List[Optional[float]]:
    if len(values) < period:
        return [None] * len(values)
    out: List[Optional[float]] = [None] * (period - 1)
    k = 2.0 / (period + 1)
    val = sum(values[:period]) / period
    out.append(val)
    for i in range(period, len(values)):
        val = values[i] * k + val * (1 - k)
        out.append(val)
    return out


def atr_series(highs: Sequence[float], lows: Sequence[float], closes: Sequence[float], period: int = ATR_PERIOD) -> List[Optional[float]]:
    trs: List[float] = []
    for i in range(len(closes)):
        if i == 0:
            trs.append(highs[i] - lows[i])
        else:
            tr = max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
            trs.append(tr)
    out: List[Optional[float]] = [None] * len(trs)
    if len(trs) < period:
        return out
    avg = sum(trs[:period]) / period
    out[period - 1] = avg
    for i in range(period, len(trs)):
        avg = (avg * (period - 1) + trs[i]) / period
        out[i] = avg
    return out


def candle_closes(candles: List[Dict[str, Any]]) -> Tuple[List[float], List[float], List[float]]:
    closes, highs, lows = [], [], []
    for c in candles:
        closes.append(float(c["c"]))
        highs.append(float(c["h"]))
        lows.append(float(c["l"]))
    return closes, highs, lows


def daily_trend_rule(closes_d: List[float]) -> Tuple[bool, str]:
    ema20 = ema_series(closes_d, EMA_FAST)
    ema50 = ema_series(closes_d, EMA_SLOW)
    if ema20[-1] is None or ema50[-1] is None or ema20[-2] is None or ema50[-2] is None:
        return False, "none"
    last = closes_d[-1]
    if last > ema50[-1] and ema20[-1] > ema50[-1] and (ema20[-1] - ema50[-1]) > (ema20[-2] - ema50[-2]):
        return True, "long"
    if last < ema50[-1] and ema20[-1] < ema50[-1] and (ema50[-1] - ema20[-1]) > (ema50[-2] - ema20[-2]):
        return True, "short"
    return False, "none"


def h4_signal_rule(closes_h4: List[float], lows_h4: List[float], highs_h4: List[float], direction: str) -> bool:
    ema20 = ema_series(closes_h4, EMA_FAST)
    if ema20[-1] is None:
        return False
    e = ema20[-1]
    last = closes_h4[-1]
    low = lows_h4[-1]
    high = highs_h4[-1]
    if direction == "long":
        touched = low <= e * (1 + PULLBACK_BAND_PCT)
        return touched and last >= e
    if direction == "short":
        touched = high >= e * (1 - PULLBACK_BAND_PCT)
        return touched and last <= e
    return False


def score_coin(candles_daily: List[Dict[str, Any]], candles_h4: List[Dict[str, Any]]) -> Dict[str, Any]:
    cd, hd, ld = candle_closes(candles_daily)
    c4, h4, l4 = candle_closes(candles_h4)
    trend_ok, direction = daily_trend_rule(cd)
    signal_ok = h4_signal_rule(c4, l4, h4, direction) if trend_ok else False

    atrs = atr_series(h4, l4, c4, ATR_PERIOD)
    atr_val = atrs[-1]
    entry = c4[-1]
    suggested_stop: Optional[float] = None
    suggested_target: Optional[float] = None
    atr_stop_ok = False
    rr_ok = False

    if atr_val is not None and direction in ("long", "short"):
        if direction == "long":
            suggested_stop = entry - ATR_MULT * atr_val
            risk = entry - suggested_stop
            suggested_target = entry + MIN_RR * risk
        else:
            suggested_stop = entry + ATR_MULT * atr_val
            risk = suggested_stop - entry
            suggested_target = entry - MIN_RR * risk
        if risk > 0:
            atr_stop_ok = True
            reward = abs(suggested_target - entry)
            rr_ok = reward / risk >= MIN_RR

    rules = {
        "daily_trend": trend_ok,
        "signal": signal_ok,
        "atr_stop": atr_stop_ok,
        "rr": rr_ok,
    }
    passed = sum(1 for v in rules.values() if v)
    confidence = int(round(100 * passed / 4))

    return {
        "direction": direction if trend_ok else "none",
        "rules": rules,
        "all_pass": passed == 4,
        "confidence": confidence,
        "last_price": entry,
        "atr": atr_val,
        "suggested_stop": suggested_stop,
        "suggested_target": suggested_target,
    }


def fetch_candles(info: Any, coin: str, interval: str, bars: int) -> List[Dict[str, Any]]:
    end_ms = int(time.time() * 1000)
    if interval.endswith("h"):
        hours = int(interval[:-1])
        ms_per = hours * 3600 * 1000
    elif interval.endswith("d"):
        days = int(interval[:-1])
        ms_per = days * 86400 * 1000
    else:
        ms_per = 3600 * 1000
    start_ms = end_ms - bars * ms_per
    rows = info.candles_snapshot(coin, interval, start_ms, end_ms)
    if not isinstance(rows, list):
        return []
    return sorted(rows, key=lambda r: int(r.get("t") or 0))


def run_scan(info: Any, coins: Sequence[str] = SCAN_COINS) -> List[Dict[str, Any]]:
    out = []
    for coin in coins:
        daily = fetch_candles(info, coin, DAILY_INTERVAL, DAILY_BARS)
        h4 = fetch_candles(info, coin, H4_INTERVAL, H4_BARS)
        scored = score_coin(daily, h4)
        scored["coin"] = coin
        out.append(scored)
    return out


def _load_info():
    from hyperliquid.info import Info
    from hyperliquid.utils import constants

    return Info(constants.MAINNET_API_URL, skip_ws=True, perp_dexs=[""])


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Hyperliquid crypto BabyPips scan (read-only)")
    p.add_argument("--json", action="store_true", help="Print JSON array (default)")
    args = p.parse_args(argv)
    info = _load_info()
    results = run_scan(info)
    print(json.dumps(results, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())