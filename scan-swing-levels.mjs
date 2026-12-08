/** Swing support/resistance (same rules as tools/swing_levels.py). */

export const SWING_LOOKBACK = 3;
export const SWING_SEARCH_BARS = 60;
export const STOP_BUFFER_ATR = 0.3;
export const ATR_FALLBACK_MULT = 1.5;
export const MIN_RR = 2.0;

export function isPivotLow(lows, i, lookback = SWING_LOOKBACK) {
  if (i < lookback || i >= lows.length - lookback) return false;
  const v = lows[i];
  for (let j = i - lookback; j <= i + lookback; j++) {
    if (j === i) continue;
    if (lows[j] <= v) return false;
  }
  return true;
}

export function isPivotHigh(highs, i, lookback = SWING_LOOKBACK) {
  if (i < lookback || i >= highs.length - lookback) return false;
  const v = highs[i];
  for (let j = i - lookback; j <= i + lookback; j++) {
    if (j === i) continue;
    if (highs[j] >= v) return false;
  }
  return true;
}

export function latestPivotLow(lows, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
  if (lows.length < 2 * lookback + 1) return null;
  const end = Math.max(lookback, lows.length - search);
  for (let i = lows.length - 1 - lookback; i >= end; i--) {
    if (isPivotLow(lows, i, lookback)) return lows[i];
  }
  return null;
}

export function latestPivotHigh(highs, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
  if (highs.length < 2 * lookback + 1) return null;
  const end = Math.max(lookback, highs.length - search);
  for (let i = highs.length - 1 - lookback; i >= end; i--) {
    if (isPivotHigh(highs, i, lookback)) return highs[i];
  }
  return null;
}

export function signalToSide(signal) {
  if (signal === "buy") return "long";
  if (signal === "sell") return "short";
  return null;
}

/**
 * Side-aware stop/target for API scan rows.
 * @returns {{ side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note }}
 */
export function scanTradeLevels({ side, price, atr, highs, lows }) {
  const support = latestPivotLow(lows);
  const resistance = latestPivotHigh(highs);
  let suggested_stop = null;
  let suggested_target = null;
  let stop_basis = "atr_fallback";
  let stop_note = null;

  if (!side || atr == null || atr <= 0 || price == null) {
    return { side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note };
  }

  const buffer = STOP_BUFFER_ATR * atr;

  if (side === "long") {
    suggested_stop = support != null ? support - buffer : price - ATR_FALLBACK_MULT * atr;
    stop_basis = support != null ? "swing" : "atr_fallback";
    if (suggested_stop >= price) {
      stop_note = "stop_invalid_long";
      suggested_stop = null;
      suggested_target = null;
    } else {
      const risk = price - suggested_stop;
      const rrTarget = price + MIN_RR * risk;
      suggested_target = resistance != null ? Math.max(resistance, rrTarget) : rrTarget;
    }
  } else if (side === "short") {
    suggested_stop = resistance != null ? resistance + buffer : price + ATR_FALLBACK_MULT * atr;
    stop_basis = resistance != null ? "swing" : "atr_fallback";
    if (suggested_stop <= price) {
      stop_note = "stop_invalid_short";
      suggested_stop = null;
      suggested_target = null;
    } else {
      const risk = suggested_stop - price;
      const rrTarget = price - MIN_RR * risk;
      suggested_target = support != null ? Math.min(support, rrTarget) : rrTarget;
    }
  }

  return { side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note };
}