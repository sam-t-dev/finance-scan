/** BabyPips-style crypto scan (parity with tools/crypto_scan.py + swing_levels). */

export const SCAN_COINS = ["BTC", "ETH", "SOL"];
export const PULLBACK_BAND_PCT = 0.015;
export const EMA_FAST = 20;
export const EMA_SLOW = 50;
export const DAILY_INTERVAL = "1d";
export const DAILY_BARS = 120;
export const H4_INTERVAL = "4h";
export const H4_BARS = 200;

const SWING_LOOKBACK = 3;
const SWING_SEARCH_BARS = 60;
const STOP_BUFFER_ATR = 0.3;
const ATR_FALLBACK_MULT = 1.5;
const MIN_RR = 2.0;
const STRUCTURE_STOP_ATR_MIN = 0.5;
const STRUCTURE_STOP_ATR_MAX = 4.0;
const ATR_PERIOD = 14;

export function emaSeries(values, period) {
  if (values.length < period) return new Array(values.length).fill(null);
  const out = new Array(period - 1).fill(null);
  const k = 2 / (period + 1);
  let val = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(val);
  for (let i = period; i < values.length; i++) {
    val = values[i] * k + val * (1 - k);
    out.push(val);
  }
  return out;
}

function candleCloses(candles) {
  const closes = [];
  const highs = [];
  const lows = [];
  for (const c of candles) {
    closes.push(Number(c.c));
    highs.push(Number(c.h));
    lows.push(Number(c.l));
  }
  return { closes, highs, lows };
}

function isPivotLow(lows, i, lookback = SWING_LOOKBACK) {
  if (i < lookback || i >= lows.length - lookback) return false;
  const v = lows[i];
  for (let j = i - lookback; j <= i + lookback; j++) {
    if (j === i) continue;
    if (lows[j] <= v) return false;
  }
  return true;
}

function isPivotHigh(highs, i, lookback = SWING_LOOKBACK) {
  if (i < lookback || i >= highs.length - lookback) return false;
  const v = highs[i];
  for (let j = i - lookback; j <= i + lookback; j++) {
    if (j === i) continue;
    if (highs[j] >= v) return false;
  }
  return true;
}

function latestPivotLow(lows, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
  if (lows.length < 2 * lookback + 1) return null;
  const end = Math.max(lookback, lows.length - search);
  for (let i = lows.length - 1 - lookback; i >= end; i--) {
    if (isPivotLow(lows, i, lookback)) return lows[i];
  }
  return null;
}

function latestPivotHigh(highs, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
  if (highs.length < 2 * lookback + 1) return null;
  const end = Math.max(lookback, highs.length - search);
  for (let i = highs.length - 1 - lookback; i >= end; i--) {
    if (isPivotHigh(highs, i, lookback)) return highs[i];
  }
  return null;
}

function atrSeries(highs, lows, closes, period = ATR_PERIOD) {
  const trs = [];
  for (let i = 0; i < closes.length; i++) {
    if (i === 0) trs.push(highs[i] - lows[i]);
    else {
      trs.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
    }
  }
  const out = new Array(trs.length).fill(null);
  if (trs.length < period) return out;
  let avg = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = avg;
  for (let i = period; i < trs.length; i++) {
    avg = (avg * (period - 1) + trs[i]) / period;
    out[i] = avg;
  }
  return out;
}

function structureStopRule(entry, stop, atr) {
  if (atr == null || atr <= 0) return false;
  const dist = Math.abs(entry - stop);
  return STRUCTURE_STOP_ATR_MIN * atr <= dist && dist <= STRUCTURE_STOP_ATR_MAX * atr;
}

function stopsFromSwings({ side, entry, atr, swingLow, swingHigh }) {
  let support = swingLow;
  let resistance = swingHigh;
  if (atr == null || atr <= 0) return { stop: null, target: null, stopBasis: "atr_fallback", support, resistance };
  const buffer = STOP_BUFFER_ATR * atr;
  let stopBasis = "swing";
  if (side === "long") {
    let stop = swingLow != null ? swingLow - buffer : entry - ATR_FALLBACK_MULT * atr;
    if (swingLow == null) stopBasis = "atr_fallback";
    const risk = entry - stop;
    const target = risk > 0 ? entry + MIN_RR * risk : null;
    return { stop, target, stopBasis, support, resistance };
  }
  if (side === "short") {
    let stop = swingHigh != null ? swingHigh + buffer : entry + ATR_FALLBACK_MULT * atr;
    if (swingHigh == null) stopBasis = "atr_fallback";
    const risk = stop - entry;
    const target = risk > 0 ? entry - MIN_RR * risk : null;
    return { stop, target, stopBasis, support, resistance };
  }
  return { stop: null, target: null, stopBasis: "atr_fallback", support, resistance };
}

export function dailyTrendRule(closesD) {
  const ema20 = emaSeries(closesD, EMA_FAST);
  const ema50 = emaSeries(closesD, EMA_SLOW);
  if (ema20.at(-1) == null || ema50.at(-1) == null || ema20.at(-2) == null || ema50.at(-2) == null) {
    return { trendOk: false, direction: "none" };
  }
  const last = closesD.at(-1);
  if (last > ema50.at(-1) && ema20.at(-1) > ema50.at(-1) && ema20.at(-1) - ema50.at(-1) > ema20.at(-2) - ema50.at(-2)) {
    return { trendOk: true, direction: "long" };
  }
  if (last < ema50.at(-1) && ema20.at(-1) < ema50.at(-1) && ema50.at(-1) - ema20.at(-1) > ema50.at(-2) - ema20.at(-2)) {
    return { trendOk: true, direction: "short" };
  }
  return { trendOk: false, direction: "none" };
}

export function h4SignalRule(closesH4, lowsH4, highsH4, direction) {
  const ema20 = emaSeries(closesH4, EMA_FAST);
  if (ema20.at(-1) == null) return false;
  const e = ema20.at(-1);
  const last = closesH4.at(-1);
  const low = lowsH4.at(-1);
  const high = highsH4.at(-1);
  if (direction === "long") {
    const touched = low <= e * (1 + PULLBACK_BAND_PCT);
    return touched && last >= e;
  }
  if (direction === "short") {
    const touched = high >= e * (1 - PULLBACK_BAND_PCT);
    return touched && last <= e;
  }
  return false;
}

export function scoreCoin(candlesDaily, candlesH4) {
  const { closes: cd, highs: hd, lows: ld } = candleCloses(candlesDaily);
  const { closes: c4, highs: h4, lows: l4 } = candleCloses(candlesH4);
  const { trendOk, direction } = dailyTrendRule(cd);
  const signalOk = trendOk ? h4SignalRule(c4, l4, h4, direction) : false;

  const atrs = atrSeries(h4, l4, c4, ATR_PERIOD);
  const atrVal = atrs.at(-1);
  const entry = c4.at(-1);
  const swingLow = latestPivotLow(l4);
  const swingHigh = latestPivotHigh(h4);

  let suggestedStop = null;
  let suggestedTarget = null;
  let stopBasis = null;
  let support = swingLow;
  let resistance = swingHigh;
  let structureOk = false;
  let rrOk = false;

  if (atrVal != null && (direction === "long" || direction === "short")) {
    const levels = stopsFromSwings({
      side: direction,
      entry,
      atr: atrVal,
      swingLow,
      swingHigh,
    });
    suggestedStop = levels.stop;
    suggestedTarget = levels.target;
    stopBasis = levels.stopBasis;
    support = levels.support;
    resistance = levels.resistance;
    if (suggestedStop != null) structureOk = structureStopRule(entry, suggestedStop, atrVal);
    if (suggestedStop != null && suggestedTarget != null) {
      const risk = Math.abs(entry - suggestedStop);
      const reward = Math.abs(suggestedTarget - entry);
      rrOk = risk > 0 && reward / risk >= MIN_RR;
    }
  }

  const rules = {
    daily_trend: trendOk,
    signal: signalOk,
    structure_stop: structureOk,
    rr: rrOk,
  };
  const passed = Object.values(rules).filter(Boolean).length;
  const confidence = Math.round((100 * passed) / 4);

  return {
    direction: trendOk ? direction : "none",
    rules,
    all_pass: passed === 4,
    confidence,
    last_price: entry,
    atr: atrVal,
    support,
    resistance,
    stop_basis: stopBasis,
    suggested_stop: suggestedStop,
    suggested_target: suggestedTarget,
  };
}

export function msPerInterval(interval) {
  if (interval.endsWith("h")) return parseInt(interval, 10) * 3600 * 1000;
  if (interval.endsWith("d")) return parseInt(interval, 10) * 86400 * 1000;
  return 3600 * 1000;
}

export function candleWindow(bars, interval, nowMs = Date.now()) {
  const endMs = nowMs;
  const startMs = endMs - bars * msPerInterval(interval);
  return { startMs, endMs };
}

export function rowFromScore(coin, scored) {
  const entry = scored.last_price;
  const stop = scored.suggested_stop;
  const target = scored.suggested_target;
  let rr = null;
  if (stop != null && target != null && entry != null) {
    const risk = Math.abs(entry - stop);
    const reward = Math.abs(target - entry);
    if (risk > 0) rr = reward / risk;
  }
  return {
    coin,
    price: entry,
    trend: scored.direction,
    signal: scored.rules.signal,
    side: scored.direction,
    stop,
    target,
    rr,
    confidence: scored.confidence,
    all_pass: scored.all_pass,
    rules: scored.rules,
    atr: scored.atr,
    stop_basis: scored.stop_basis,
  };
}