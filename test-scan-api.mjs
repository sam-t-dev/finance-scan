import assert from "assert";
import {
  runServerScan,
  ScanBudgetError,
  ScanPayloadTooLargeError,
  SCAN_MAX_SUBREQUESTS,
  SCAN_MAX_TICKERS_PER_CALL,
  SCAN_REQUESTS_PER_SYMBOL,
  tickersFromHlXyzMeta,
  getDefaultXyzScanTickers,
  parseScanBodyTickers,
  checkSubrequestBudget,
  requireScanBodyTickers,
} from "./scan-api.mjs";
import { confidenceFromChecks } from "./scan-scoring.mjs";

let calls = 0;
const deps = {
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

const out = await runServerScan(deps, { nowMs: Date.UTC(2026, 9, 3), tickers: ["AAA"] });
assert.ok(out.scan_time);
assert.equal(out.ticker_count, 1);
assert.equal(calls, 3);
assert.ok(Array.isArray(out.skipped));

assert.equal(SCAN_MAX_TICKERS_PER_CALL, 15);
assert.equal(SCAN_MAX_SUBREQUESTS, 45);

const bodyTickers = parseScanBodyTickers(["nvda", "NVDA", "TSLA"]);
assert.deepEqual(bodyTickers, ["NVDA", "TSLA"]);

let bodyTooLarge = false;
try {
  parseScanBodyTickers(new Array(SCAN_MAX_TICKERS_PER_CALL + 1).fill("AAPL"));
} catch (e) {
  bodyTooLarge = e instanceof ScanPayloadTooLargeError;
}
assert.ok(bodyTooLarge, "body ticker cap should raise ScanPayloadTooLargeError (413)");

let noBody = false;
try {
  requireScanBodyTickers(null);
} catch (e) {
  noBody = e instanceof ScanPayloadTooLargeError;
}
assert.ok(noBody, "missing tickers should raise ScanPayloadTooLargeError");

const skipDeps = {
  fetchQuote: async (sym) => {
    if (sym === "TSLA") throw new Error("fail");
    return { quoteSummary: { result: [{}] } };
  },
  fetchChart: async () => {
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
  fetchNews: async () => ({}),
};
const two = await runServerScan(skipDeps, { nowMs: Date.UTC(2026, 9, 3), tickers: ["NVDA", "TSLA"] });
const skippedTsla = two.skipped.find((s) => s.ticker === "TSLA");
assert.ok(skippedTsla, "TSLA should appear in skipped when fetch fails");
assert.equal(skippedTsla.reason, "fetch_error");

const allowed = new Set(["NVDA", "TSLA", "HOOD"]);
const meta = {
  universe: [{ name: "xyz:NVDA" }, { name: "xyz:TSLA" }, { name: "xyz:XYZ100" }, { name: "BTC" }],
};
const filtered = tickersFromHlXyzMeta(meta, allowed);
assert.deepEqual(filtered, ["NVDA", "TSLA"]);

const cache = {
  _store: new Map(),
  async match(req) {
    return this._store.get(req.url) || null;
  },
  async put(req, res) {
    this._store.set(req.url, res);
  },
};
let fetchCalls = 0;
const fetchMock = async () => {
  fetchCalls += 1;
  return {
    ok: true,
    async json() {
      return meta;
    },
  };
};

const first = await getDefaultXyzScanTickers({ fetch: fetchMock, cache, allowedSymbols: allowed });
assert.deepEqual(first, ["NVDA", "TSLA"]);
assert.equal(fetchCalls, 1);
const second = await getDefaultXyzScanTickers({ fetch: fetchMock, cache, allowedSymbols: allowed });
assert.deepEqual(second, ["NVDA", "TSLA"]);
assert.equal(fetchCalls, 1, "second call should hit cache");

let threw = false;
try {
  checkSubrequestBudget(Math.floor(SCAN_MAX_SUBREQUESTS / SCAN_REQUESTS_PER_SYMBOL) + 1);
} catch (e) {
  threw = e instanceof ScanPayloadTooLargeError;
}
assert.ok(threw, "expected ScanPayloadTooLargeError for oversized ticker count");

const tight = [true, true, true, true, true, true];
const tech = [true, true, true, true, true, true];
assert.equal(confidenceFromChecks(tight, tech, null, null, true), 100);

console.log("ok — scan api tests passed");