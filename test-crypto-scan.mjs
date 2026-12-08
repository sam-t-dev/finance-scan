import assert from "assert";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import path from "path";
import { scoreCoin } from "./crypto-scan.mjs";
import { CRYPTO_SCAN_SUBREQUESTS } from "./crypto-scan-api.mjs";
import { enforceSiteAccess } from "./site-access.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));

function synthDailyUptrend(n = 80, start = 50) {
  const rows = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    p += 0.4 + (i / Math.max(1, n - 1)) * 2.5;
    rows.push({ t: i, o: p - 0.2, h: p + 1.2, l: p - 1.0, c: p });
  }
  return rows;
}

function synthH4PullbackLong(n = 80) {
  const rows = [];
  let p = 200;
  for (let i = 0; i < n; i++) {
    let low, close, high;
    if (i === n - 1) {
      low = p - 3;
      close = p + 0.5;
      high = p + 1;
    } else {
      low = p - 0.5;
      close = p;
      high = p + 0.8;
    }
    rows.push({ t: i, o: close, h: high, l: low, c: close });
    p += 0.4;
  }
  return rows;
}

function near(a, b, eps = 1e-6) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) <= eps;
}

const daily = synthDailyUptrend();
const h4 = synthH4PullbackLong();
const js = scoreCoin(daily, h4);

const pyRaw = execSync(
  `python3 -c "import json,sys; sys.path.insert(0,'tools'); import crypto_scan; d=json.load(sys.stdin); print(json.dumps(crypto_scan.score_coin(d['daily'], d['h4'])))"`,
  { input: JSON.stringify({ daily, h4 }), cwd: root, encoding: "utf8" },
);
const py = JSON.parse(pyRaw.trim());

assert.equal(js.direction, py.direction);
assert.deepEqual(js.rules, py.rules);
assert.equal(js.all_pass, py.all_pass);
assert.equal(js.confidence, py.confidence);
assert.ok(near(js.last_price, py.last_price));
assert.ok(near(js.suggested_stop, py.suggested_stop, 1e-4));
assert.ok(near(js.suggested_target, py.suggested_target, 1e-4));

assert.equal(CRYPTO_SCAN_SUBREQUESTS, 6);

const env = { SCAN_API_TOKEN: "tok", ACCESS_TEAM: "t", ACCESS_AUD: "a" };
function authOk(req, e) {
  return (req.headers.get("authorization") || "") === "Bearer " + e.SCAN_API_TOKEN;
}

let req = new Request("https://scan.frlabs.app/api/crypto", { method: "GET", headers: {} });
let gate = await enforceSiteAccess(req, new URL(req.url), env, authOk);
assert.equal(gate.status, 403);

req = new Request("https://scan.frlabs.app/api/crypto", { method: "GET", headers: { authorization: "Bearer tok" } });
gate = await enforceSiteAccess(req, new URL(req.url), env, authOk);
assert.equal(gate, null);

req = new Request("https://scan.frlabs.app/api/crypto", { method: "POST", headers: {} });
gate = await enforceSiteAccess(req, new URL(req.url), env, authOk);
assert.equal(gate.status, 401);

console.log("ok — crypto scan tests passed");