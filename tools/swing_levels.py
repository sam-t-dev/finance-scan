"""Swing support/resistance stops and 2R targets (4h pivots)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

SWING_LOOKBACK = 3
SWING_SEARCH_BARS = 60
STOP_BUFFER_ATR = 0.3
ATR_FALLBACK_MULT = 1.5
MIN_RR = 2.0
STRUCTURE_STOP_ATR_MIN = 0.5
STRUCTURE_STOP_ATR_MAX = 4.0
ATR_PERIOD = 14
H4_INTERVAL = "4h"
H4_BARS = 200


def is_pivot_low(lows: Sequence[float], i: int, lookback: int = SWING_LOOKBACK) -> bool:
    if i < lookback or i >= len(lows) - lookback:
        return False
    v = lows[i]
    for j in range(i - lookback, i + lookback + 1):
        if j == i:
            continue
        if lows[j] <= v:
            return False
    return True


def is_pivot_high(highs: Sequence[float], i: int, lookback: int = SWING_LOOKBACK) -> bool:
    if i < lookback or i >= len(highs) - lookback:
        return False
    v = highs[i]
    for j in range(i - lookback, i + lookback + 1):
        if j == i:
            continue
        if highs[j] >= v:
            return False
    return True


def latest_pivot_low(lows: Sequence[float], lookback: int = SWING_LOOKBACK, search: int = SWING_SEARCH_BARS) -> Optional[float]:
    if len(lows) < 2 * lookback + 1:
        return None
    end = max(lookback, len(lows) - search)
    for i in range(len(lows) - 1 - lookback, end - 1, -1):
        if is_pivot_low(lows, i, lookback):
            return float(lows[i])
    return None


def latest_pivot_high(highs: Sequence[float], lookback: int = SWING_LOOKBACK, search: int = SWING_SEARCH_BARS) -> Optional[float]:
    if len(highs) < 2 * lookback + 1:
        return None
    end = max(lookback, len(highs) - search)
    for i in range(len(highs) - 1 - lookback, end - 1, -1):
        if is_pivot_high(highs, i, lookback):
            return float(highs[i])
    return None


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


def structure_stop_rule(entry: float, stop: float, atr: float) -> bool:
    if atr is None or atr <= 0:
        return False
    dist = abs(entry - stop)
    return STRUCTURE_STOP_ATR_MIN * atr <= dist <= STRUCTURE_STOP_ATR_MAX * atr


def stops_from_swings(
    *,
    side: str,
    entry: float,
    atr: Optional[float],
    swing_low: Optional[float],
    swing_high: Optional[float],
) -> Tuple[Optional[float], Optional[float], str, Optional[float], Optional[float]]:
    """Returns (stop, target, stop_basis, support, resistance)."""
    support = swing_low
    resistance = swing_high
    if atr is None or atr <= 0:
        return None, None, "atr_fallback", support, resistance

    buffer = STOP_BUFFER_ATR * atr
    stop_basis = "swing"

    if side == "long":
        if swing_low is not None:
            stop = swing_low - buffer
        else:
            stop = entry - ATR_FALLBACK_MULT * atr
            stop_basis = "atr_fallback"
        risk = entry - stop
        target = entry + MIN_RR * risk if risk > 0 else None
        return stop, target, stop_basis, support, resistance

    if side == "short":
        if swing_high is not None:
            stop = swing_high + buffer
        else:
            stop = entry + ATR_FALLBACK_MULT * atr
            stop_basis = "atr_fallback"
        risk = stop - entry
        target = entry - MIN_RR * risk if risk > 0 else None
        return stop, target, stop_basis, support, resistance

    return None, None, "atr_fallback", support, resistance


def levels_from_candles(candles_h4: List[Dict[str, Any]], side: str) -> Dict[str, Any]:
    closes, highs, lows = [], [], []
    for c in candles_h4:
        closes.append(float(c["c"]))
        highs.append(float(c["h"]))
        lows.append(float(c["l"]))
    atrs = atr_series(highs, lows, closes, ATR_PERIOD)
    atr_val = atrs[-1]
    entry = closes[-1]
    swing_low = latest_pivot_low(lows)
    swing_high = latest_pivot_high(highs)
    stop, target, stop_basis, support, resistance = stops_from_swings(
        side=side,
        entry=entry,
        atr=atr_val,
        swing_low=swing_low,
        swing_high=swing_high,
    )
    rr_ok = False
    if stop is not None and target is not None:
        risk = abs(entry - stop)
        reward = abs(target - entry)
        rr_ok = risk > 0 and reward / risk >= MIN_RR

    return {
        "side": side,
        "last_price": entry,
        "atr": atr_val,
        "support": support,
        "resistance": resistance,
        "stop_basis": stop_basis,
        "suggested_stop": stop,
        "suggested_target": target,
        "structure_stop": structure_stop_rule(entry, stop, atr_val) if stop is not None and atr_val else False,
        "rr_ok": rr_ok,
        "min_rr": MIN_RR,
    }