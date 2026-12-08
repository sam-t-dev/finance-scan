import { SCAN_MAX_SUBREQUESTS } from "./scan-api.mjs";
import {
  SCAN_COINS,
  DAILY_INTERVAL,
  DAILY_BARS,
  H4_INTERVAL,
  H4_BARS,
  scoreCoin,
  rowFromScore,
  candleWindow,
} from "./crypto-scan.mjs";

export const HL_INFO_URL = "https://api.hyperliquid.xyz/info";
/** 3 coins × (1d + 4h) candleSnapshot */
export const CRYPTO_SCAN_SUBREQUESTS = SCAN_COINS.length * 2;
export const CRYPTO_CACHE_TTL_SEC = 5 * 60;
export const CRYPTO_CACHE_KEY = "https://scan-internal/local/crypto-scan/v1";

export function checkCryptoSubrequestBudget(count = CRYPTO_SCAN_SUBREQUESTS) {
  if (count > SCAN_MAX_SUBREQUESTS) {
    throw new Error("crypto_scan_subrequest_budget");
  }
}

async function hlCandleSnapshot(fetchFn, coin, interval, startMs, endMs) {
  const res = await fetchFn(HL_INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin, interval, startTime: startMs, endTime: endMs },
    }),
  });
  if (!res.ok) throw new Error(`candleSnapshot ${coin} ${interval} ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) return [];
  return rows.slice().sort((a, b) => Number(a.t || 0) - Number(b.t || 0));
}

export async function runCryptoScan(deps, options = {}) {
  const fetchFn = deps.fetch;
  const coins = options.coins || SCAN_COINS;
  const nowMs = options.nowMs == null ? Date.now() : options.nowMs;
  checkCryptoSubrequestBudget(coins.length * 2);
  let subrequests = 0;

  const results = [];
  for (const coin of coins) {
    const dWin = candleWindow(DAILY_BARS, DAILY_INTERVAL, nowMs);
    subrequests += 1;
    const daily = await hlCandleSnapshot(fetchFn, coin, DAILY_INTERVAL, dWin.startMs, dWin.endMs);
    const hWin = candleWindow(H4_BARS, H4_INTERVAL, nowMs);
    subrequests += 1;
    const h4 = await hlCandleSnapshot(fetchFn, coin, H4_INTERVAL, hWin.startMs, hWin.endMs);
    const scored = scoreCoin(daily, h4);
    results.push(rowFromScore(coin, scored));
  }

  return {
    scan_time: new Date(nowMs).toISOString(),
    results,
    subrequests,
    subrequest_budget: CRYPTO_SCAN_SUBREQUESTS,
  };
}

export async function getCachedCryptoScan(env, deps = {}) {
  const cache = deps.cache || caches.default;
  const cacheReq = new Request(CRYPTO_CACHE_KEY);
  const hit = await cache.match(cacheReq);
  if (hit) return hit.json();

  const payload = await runCryptoScan({ fetch: deps.fetch || fetch });
  const res = new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=" + CRYPTO_CACHE_TTL_SEC },
  });
  await cache.put(cacheReq, res.clone());
  return payload;
}

export async function handleCryptoRequest(_req, env, cors) {
  try {
    const payload = await getCachedCryptoScan(env);
    return new Response(JSON.stringify(payload), {
      headers: { ...cors, "content-type": "application/json", "cache-control": "public, max-age=" + CRYPTO_CACHE_TTL_SEC },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "Crypto scan failed", message: String(e && e.message ? e.message : e) }), {
      status: 500,
      headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}