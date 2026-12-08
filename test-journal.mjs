import assert from "assert";
import { validateAccessClaims, parseJwt, verifyAccessJwt, resolveJwkByKid, _resetJwksCacheForTests } from "./access-jwt.mjs";
import { enforceSiteAccess, isWorkersDevHost, CUSTOM_DOMAIN, isCustomSiteHost } from "./site-access.mjs";
import { handleScanBegin, SCAN_BEGIN_MAX, scanBeginWindowHours } from "./scan-begin.mjs";
import {
  computeCloseMetrics,
  journalCoin,
  openPositionCoins,
  handleJournalRequest,
} from "./journal-api.mjs";

const WORKER_HOST = "finance-scan-proxy.fr-labs.workers.dev";
const envAccess = { ACCESS_TEAM: "frlabs", ACCESS_AUD: "aud-test-123", SCAN_API_TOKEN: "tok" };

assert.equal(journalCoin("stock", "nvda"), "xyz:NVDA");
assert.equal(journalCoin("crypto", "eth"), "ETH");

const longClose = computeCloseMetrics(
  { side: "long", entry: 100, size: 2, risk_usd: 50 },
  110,
  null,
);
assert.equal(longClose.pnl_usd, 20);
assert.equal(longClose.r_multiple, 0.4);

const shortClose = computeCloseMetrics(
  { side: "short", entry: 200, size: 1, risk_usd: 25 },
  190,
  8,
);
assert.equal(shortClose.pnl_usd, 8);
assert.equal(shortClose.r_multiple, 0.32);

const coins = openPositionCoins([
  { assetPositions: [{ position: { coin: "ETH", szi: "0.1" } }] },
  { assetPositions: [{ position: { coin: "xyz:NVDA", szi: "0" } }] },
]);
assert.ok(coins.has("ETH"));
assert.ok(!coins.has("xyz:NVDA"));

let claims = validateAccessClaims({ iss: "https://frlabs.cloudflareaccess.com", aud: "aud-test-123", exp: 9999999999 }, envAccess);
assert.ok(claims.ok);
claims = validateAccessClaims({ iss: "https://evil.example", aud: "aud-test-123", exp: 9999999999 }, envAccess);
assert.equal(claims.reason, "bad_iss");
claims = validateAccessClaims({ iss: "https://frlabs.cloudflareaccess.com", aud: "wrong", exp: 9999999999 }, envAccess);
assert.equal(claims.reason, "bad_aud");
claims = validateAccessClaims({ iss: "https://frlabs.cloudflareaccess.com", aud: "aud-test-123", exp: 1 }, envAccess, 100);
assert.equal(claims.reason, "expired");

const badJwt = parseJwt("not.a.jwt");
assert.equal(badJwt, null);

function authOk(req, env) {
  const h = req.headers.get("authorization") || "";
  return h === "Bearer " + env.SCAN_API_TOKEN;
}

let req = new Request(`https://${WORKER_HOST}/journal.html`, { method: "GET" });
let gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 403);

req = new Request(`https://${WORKER_HOST}/yahoo/quote?symbol=AAPL`, { method: "GET" });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 403);

req = new Request(`https://${WORKER_HOST}/api/journal`, { method: "POST", headers: {} });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 401);

req = new Request(`https://${WORKER_HOST}/api/journal`, {
  method: "POST",
  headers: { authorization: "Bearer tok" },
});
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate, null);

req = new Request(`https://${WORKER_HOST}/api/journal`, { method: "GET", headers: { authorization: "Bearer tok" } });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate, null);

req = new Request(`https://${WORKER_HOST}/api/journal`, { method: "GET", headers: {} });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 403);

req = new Request("https://evil.example/index.html", { method: "GET" });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 403);

req = new Request(`https://${CUSTOM_DOMAIN}/api/journal`, { method: "POST", headers: { authorization: "Bearer tok" } });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate, null);

req = new Request(`https://${CUSTOM_DOMAIN}/index.html`, { method: "GET" });
gate = await enforceSiteAccess(req, new URL(req.url), envAccess, authOk);
assert.equal(gate.status, 403);

assert.ok(isWorkersDevHost(WORKER_HOST));
assert.ok(isCustomSiteHost(CUSTOM_DOMAIN));

assert.equal(SCAN_BEGIN_MAX, 8);
assert.equal(scanBeginWindowHours(), 3);
const store = new Map();
const kv = {
  async kvGet(k) {
    return store.get(k) || null;
  },
  async kvPut(k, v) {
    store.set(k, v);
  },
};
const now = Date.UTC(2026, 5, 1, 12, 0, 0);
const envKv = { SCAN_LIMITS: {} };
const reqBegin = new Request(`https://${CUSTOM_DOMAIN}/scan/begin`, { method: "GET" });
for (let i = 0; i < SCAN_BEGIN_MAX; i++) {
  const r = await handleScanBegin(reqBegin, envKv, { authorizeBearer: () => false, ipOf: () => "1.2.3.4", now: now + i, ...kv });
  assert.equal(r.status, 200);
}
const limited = await handleScanBegin(reqBegin, envKv, { authorizeBearer: () => false, ipOf: () => "1.2.3.4", now: now + SCAN_BEGIN_MAX, ...kv });
assert.equal(limited.status, 429);
assert.equal(limited.body.windowHours, 3);

const bypass = await handleScanBegin(
  new Request(`https://${CUSTOM_DOMAIN}/scan/begin`, { headers: { authorization: "Bearer tok" } }),
  { SCAN_API_TOKEN: "tok" },
  { authorizeBearer: authOk, ipOf: () => "1.2.3.4", now, ...kv },
);
assert.equal(bypass.status, 200);
assert.equal(bypass.body.capped, false);

_resetJwksCacheForTests();
let jwksFetches = 0;
const jwksFetch = async () => {
  jwksFetches += 1;
  return {
    ok: true,
    async json() {
      return { keys: [{ kid: "only-key", n: "x", e: "AQAB" }] };
    },
  };
};
const hdr = Buffer.from(JSON.stringify({ alg: "RS256", kid: "missing-kid" })).toString("base64url");
const body = Buffer.from(
  JSON.stringify({ iss: "https://frlabs.cloudflareaccess.com", aud: "aud-test-123", exp: 9999999999 }),
).toString("base64url");
const fakeJwt = `${hdr}.${body}.c2ln`;
const kidVerdict = await verifyAccessJwt(fakeJwt, envAccess, { fetch: jwksFetch, nowSec: 50 });
assert.equal(kidVerdict.reason, "unknown_kid");
assert.equal(jwksFetches, 2, "should refetch JWKS once on unknown kid");

const jwk = await resolveJwkByKid("frlabs", "only-key", jwksFetch);
assert.equal(jwk.kid, "only-key");
_resetJwksCacheForTests();

const cors = {};
const noDbReq = new Request("https://x/api/journal", { method: "POST", headers: { authorization: "Bearer tok" }, body: "{}" });
const noDbRes = await handleJournalRequest(noDbReq, new URL(noDbReq.url), envAccess, cors);
assert.equal(noDbRes.status, 503);

const writeReq = new Request("https://x/api/journal", { method: "POST", headers: {} });
const writeRes = await handleJournalRequest(writeReq, new URL(writeReq.url), { ...envAccess, JOURNAL_DB: {} }, cors);
assert.equal(writeRes.status, 401);

console.log("ok — journal tests passed");