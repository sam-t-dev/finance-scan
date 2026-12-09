import assert from "assert";
import {
  filterLegsToAllowed,
  normalizeLegWeights,
  computeBasketReturnPct,
  computeTradePlan,
  assertFreeModel,
  checkBasketGenerateRateLimit,
  BASKET_GENERATE_MAX,
  BASKET_GENERATE_WINDOW_MS,
  handleBasketsRequest,
} from "./baskets-api.mjs";
import { authorizeScanRequest } from "./scan-api.mjs";

const stock = new Set(["NVDA", "IONQ"]);

const legs = filterLegsToAllowed(
  [
    { ticker: "NVDA", market: "stock", weight: 50, side: "long" },
    { ticker: "FAKE", market: "stock", weight: 50, side: "long" },
    { ticker: "BTC", market: "crypto", weight: 20, side: "long" },
    { ticker: "DOGE", market: "crypto", weight: 10, side: "long" },
  ],
  stock,
);
assert.equal(legs.length, 2);
assert.equal(legs[0].ticker, "NVDA");
assert.equal(legs[1].ticker, "BTC");

const norm = normalizeLegWeights([
  { ticker: "A", weight: 1, market: "stock", side: "long" },
  { ticker: "B", weight: 3, market: "stock", side: "long" },
]);
assert.ok(Math.abs(norm[0].weight - 25) < 0.01);
assert.ok(Math.abs(norm[1].weight - 75) < 0.01);

const ret = computeBasketReturnPct([
  { ticker: "A", side: "long", weight: 50, entryPx: 100, livePx: 110 },
  { ticker: "B", side: "short", weight: 50, entryPx: 200, livePx: 190 },
]);
assert.ok(Math.abs(ret - 0.075) < 0.0001);

const plan = computeTradePlan(10000, [
  { ticker: "NVDA", market: "stock", side: "long", weight: 100, markPx: 100 },
]);
assert.equal(plan.buyingPower, 50000);
assert.equal(plan.legs[0].notional, 50000);

assert.throws(() => assertFreeModel("gpt-4"), /:free/);
assert.doesNotThrow(() => assertFreeModel("meta-llama/llama-3.2-3b-instruct:free"));

const store = new Map();
const kv = {
  async kvGet(k) {
    return store.get(k) || null;
  },
  async kvPut(k, v) {
    store.set(k, v);
  },
};
const now = Date.UTC(2026, 5, 1, 0, 0, 0);
const envKv = { SCAN_LIMITS: {}, SCAN_API_TOKEN: "tok", JOURNAL_DB: {} };
for (let i = 0; i < BASKET_GENERATE_MAX; i++) {
  const r = await checkBasketGenerateRateLimit(envKv, "9.9.9.9", { now: now + i, ...kv });
  assert.equal(r.ok, true);
}
const limited = await checkBasketGenerateRateLimit(envKv, "9.9.9.9", { now: now + BASKET_GENERATE_MAX, ...kv });
assert.equal(limited.ok, false);
assert.ok(limited.retryAfter > 0);
assert.equal(BASKET_GENERATE_WINDOW_MS, 24 * 60 * 60 * 1000);

const cors = {};
const genReq = new Request("https://x/api/baskets/generate", { method: "POST", body: "{}" });
const genRes = await handleBasketsRequest(genReq, new URL(genReq.url), envKv, cors);
assert.equal(genRes.status, 401);

const genOk = new Request("https://x/api/baskets/generate", {
  method: "POST",
  headers: { authorization: "Bearer tok" },
  body: "{}",
});
const genOkRes = await handleBasketsRequest(genOk, new URL(genOk.url), { ...envKv, SCAN_LIMITS: null }, cors);
assert.equal(genOkRes.status, 503);

assert.equal(authorizeScanRequest(new Request("https://x", { headers: { authorization: "Bearer tok" } }), envKv), true);

console.log("ok — baskets tests passed");