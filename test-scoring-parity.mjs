import assert from "assert";
import fs from "fs";
import vm from "vm";
import {
  DEFAULT_RULES,
  confidenceFromChecks,
  scorePassingRow,
  fiveChecks,
  tightChecks,
  weekPlus,
  fundamentalCell,
} from "./scan-scoring.mjs";

const scoringSrc = fs.readFileSync(new URL("./scan-scoring.browser.js", import.meta.url), "utf8");
const logicSrc = fs.readFileSync(new URL("./scan-logic.js", import.meta.url), "utf8");
const sandbox = { localStorage: { getItem: () => null, setItem() {} }, console, Date, Math, Number, JSON, Object, Array, String };
vm.createContext(sandbox);
vm.runInContext(scoringSrc + "\n" + logicSrc, sandbox);

const quote = {
  summaryDetail: { trailingPE: { raw: 20 }, forwardPE: { raw: 18 } },
  defaultKeyStatistics: { pegRatio: { raw: 1.1 } },
  financialData: { debtToEquity: { raw: 40 }, revenueGrowth: { raw: 0.2 } },
  earningsHistory: { history: [{ epsActual: { raw: 2 }, epsEstimate: { raw: 1 } }] },
  earnings: { financialsChart: { quarterly: [{ revenue: { raw: 100 } }, { revenue: { raw: 120 } }] } },
};
const closes = [];
let price = 50;
for (let i = 0; i < 210; i++) {
  price += 0.2;
  closes.push(price);
}
const highs = closes.map((c) => c + 0.5);
const lows = closes.map((c) => c - 0.5);
const rules = DEFAULT_RULES;
const nowMs = Date.UTC(2026, 9, 3, 15, 0, 0);

const tight = tightChecks(quote, closes, rules);
const pack = weekPlus(closes, rules);
const loosePass = fiveChecks(quote, closes, rules).every(Boolean);
const tightPass = fundamentalCell("tight", quote, closes, rules) === "pass";
const allThree = loosePass && tightPass && pack.signal === "buy";

const fromModule = confidenceFromChecks(tight, pack.checks, null, null, allThree);
const fromBrowser = sandbox.confidenceFromChecks(tight, pack.checks, null, null, allThree);
assert.equal(fromModule, fromBrowser);

const scored = scorePassingRow({
  quote,
  closes,
  highs,
  lows,
  chartEvents: null,
  newsPayload: null,
  rules,
  nowMs,
  loosePass,
  tightPass,
});

const boardPath = {
  baby: pack.signal,
  confidence: sandbox.confidenceFromChecks(tight, pack.checks, null, null, allThree),
};
assert.equal(scored.confidence, boardPath.confidence);
assert.equal(scored.baby, boardPath.baby);
assert.equal(Object.keys(scored.checks).length, 12);

console.log("ok — scoring parity (module vs browser globals)");