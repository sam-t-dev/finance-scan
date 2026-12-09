import { authorizeScanRequest } from "./scan-api.mjs";
import { verifyAccessJwt } from "./access-jwt.mjs";

/** Hyperliquid read-only portfolio snapshot (main + xyz + spot + trigger orders). */
export const PORTFOLIO_SUBREQUESTS = 6;
export const PORTFOLIO_CACHE_TTL_SEC = 60;
export const PORTFOLIO_CACHE_KEY = "https://scan-internal/local/portfolio/v1";

const HL_INFO = "https://api.hyperliquid.xyz/info";
const HIP3_DEX = "xyz";

export async function authorizeBearerOrAccess(req, env) {
  if (authorizeScanRequest(req, env)) return true;
  const jwt = req.headers.get("Cf-Access-Jwt-Assertion");
  const verdict = await verifyAccessJwt(jwt, env);
  return verdict.ok;
}

async function hlPost(fetchFn, body) {
  const res = await fetchFn(HL_INFO, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("hyperliquid " + res.status);
  return res.json();
}

export function spotUsdcTotal(spotState) {
  for (const bal of (spotState && spotState.balances) || []) {
    if (bal && String(bal.coin || "").toUpperCase() === "USDC") {
      return Number(bal.total || 0);
    }
  }
  return 0;
}

export function sumPerpUnrealized(...states) {
  let total = 0;
  for (const st of states) {
    for (const ap of (st && st.assetPositions) || []) {
      const pos = (ap && ap.position) || {};
      total += Number(pos.unrealizedPnl || 0);
    }
  }
  return total;
}

export function parseUnifiedAccount(raw) {
  if (raw == null) return null;
  if (typeof raw === "string") {
    if (raw === "unifiedAccount" || raw === "u") return true;
    if (raw === "disabled" || raw === "i") return false;
    return null;
  }
  if (typeof raw === "object") {
    for (const key of ["abstraction", "userAbstraction", "mode", "value"]) {
      const v = raw[key];
      if (v === "unifiedAccount" || v === "u") return true;
      if (v === "disabled" || v === "i") return false;
    }
  }
  return null;
}

export function computeAccountValue(mainSt, xyzSt, spotSt, unified) {
  const perpMain = Number((mainSt && mainSt.marginSummary && mainSt.marginSummary.accountValue) || 0);
  const perpXyz = Number((xyzSt && xyzSt.marginSummary && xyzSt.marginSummary.accountValue) || 0);
  const perpTotal = perpMain + perpXyz;
  const spotUsdc = spotUsdcTotal(spotSt);
  const perpUpnl = sumPerpUnrealized(mainSt, xyzSt);
  let accountValue;
  let method;
  if (unified === true) {
    accountValue = spotUsdc;
    method = "unified_spot";
  } else if (unified === false && perpTotal > 0) {
    accountValue = perpTotal;
    method = "perp_only";
  } else {
    accountValue = Math.max(perpTotal, spotUsdc + perpUpnl);
    method = "max_fallback";
  }
  return {
    accountValue,
    spotUsdcTotal: spotUsdc,
    perpMain,
    perpXyz,
    perpUnrealizedPnl: perpUpnl,
    unified,
    method,
  };
}

/** @param {object} order */
export function orderIsStop(order) {
  if (!order || (!order.isTrigger && !order.isPositionTpsl)) return false;
  const ot = String(order.orderType || "").toLowerCase();
  const cond = String(order.triggerCondition || "").toLowerCase();
  if (ot.includes("take profit") || cond.includes("tp")) return false;
  if (ot.includes("stop") || cond.includes("sl") || cond === "tpsl:sl") return true;
  if (order.isTrigger && !ot.includes("take")) return true;
  return false;
}

/** @param {object} order */
export function orderIsTakeProfit(order) {
  if (!order || (!order.isTrigger && !order.isPositionTpsl)) return false;
  const ot = String(order.orderType || "").toLowerCase();
  const cond = String(order.triggerCondition || "").toLowerCase();
  if (ot.includes("take profit") || cond.includes("tp") || cond === "tpsl:tp") return true;
  return false;
}

/**
 * @param {Array<{coin:string, stop?:number|null, takeProfit?:number|null, hasStop?:boolean}>} positions
 * @param {Array<object>} triggerOrders
 */
export function attachTriggersToPositions(positions, triggerOrders) {
  const byCoin = new Map();
  for (const o of triggerOrders || []) {
    const coin = o && o.coin;
    if (!coin) continue;
    if (!byCoin.has(coin)) byCoin.set(coin, { stops: [], tps: [] });
    const bucket = byCoin.get(coin);
    if (orderIsStop(o)) bucket.stops.push(o);
    else if (orderIsTakeProfit(o)) bucket.tps.push(o);
  }
  for (const pos of positions) {
    const bucket = byCoin.get(pos.coin) || { stops: [], tps: [] };
    const stopPx = bucket.stops.length ? pickBestTriggerPx(bucket.stops) : null;
    const tpPx = bucket.tps.length ? pickBestTriggerPx(bucket.tps) : null;
    pos.stop = stopPx;
    pos.takeProfit = tpPx;
    pos.hasStop = bucket.stops.length > 0;
  }
  return positions;
}

function pickBestTriggerPx(orders) {
  const pxs = orders
    .map((o) => Number(o.triggerPx))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!pxs.length) return null;
  return pxs[0];
}

export function positionMarkPx(pos) {
  if (pos.markPx != null && Number.isFinite(Number(pos.markPx))) return Number(pos.markPx);
  const szi = Number(pos.szi || pos.size || 0);
  const pv = Number(pos.positionValue || 0);
  if (Math.abs(szi) > 0 && Number.isFinite(pv)) return Math.abs(pv / szi);
  const entry = Number(pos.entryPx || pos.entry || 0);
  const upnl = Number(pos.unrealizedPnl || 0);
  if (Math.abs(szi) > 0 && Number.isFinite(entry)) return entry + upnl / szi;
  return null;
}

export function normalizePositionRow(pos, dexLabel) {
  const szi = Number(pos.szi || 0);
  const size = Math.abs(szi);
  const side = szi > 0 ? "long" : szi < 0 ? "short" : "flat";
  const entry = pos.entryPx != null ? Number(pos.entryPx) : null;
  const mark = positionMarkPx(pos);
  const upnl = pos.unrealizedPnl != null ? Number(pos.unrealizedPnl) : null;
  let upnlPct = null;
  if (upnl != null && entry != null && size > 0) {
    const cost = Math.abs(entry * size);
    if (cost > 0) upnlPct = upnl / cost;
  }
  return {
    coin: pos.coin,
    dex: dexLabel,
    side,
    size,
    entry,
    mark,
    unrealizedPnl: upnl,
    unrealizedPnlPct: upnlPct,
    stop: null,
    takeProfit: null,
    hasStop: false,
  };
}

export async function fetchPortfolio(env, deps = {}) {
  const address = String(env.HL_ACCOUNT_ADDRESS || "").trim();
  if (!address) throw new Error("HL_ACCOUNT_ADDRESS not set");
  const fetchFn = deps.fetch || fetch;
  let subrequests = 0;
  const budget = PORTFOLIO_SUBREQUESTS;

  async function hl(body) {
    subrequests += 1;
    if (subrequests > budget) throw new Error("portfolio_subrequest_budget");
    return hlPost(fetchFn, body);
  }

  const mainSt = await hl({ type: "clearinghouseState", user: address });
  const xyzSt = await hl({ type: "clearinghouseState", user: address, dex: HIP3_DEX });
  const spotSt = await hl({ type: "spotClearinghouseState", user: address });
  let unified = null;
  try {
    const abs = await hl({ type: "userAbstraction", user: address });
    unified = parseUnifiedAccount(abs);
  } catch (e) {
    unified = null;
  }

  const av = computeAccountValue(mainSt, xyzSt, spotSt, unified);
  const ordersMain = await hl({ type: "frontendOpenOrders", user: address });
  const ordersXyz = await hl({ type: "frontendOpenOrders", user: address, dex: HIP3_DEX });
  const triggerOrders = [...(ordersMain || []), ...(ordersXyz || [])];

  const positions = [];
  for (const ap of (mainSt && mainSt.assetPositions) || []) {
    const pos = (ap && ap.position) || {};
    if (Math.abs(Number(pos.szi || 0)) <= 0) continue;
    positions.push(normalizePositionRow(pos, "main"));
  }
  for (const ap of (xyzSt && xyzSt.assetPositions) || []) {
    const pos = (ap && ap.position) || {};
    if (Math.abs(Number(pos.szi || 0)) <= 0) continue;
    positions.push(normalizePositionRow(pos, HIP3_DEX));
  }
  attachTriggersToPositions(positions, triggerOrders);

  return {
    account: address,
    accountValue: av.accountValue,
    accountBreakdown: av,
    fetchedAt: new Date().toISOString(),
    positions,
    subrequests,
    subrequest_budget: budget,
  };
}

export async function getCachedPortfolio(env, deps = {}) {
  const cache = deps.cache || caches.default;
  const cacheReq = new Request(PORTFOLIO_CACHE_KEY);
  const hit = await cache.match(cacheReq);
  if (hit) return hit.json();

  const payload = await fetchPortfolio(env, deps);
  const res = new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=" + PORTFOLIO_CACHE_TTL_SEC },
  });
  await cache.put(cacheReq, res.clone());
  return payload;
}

export async function handlePortfolioRequest(req, url, env, cors) {
  const jsonHeaders = { ...cors, "content-type": "application/json", "cache-control": "no-store" };
  if (url.pathname !== "/api/portfolio" || req.method !== "GET") {
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: jsonHeaders });
  }
  try {
    const payload = await getCachedPortfolio(env);
    return new Response(JSON.stringify(payload), {
      headers: { ...jsonHeaders, "cache-control": "public, max-age=" + PORTFOLIO_CACHE_TTL_SEC },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "Portfolio failed", message: String(e && e.message ? e.message : e) }), {
      status: 500,
      headers: jsonHeaders,
    });
  }
}