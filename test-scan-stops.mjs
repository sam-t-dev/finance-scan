import assert from "assert";
import { scanTradeLevels, latestPivotLow, latestPivotHigh } from "./scan-swing-levels.mjs";

function seriesWithPivotLow(price, pivotLow) {
  const n = 80;
  const closes = [];
  const highs = [];
  const lows = [];
  for (let i = 0; i < n; i++) {
    const c = price + (i - n) * 0.01;
    closes.push(c);
    highs.push(c + 1);
    lows.push(c - 1);
  }
  const pivotIdx = n - 10;
  lows[pivotIdx] = pivotLow;
  for (let j = pivotIdx - 3; j <= pivotIdx + 3; j++) {
    if (j !== pivotIdx) lows[j] = pivotLow + 2;
  }
  highs[pivotIdx] = closes[pivotIdx] + 1;
  return { closes, highs, lows };
}

function seriesWithPivotHigh(price, pivotHigh) {
  const n = 80;
  const closes = [];
  const highs = [];
  const lows = [];
  for (let i = 0; i < n; i++) {
    const c = price - (i - n) * 0.01;
    closes.push(c);
    highs.push(c + 1);
    lows.push(c - 1);
  }
  const pivotIdx = n - 10;
  highs[pivotIdx] = pivotHigh;
  for (let j = pivotIdx - 3; j <= pivotIdx + 3; j++) {
    if (j !== pivotIdx) highs[j] = pivotHigh - 2;
  }
  lows[pivotIdx] = closes[pivotIdx] - 1;
  return { closes, highs, lows };
}

const atr = 2.0;
const longPrice = 130.87;
const { highs: lh, lows: ll } = seriesWithPivotLow(longPrice, 125);
const support = latestPivotLow(ll);
assert.ok(support != null && support < longPrice);
const longLevels = scanTradeLevels({ side: "long", price: longPrice, atr, highs: lh, lows: ll });
assert.equal(longLevels.side, "long");
assert.ok(longLevels.suggested_stop < longPrice, "long stop must be below price");
assert.ok(longLevels.suggested_target > longPrice, "long target must be above price");
assert.ok(!longLevels.stop_note);

const shortPrice = 130.87;
const { highs: sh, lows: sl } = seriesWithPivotHigh(shortPrice, 140);
const resistance = latestPivotHigh(sh);
assert.ok(resistance != null && resistance > shortPrice);
const shortLevels = scanTradeLevels({ side: "short", price: shortPrice, atr, highs: sh, lows: sl });
assert.equal(shortLevels.side, "short");
assert.ok(shortLevels.suggested_stop > shortPrice, "short stop must be above price");
assert.ok(shortLevels.suggested_target < shortPrice, "short target must be below price");
assert.ok(!shortLevels.stop_note);

function lowsWithSinglePivot(pivotIdx, pivotVal, fill = 110) {
  const lows = new Array(80).fill(fill);
  const highs = new Array(80).fill(fill + 2);
  const closes = new Array(80).fill(100);
  lows[pivotIdx] = pivotVal;
  for (let j = pivotIdx - 3; j <= pivotIdx + 3; j++) {
    if (j !== pivotIdx && j >= 0 && j < 80) lows[j] = pivotVal + 3;
  }
  return { highs, lows, closes };
}

const longInvalid = lowsWithSinglePivot(76, 100.5, 108);
const badLong = scanTradeLevels({ side: "long", price: 100, atr: 1, highs: longInvalid.highs, lows: longInvalid.lows });
assert.equal(badLong.suggested_stop, null);
assert.equal(badLong.stop_note, "stop_invalid_long");

const highsInv = new Array(80).fill(90);
const lowsInv = new Array(80).fill(88);
const pivotIdx = 76;
highsInv[pivotIdx] = 99.5;
for (let j = pivotIdx - 3; j <= pivotIdx + 3; j++) {
  if (j !== pivotIdx && j >= 0 && j < 80) highsInv[j] = 96;
}
const badShort = scanTradeLevels({ side: "short", price: 100, atr: 1, highs: highsInv, lows: lowsInv });
assert.equal(badShort.suggested_stop, null);
assert.equal(badShort.stop_note, "stop_invalid_short");

console.log("ok — scan stop tests passed");