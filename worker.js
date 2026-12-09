import { withSecurity } from "./security.js";
import {
  authorizeScanRequest,
  runServerScan,
  ScanBudgetError,
  ScanPayloadTooLargeError,
  getDefaultXyzScanTickers,
  parseScanBodyTickers,
  requireScanBodyTickers,
} from "./scan-api.mjs";
import { handleJournalRequest } from "./journal-api.mjs";
import { handleBasketsRequest } from "./baskets-api.mjs";
import { handlePortfolioRequest } from "./portfolio-api.mjs";
import { enforceSiteAccess } from "./site-access.mjs";
import { handleScanBegin } from "./scan-begin.mjs";
import { handleCryptoRequest } from "./crypto-scan-api.mjs";
import universeData from "./universe.json";

const SCAN_ALLOWED_SYMBOLS = new Set(universeData.map((row) => row.symbol));
const FILES = {}; // BUILD_FILES
const ROUTES = {
  "/index.html": "index.html",
  "/": "index.html",
  "/board.js": "board.js",
  "/scan-scoring.browser.js": "scan-scoring.browser.js",
  "/scan-logic.js": "scan-logic.js",
  "/styles.css": "styles.css",
  "/rules.html": "rules.html",
  "/rules": "rules.html",
  "/rules-page.js": "rules-page.js",
  "/about.html": "about.html",
  "/about": "about.html",
  "/journal.html": "journal.html",
  "/journal": "journal.html",
  "/journal-page.js": "journal-page.js",
  "/baskets.html": "baskets.html",
  "/baskets": "baskets.html",
  "/baskets-page.js": "baskets-page.js",
  "/universe.json": "universe.json"
};

const ALLOW_ORIGIN = "*";

const active = new Map(); // ip -> count
const MAX_CONCURRENT = 12;

function ipOf(req) {
  return req.headers.get("cf-connecting-ip") || "0.0.0.0";
}

function acquire(ip) {
  const n = active.get(ip) || 0;
  if (n >= MAX_CONCURRENT) return false;
  active.set(ip, n + 1);
  return true;
}

function release(ip) {
  const n = (active.get(ip) || 1) - 1;
  if (n <= 0) active.delete(ip);
  else active.set(ip, n);
}

const cors = {
  "Access-Control-Allow-Origin": ALLOW_ORIGIN,
  "Access-Control-Allow-Headers": "content-type, authorization",
  "Access-Control-Allow-Methods": "GET,OPTIONS,POST,PATCH,DELETE",
};
const QUOTE_MODULES = "price,summaryDetail,defaultKeyStatistics,financialData,earningsHistory,calendarEvents,earnings";

const CACHE_TTL = 90; // seconds for yahoo/source responses

async function cachedFetch(request, upstreamFn) {
  const cache = caches.default;
  const cacheKey = new Request(request.url, request);
  let hit = await cache.match(cacheKey);
  if (hit) return hit;
  const res = await upstreamFn();
  if (res && res.ok) {
    const toCache = new Response(res.body, res);
    toCache.headers.set("Cache-Control", "public, max-age=" + CACHE_TTL);
    ctxWait(cache.put(cacheKey, toCache.clone()));
    return toCache;
  }
  return res;
}

function ctxWait(p) {
  // best-effort; ignore if no ctx
  if (typeof ctx !== "undefined" && ctx && ctx.waitUntil) ctx.waitUntil(p);
  else p.catch(() => {});
}


function cookieHeader(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie().slice() : [];
  if (!list.length) {
    const one = res.headers.get("set-cookie");
    if (one) list.push(one);
  }
  return list.map((c) => String(c).split(";")[0]).filter(Boolean).join("; ");
}

function mergeCookie(a, b) {
  return [a, b].filter(Boolean).join("; ");
}

let quoteSession = null;

function goodCrumb(crumb) {
  return !!crumb && crumb.length >= 6 && crumb.length <= 40 && crumb.indexOf(" ") === -1 && crumb.indexOf("<") === -1;
}

function decodeCrumb(raw) {
  return String(raw || "").replace(/\\u002F/g, "/").replace(/\\\//g, "/").trim();
}

async function yahooSession(force) {
  if (!force && quoteSession && Date.now() - quoteSession.at < 20 * 60 * 1000 && goodCrumb(quoteSession.crumb)) return quoteSession;
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const seed = await fetch("https://fc.yahoo.com", { headers: { "user-agent": ua, accept: "text/html" }, redirect: "manual" });
  let cookie = cookieHeader(seed);
  const crumbRes = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "user-agent": ua, cookie, accept: "*/*" }
  });
  let crumb = (await crumbRes.text()).trim();
  if (!goodCrumb(crumb)) {
    const page = await fetch("https://finance.yahoo.com/quote/AAPL", {
      headers: { "user-agent": ua, cookie, accept: "text/html" }
    });
    cookie = mergeCookie(cookie, cookieHeader(page));
    const html = await page.text();
    const m = html.match(/"crumb":"([^"]+)"/);
    crumb = m ? decodeCrumb(m[1]) : "";
  }
  if (!goodCrumb(crumb)) return { ua, cookie, crumb: "", at: 0 };
  quoteSession = { ua, cookie, crumb, at: Date.now() };
  return quoteSession;
}

async function yahooQuote(symbol) {
  let sess = await yahooSession(false);
  const headers = (s) => ({ "user-agent": s.ua, cookie: s.cookie, accept: "application/json" });
  const targetFor = (s) => "https://query2.finance.yahoo.com/v10/finance/quoteSummary/" + encodeURIComponent(symbol) + "?modules=" + QUOTE_MODULES + "&crumb=" + encodeURIComponent(s.crumb || "");
  let up = await fetch(targetFor(sess), { headers: headers(sess) });
  if (up.status === 401) {
    quoteSession = null;
    sess = await yahooSession(true);
    up = await fetch(targetFor(sess), { headers: headers(sess) });
  }
  return up;
}

async function yahooNews(symbol) {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const target = "https://query1.finance.yahoo.com/v1/finance/search?q=" + encodeURIComponent(symbol) + "&quotesCount=0&newsCount=8&enableFuzzyQuery=false";
  return fetch(target, { headers: { "user-agent": ua, accept: "application/json" } });
}


async function sourceProxy(src, symbol) {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const s = String(symbol || "").trim();
  if (src === "stockanalysis") {
    const path = "/stocks/" + s.toLowerCase().replace(/\./g, "-");
    const stats = await fetch("https://stockanalysis.com" + path + "/statistics/__data.json", { headers: { "user-agent": ua, accept: "application/json" } });
    const fin = await fetch("https://stockanalysis.com" + path + "/financials/?p=quarterly", { headers: { "user-agent": ua, accept: "text/html" } });
    return { stats: await stats.text(), financials: await fin.text() };
  }
  if (src === "cnbc") {
    const up = await fetch("https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=" + encodeURIComponent(s) + "&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1", { headers: { "user-agent": ua, accept: "application/json" } });
    return { cnbc: await up.text() };
  }
  if (src === "nasdaq") {
    const up = await fetch("https://api.nasdaq.com/api/quote/" + encodeURIComponent(s) + "/summary?assetclass=stocks", { headers: { "user-agent": ua, accept: "application/json" } });
    return { nasdaq: await up.text() };
  }
  return null;
}

const app = {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(req.url);

    const accessGate = await enforceSiteAccess(req, url, env, authorizeScanRequest);
    if (accessGate) return accessGate;

    if (url.pathname.startsWith("/api/journal")) {
      return handleJournalRequest(req, url, env, cors);
    }

    if (url.pathname.startsWith("/api/baskets")) {
      return handleBasketsRequest(req, url, env, cors, { ipOf });
    }

    if (url.pathname.startsWith("/api/portfolio")) {
      return handlePortfolioRequest(req, url, env, cors);
    }

    if (url.pathname === "/api/crypto") {
      if (req.method !== "GET") {
        return new Response(JSON.stringify({ error: "GET required" }), { status: 405, headers: { ...cors, "content-type": "application/json" } });
      }
      return handleCryptoRequest(req, env, cors);
    }

    // Cache layer for expensive upstream proxy routes
    if (url.pathname.startsWith("/yahoo/") || url.pathname.startsWith("/source")) {
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: "GET" });
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
      const ip = ipOf(req);
      if (!acquire(ip)) {
        return new Response(JSON.stringify({ error: "Too many concurrent requests" }), {
          status: 429,
          headers: { ...cors, "content-type": "application/json", "retry-after": "2" }
        });
      }
      try {
        // fall through to normal proxy handling; release in finally after response built
        req._releaseIp = ip;
      } catch (e) { release(ip); throw e; }
    }

    if (url.pathname === "/api/scan/universe") {
      if (req.method !== "GET") {
        return new Response(JSON.stringify({ error: "GET required" }), { status: 405, headers: { ...cors, "content-type": "application/json" } });
      }
      if (!authorizeScanRequest(req, env)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
      }
      try {
        const tickers = await getDefaultXyzScanTickers({
          fetch,
          cache: caches.default,
          allowedSymbols: SCAN_ALLOWED_SYMBOLS,
        });
        return new Response(JSON.stringify({ tickers, count: tickers.length }), {
          headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
        });
      } catch (e) {
        return new Response(JSON.stringify({ error: "Universe failed", message: String(e && e.message ? e.message : e) }), {
          status: 500,
          headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
        });
      }
    }

    if (url.pathname === "/api/scan") {
      if (req.method !== "POST") {
        return new Response(JSON.stringify({ error: "POST required" }), { status: 405, headers: { ...cors, "content-type": "application/json" } });
      }
      if (!authorizeScanRequest(req, env)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });
      }
      try {
        let bodyTickers = null;
        const rawBody = await req.text();
        if (rawBody && rawBody.trim()) {
          const parsed = JSON.parse(rawBody);
          if (parsed && parsed.tickers != null) {
            bodyTickers = parseScanBodyTickers(parsed.tickers);
          }
        }
        requireScanBodyTickers(bodyTickers);
        const payload = await runServerScan(
          {
            fetchQuote: async (symbol) => {
            const up = await yahooQuote(symbol);
            if (!up.ok) throw new Error("quote " + symbol + " " + up.status);
            return up.json();
          },
          fetchChart: async (symbol) => {
            const target =
              "https://query1.finance.yahoo.com/v8/finance/chart/" +
              encodeURIComponent(symbol) +
              "?range=1y&interval=1d&events=div%7Csplit%7Cearn";
            const up = await fetch(target, { headers: { "user-agent": "Mozilla/5.0" } });
            if (!up.ok) throw new Error("chart " + symbol + " " + up.status);
            return up.json();
          },
          fetchNews: async (symbol) => {
            const up = await yahooNews(symbol);
            if (!up.ok) return {};
            return up.json();
          },
          },
          { tickers: bodyTickers },
        );
        return new Response(JSON.stringify(payload), {
          headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
        });
      } catch (e) {
        if (e instanceof SyntaxError || (e && e.message && /invalid ticker|tickers must/.test(String(e.message)))) {
          return new Response(JSON.stringify({ error: "Bad request", message: String(e.message) }), {
            status: 400,
            headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
          });
        }
        if (e instanceof ScanPayloadTooLargeError) {
          return new Response(JSON.stringify({ error: e.message, detail: e.detail }), {
            status: 413,
            headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
          });
        }
        if (e instanceof ScanBudgetError) {
          return new Response(JSON.stringify({ error: e.message, detail: e.detail }), {
            status: 507,
            headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
          });
        }
        return new Response(JSON.stringify({ error: "Scan failed", message: String(e && e.message ? e.message : e) }), {
          status: 500,
          headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" },
        });
      }
    }

    if (url.pathname === "/scan/begin") {
      const begin = await handleScanBegin(req, env, { authorizeBearer: authorizeScanRequest, ipOf });
      const headers = { ...cors, "content-type": "application/json", "cache-control": "no-store" };
      if (begin.retryAfter != null) headers["retry-after"] = String(begin.retryAfter);
      return new Response(JSON.stringify(begin.body), { status: begin.status, headers });
    }

    if (url.pathname.startsWith("/yahoo/chart")) {
      const symbol = url.searchParams.get("symbol") || "AAPL";
      const range = url.searchParams.get("range") || "1y";
      const interval = url.searchParams.get("interval") || "1d";
      const target = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(symbol) + "?range=" + encodeURIComponent(range) + "&interval=" + encodeURIComponent(interval) + "&events=div%7Csplit%7Cearn";
      const up = await fetch(target, { headers: { "user-agent": "Mozilla/5.0" } });
      const body = await up.text();
      const res = new Response(body, { status: up.status, headers: { ...cors, "content-type": "application/json", "cache-control": "public, max-age=90" } });
      if (up.ok && ctx) ctx.waitUntil(caches.default.put(new Request(url.toString(), { method: "GET" }), res.clone()));
      if (req._releaseIp) release(req._releaseIp);
      return res;
    }
    if (url.pathname.startsWith("/yahoo/quote")) {
      const symbol = url.searchParams.get("symbol") || url.searchParams.get("symbols") || "AAPL";
      const up = await yahooQuote(symbol);
      const body = await up.text();
      const res = new Response(body, { status: up.status, headers: { ...cors, "content-type": "application/json", "cache-control": "public, max-age=90" } });
      if (up.ok && ctx) ctx.waitUntil(caches.default.put(new Request(url.toString(), { method: "GET" }), res.clone()));
      if (req._releaseIp) release(req._releaseIp);
      return res;
    }
    if (url.pathname.startsWith("/yahoo/news")) {
      const symbol = url.searchParams.get("symbol") || url.searchParams.get("q") || "AAPL";
      const up = await yahooNews(symbol);
      const body = await up.text();
      const res = new Response(body, { status: up.status, headers: { ...cors, "content-type": "application/json", "cache-control": "public, max-age=90" } });
      if (up.ok && ctx) ctx.waitUntil(caches.default.put(new Request(url.toString(), { method: "GET" }), res.clone()));
      if (req._releaseIp) release(req._releaseIp);
      return res;
    }
    if (url.pathname.startsWith("/source")) {
      const symbol = url.searchParams.get("symbol") || "AAPL";
      const src = url.searchParams.get("src") || "stockanalysis";
      const data = await sourceProxy(src, symbol);
      const res = new Response(JSON.stringify(data || {}), { headers: { ...cors, "content-type": "application/json", "cache-control": "public, max-age=90" } });
      if (ctx) ctx.waitUntil(caches.default.put(new Request(url.toString(), { method: "GET" }), res.clone()));
      if (req._releaseIp) release(req._releaseIp);
      return res;
    }
    const name = ROUTES[url.pathname] || "index.html";
    const file = FILES[name];
    if (!file) return new Response("scan proxy", { headers: cors });
    return new Response(file.body, { headers: { ...cors, "content-type": file.mime, "cache-control": "no-store" } });
  },
};

// 2026-10-25: per-IP rate limits on the upstream proxy routes (open CORS relay), scanner jail + canary, sec logs.
function classify(url) {
  return /^\/(yahoo|source)/.test(url.pathname) ? "heavy" : "static";
}
export default { fetch: withSecurity(app.fetch.bind(app), { appName: "Finance Scan", classify }) };
