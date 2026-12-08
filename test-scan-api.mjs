import assert from "assert";
import { runServerScan, ScanBudgetError, SCAN_MAX_SUBREQUESTS } from "./scan-api.mjs";
import { DEFAULT_RULES, confidenceFromChecks } from "./scan-scoring.mjs";

let calls = 0;
const deps = {
  loadUniverse: async () => [{ symbol: "AAA", name: "A" }],
  fetchQuote: async () => {
    calls += 1;
    return { quoteSummary: { result: [{}] } };
  },
  fetchChart: async () => {
    calls += 1;
    const closes = [];
    for (let i = 0; i < 210; i++) closes.push(50 + i * 0.1);
    return {
      chart: {
        result: [
          {
            indicators: { quote: [{ close: closes, high: closes, low: closes }] },
            events: null,
          },
        ],
      },
    };
  },
  fetchNews: async () => {
    calls += 1;
    return {};
  },
};

const out = await runServerScan(deps, { nowMs: Date.UTC(2026, 9, 3) });
assert.ok(out.scan_time);
assert.equal(calls, 3);

let threw = false;
try {
  await runServerScan(
    {
      loadUniverse: async () => Array.from({ length: Math.floor(SCAN_MAX_SUBREQUESTS / 3) + 1 }, (_, i) => ({ symbol: "S" + i })),
      fetchQuote: deps.fetchQuote,
      fetchChart: deps.fetchChart,
      fetchNews: deps.fetchNews,
    },
    { nowMs: Date.UTC(2026, 9, 3) },
  );
} catch (e) {
  threw = e instanceof ScanBudgetError;
}
assert.ok(threw, "expected ScanBudgetError for oversized universe");

const tight = [true, true, true, true, true, true];
const tech = [true, true, true, true, true, true];
assert.equal(confidenceFromChecks(tight, tech, null, null, true), 100);

console.log("ok — scan api tests passed");