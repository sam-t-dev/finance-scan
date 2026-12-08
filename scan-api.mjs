import { DEFAULT_RULES, fiveChecks, fundamentalCell, scorePassingRow } from "./scan-scoring.mjs";

/** Hard budgets — must stay within Yahoo proxy rate limits and Worker CPU. */
export const SCAN_MAX_UNIVERSE = 1000;
export const SCAN_REQUESTS_PER_SYMBOL = 3;
export const SCAN_MAX_SUBREQUESTS = 1050;
export const SCAN_MAX_CPU_MS = 25_000;
export const SCAN_CONCURRENCY = 4;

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

/**
 * @param {object} deps
 * @param {() => Promise<object>} deps.loadUniverse
 * @param {(symbol: string) => Promise<object>} deps.fetchQuote
 * @param {(symbol: string) => Promise<object>} deps.fetchChart
 * @param {(symbol: string) => Promise<object>} deps.fetchNews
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

  const universe = await deps.loadUniverse();
  const list = Array.isArray(universe) ? universe.slice(0, SCAN_MAX_UNIVERSE) : [];
  const needed = list.length * SCAN_REQUESTS_PER_SYMBOL;
  if (needed > SCAN_MAX_SUBREQUESTS) {
    throw new ScanBudgetError("Universe too large for subrequest budget", {
      symbols: list.length,
      needed,
      limit: SCAN_MAX_SUBREQUESTS,
    });
  }

  const passes = [];
  const queue = list.slice();
  let done = 0;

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
    done += 1;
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
    const allThree = row.loosePass && row.tightPass && scored.baby === "buy";
    results.push({
      ticker: row.symbol,
      confidence: scored.confidence,
      checks: scored.checks,
      last_price: scored.last_price,
      atr: scored.atr,
      suggested_stop: scored.suggested_stop,
      suggested_target: scored.suggested_target,
      notes: scored.notes,
      _allThree: allThree,
    });
  }

  results.sort((a, b) => b.confidence - a.confidence);
  return {
    scan_time: new Date(nowMs).toISOString(),
    results: results.map(({ _allThree, ...r }) => r),
  };
}

export function authorizeScanRequest(req, env) {
  const auth = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  const token = env && env.SCAN_API_TOKEN;
  if (!token || !m || m[1] !== token) return false;
  return true;
}