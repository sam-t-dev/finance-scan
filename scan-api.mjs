import { DEFAULT_RULES, fiveChecks, fundamentalCell, scorePassingRow } from "./scan-scoring.mjs";

/** Hard budgets — must stay within Yahoo proxy rate limits and Worker CPU. */
export const SCAN_MAX_TICKERS = 300;
export const SCAN_REQUESTS_PER_SYMBOL = 3;
export const SCAN_MAX_SUBREQUESTS = 1050;
export const SCAN_MAX_CPU_MS = 25_000;
export const SCAN_CONCURRENCY = 4;
export const HIP3_DEX_PREFIX = "xyz:";
export const HL_INFO_URL = "https://api.hyperliquid.xyz/info";
export const SCAN_UNIVERSE_CACHE_TTL_SEC = 12 * 60 * 60;
export const SCAN_UNIVERSE_CACHE_KEY = "https://scan-internal/local/hl-xyz-tickers/v1";

const UPPER_ALNUM = /^[A-Z0-9]+$/;

function parseChartSeries(chartJson) {
  const res = chartJson && chartJson.chart && chartJson.chart.result && chartJson.chart.result[0];
  if (!res) return null;
  const q = res.indicators && res.indicators.quote && res.indicators.quote[0];
  const rawC = (q && q.close) || [];
  const rawH = (q && q.high) || [];
  const rawL = (q && q.low) || [];
  const closes = [];
  const highs = [];
  const lows = [];
  for (let i = 0; i < rawC.length; i++) {
    if (rawC[i] == null || !Number.isFinite(Number(rawC[i]))) continue;
    closes.push(Number(rawC[i]));
    highs.push(rawH[i] != null ? Number(rawH[i]) : Number(rawC[i]));
    lows.push(rawL[i] != null ? Number(rawL[i]) : Number(rawC[i]));
  }
  if (closes.length < 50) return null;
  return { closes, highs, lows, events: res.events || null };
}

function quoteBody(row) {
  return (row && row.quoteSummary && row.quoteSummary.result && row.quoteSummary.result[0]) || {};
}

export class ScanBudgetError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "ScanBudgetError";
    this.detail = detail;
  }
}

export function isUpperAlnumTicker(sym) {
  return typeof sym === "string" && sym.length > 0 && UPPER_ALNUM.test(sym);
}

/** @param {unknown} raw */
export function parseScanBodyTickers(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error("tickers must be an array");
  if (raw.length > SCAN_MAX_TICKERS) {
    throw new ScanBudgetError("Too many tickers in request body", { count: raw.length, limit: SCAN_MAX_TICKERS });
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const sym = String(item || "")
      .trim()
      .toUpperCase();
    if (!isUpperAlnumTicker(sym)) throw new Error("invalid ticker: " + item);
    if (seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
  }
  return out;
}

export function checkSubrequestBudget(tickerCount) {
  const needed = tickerCount * SCAN_REQUESTS_PER_SYMBOL;
  if (needed > SCAN_MAX_SUBREQUESTS) {
    throw new ScanBudgetError("Scan subrequest budget exceeded", {
      symbols: tickerCount,
      needed,
      limit: SCAN_MAX_SUBREQUESTS,
    });
  }
}

export async function fetchHlXyzMeta(fetchFn) {
  const up = await fetchFn(HL_INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "meta", dex: "xyz" }),
  });
  if (!up.ok) throw new Error("hyperliquid meta " + up.status);
  return up.json();
}

/**
 * @param {object} meta
 * @param {Set<string>} allowedSymbols symbols the Yahoo scan universe supports
 */
export function tickersFromHlXyzMeta(meta, allowedSymbols) {
  const universe = (meta && meta.universe) || [];
  const out = [];
  for (const row of universe) {
    const name = row && row.name;
    if (typeof name !== "string" || !name.startsWith(HIP3_DEX_PREFIX)) continue;
    const sym = name.slice(HIP3_DEX_PREFIX.length).toUpperCase();
    if (!isUpperAlnumTicker(sym)) continue;
    if (allowedSymbols && !allowedSymbols.has(sym)) continue;
    out.push(sym);
  }
  return out;
}

/**
 * @param {{ fetch: typeof fetch, cache: Cache, allowedSymbols: Set<string> }} opts
 */
export async function getDefaultXyzScanTickers(opts) {
  const cache = opts.cache;
  const cacheReq = new Request(SCAN_UNIVERSE_CACHE_KEY);
  const hit = await cache.match(cacheReq);
  if (hit) return hit.json();

  const meta = await fetchHlXyzMeta(opts.fetch);
  const tickers = tickersFromHlXyzMeta(meta, opts.allowedSymbols);
  const res = new Response(JSON.stringify(tickers), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=" + SCAN_UNIVERSE_CACHE_TTL_SEC },
  });
  await cache.put(cacheReq, res.clone());
  return tickers;
}

function symbolsFromUniverse(universe) {
  if (!Array.isArray(universe)) return [];
  return universe.map((row) => (typeof row === "string" ? row : row && row.symbol)).filter(Boolean);
}

/**
 * @param {object} deps
 * @param {(symbol: string) => Promise<object>} deps.fetchQuote
 * @param {(symbol: string) => Promise<object>} deps.fetchChart
 * @param {(symbol: string) => Promise<object>} deps.fetchNews
 * @param {() => Promise<object[]|string[]>} [deps.loadUniverse]
 */
export async function runServerScan(deps, options = {}) {
  const rules = options.rules || DEFAULT_RULES;
  const nowMs = options.nowMs == null ? Date.now() : options.nowMs;
  const started = Date.now();
  let subrequests = 0;

  function checkBudget(label) {
    if (subrequests > SCAN_MAX_SUBREQUESTS) {
      throw new ScanBudgetError("Scan subrequest budget exceeded", { subrequests, limit: SCAN_MAX_SUBREQUESTS, at: label });
    }
    if (Date.now() - started > SCAN_MAX_CPU_MS) {
      throw new ScanBudgetError("Scan CPU time budget exceeded", { elapsedMs: Date.now() - started, limit: SCAN_MAX_CPU_MS, at: label });
    }
  }

  let symbols;
  if (options.tickers) {
    symbols = options.tickers;
  } else if (deps.loadUniverse) {
    symbols = symbolsFromUniverse(await deps.loadUniverse());
  } else {
    symbols = [];
  }

  checkSubrequestBudget(symbols.length);

  const list = symbols.map((symbol) => ({ symbol }));

  const passes = [];
  const queue = list.slice();

  async function scanOne(item) {
    checkBudget("before:" + item.symbol);
    subrequests += 1;
    const quoteRaw = await deps.fetchQuote(item.symbol);
    checkBudget("quote:" + item.symbol);
    subrequests += 1;
    const chartRaw = await deps.fetchChart(item.symbol);
    checkBudget("chart:" + item.symbol);
    subrequests += 1;
    const newsRaw = await deps.fetchNews(item.symbol);
    checkBudget("news:" + item.symbol);

    const quote = quoteBody(quoteRaw);
    const series = parseChartSeries(chartRaw);
    if (!series) return;
    const loose = fiveChecks(quote, series.closes, rules);
    const passed = loose.filter(Boolean).length;
    if (passed < 4) return;

    passes.push({
      symbol: item.symbol,
      quote,
      series,
      newsRaw,
      loosePass: passed === 5,
      tightPass: fundamentalCell("tight", quote, series.closes, rules) === "pass",
    });
  }

  async function pump() {
    while (queue.length) {
      const item = queue.shift();
      await scanOne(item);
    }
  }

  await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, pump));

  const results = [];
  for (const row of passes) {
    checkBudget("score:" + row.symbol);
    const scored = scorePassingRow({
      quote: row.quote,
      closes: row.series.closes,
      highs: row.series.highs,
      lows: row.series.lows,
      chartEvents: row.series.events,
      newsPayload: row.newsRaw,
      rules,
      nowMs,
      loosePass: row.loosePass,
      tightPass: row.tightPass,
    });
    results.push({
      ticker: row.symbol,
      confidence: scored.confidence,
      checks: scored.checks,
      last_price: scored.last_price,
      atr: scored.atr,
      suggested_stop: scored.suggested_stop,
      suggested_target: scored.suggested_target,
      notes: scored.notes,
    });
  }

  results.sort((a, b) => b.confidence - a.confidence);
  return {
    scan_time: new Date(nowMs).toISOString(),
    ticker_count: symbols.length,
    results,
  };
}

export function authorizeScanRequest(req, env) {
  const auth = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  const token = env && env.SCAN_API_TOKEN;
  if (!token || !m || !m[1]) return false;
  return m[1] === token;
}