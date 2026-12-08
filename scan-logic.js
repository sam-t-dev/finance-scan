/* Scoring primitives live in scan-scoring.browser.js (source: scan-scoring.mjs). */
const PAGE_SIZE = 100;

const CONFIDENCE_BLURB = "Percent of 6 tight and 6 technical checks. Halved if an event is inside 5 days or a material headline from the last 5 days (earnings, oil, interest rates, an AI or sector-wide move, guidance, lawsuit, downgrade). A beat in the last 5 days adds 10; a miss subtracts 10.";

function loadRules() {
  try {
    const s = JSON.parse(localStorage.getItem("scan-rules") || "null");
    if (s && s.loose) {
      const base = JSON.parse(JSON.stringify(DEFAULT_RULES));
      const baby = Object.assign(base.babypips, s.babypips || {});
      if (!s.babypips || s.babypips.rewardBars == null) {
        baby.pullbackPct = base.babypips.pullbackPct;
        baby.rrMin = base.babypips.rrMin;
        baby.rewardBars = base.babypips.rewardBars;
      }
      return Object.assign(base, s, { babypips: baby });
    }
  } catch (e) {}
  return JSON.parse(JSON.stringify(DEFAULT_RULES));
}

function metricValues(row, closes, rules) {
  const L = rules.loose, T = rules.tight, B = rules.babypips;
  const pe = num(row.summaryDetail && row.summaryDetail.trailingPE);
  const peg = num(row.defaultKeyStatistics && row.defaultKeyStatistics.pegRatio);
  const deRaw = num(row.financialData && row.financialData.debtToEquity);
  const de = deRaw != null ? deRaw / 100 : null;
  const yoy = num(row.financialData && row.financialData.revenueGrowth);
  const fpe = num((row.summaryDetail && row.summaryDetail.forwardPE) || (row.defaultKeyStatistics && row.defaultKeyStatistics.forwardPE));
  const r = rsi(closes, 14);
  const eps = epsBeatRatio(row);
  const qoq = qoqRevenue(row);
  const ma20 = sma(closes, 20), ma50 = sma(closes, 50), s20 = slope(closes, 20, 5);
  const pack = weekPlus(closes, rules);
  return {
    loose: {
      pe: pe, peg: peg, ma20: ma20, ma50: ma50, slope20: s20, eps: eps, de: de, yoy: yoy,
      peOk: pe != null && pe < L.pe, pegOk: peg != null && peg < L.peg,
      maOk: ma20 != null && ma50 != null && s20 != null && ma20 > ma50 && s20 > 0,
      epsOk: eps != null && eps > L.epsBeat, deOk: de != null && de < L.de, yoyOk: yoy != null && yoy > L.yoy
    },
    tight: {
      pe: pe, fpe: fpe, rsi: r, de: de, eps: eps, qoq: qoq,
      peOk: pe != null && pe < T.pe, fpeOk: fpe != null && fpe < T.fpe,
      rsiOk: r != null && r >= T.rsiLow && r <= T.rsiHigh,
      deOk: de != null && de < T.de, epsOk: T.epsBeat === "no" || (eps != null && eps > 0),
      qoqOk: qoq != null && qoq > T.qoq
    },
    tech: pack
  };
}

function fmtEta(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m <= 0) return r + "s";
  return m + "m " + r + "s";
}

function etaLine(ms) {
  return "Estimated time of completion " + fmtEta(ms);
}

function shouldPaintEta(now, last, force) {
  if (force) return true;
  if (last == null) return true;
  return now - last >= 5000;
}

function pageWindow(len, page, pageSize) {
  const size = pageSize || PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(len / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  return { pages, page: p, start: p * size, end: Math.min(len, p * size + size) };
}

function pageLabel(pageIndex, pages, count) {
  return "page " + (pageIndex + 1) + " of " + pages + " · " + count;
}

function eventSortKey(ev, up) {
  if (!ev || ev.days == null) return [2, 0];
  if (up) {
    if (ev.days >= 0) return [0, ev.days];
    return [1, -ev.days];
  }
  if (ev.days < 0) return [0, ev.days];
  return [1, -ev.days];
}

function compareRows(a, b, key, dir) {
  const up = dir !== "down";
  const tie = (a.order || 0) - (b.order || 0);
  if (key === "ticker") return (up ? 1 : -1) * a.symbol.localeCompare(b.symbol) || tie;
  if (key === "name") return (up ? 1 : -1) * a.name.localeCompare(b.name) || tie;
  if (key === "loose" || key === "tight") {
    const field = key === "loose" ? "loosePass" : "tightPass";
    const rank = (row) => row[field] ? 0 : 1;
    const d = rank(a) - rank(b);
    return (up ? d : -d) || tie;
  }
  if (key === "tech") {
    const order = { buy: 0, hold: 1, sell: 2 };
    const rank = (row) => row.baby && order[row.baby] != null ? order[row.baby] : 9;
    if (rank(a) === 9 && rank(b) === 9) return tie;
    if (rank(a) === 9) return 1;
    if (rank(b) === 9) return -1;
    const d = rank(a) - rank(b);
    return (up ? d : -d) || tie;
  }
  if (key === "confidence") {
    if (a.confidence == null && b.confidence == null) return tie;
    if (a.confidence == null) return 1;
    if (b.confidence == null) return -1;
    const d = a.confidence - b.confidence;
    return (up ? d : -d) || tie;
  }
  if (key === "size") {
    const order = { low: 0, medium: 1, high: 2 };
    const rank = (row) => row.size && order[row.size] != null ? order[row.size] : 9;
    if (rank(a) === 9 && rank(b) === 9) return tie;
    if (rank(a) === 9) return 1;
    if (rank(b) === 9) return -1;
    const d = rank(a) - rank(b);
    return (up ? d : -d) || tie;
  }
  if (key === "event") {
    const ka = eventSortKey(a.event, up);
    const kb = eventSortKey(b.event, up);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    return ka[1] - kb[1] || tie;
  }
  if (key === "news") {
    const days = (row) => row.news && row.news.days != null ? row.news.days : null;
    if (days(a) == null && days(b) == null) return tie;
    if (days(a) == null) return 1;
    if (days(b) == null) return -1;
    const d = days(a) - days(b);
    return (up ? d : -d) || tie;
  }
  return tie;
}

function explainPack(closes, rules) {
  const pack = weekPlus(closes, rules);
  const b = rules.babypips;
  const lines = [];
  lines.push(pack.signal === "buy" ? "Buy, because the week-plus checklist cleared." : pack.signal === "sell" ? "Sell, because price is under the 50-day and under the 200-day." : "Hold, because at least one entry box failed.");
  lines.push("Price is " + pack.last.toFixed(2) + ". The 50-day is " + (pack.trend ? pack.trend.toFixed(2) : "missing") + " and the 200-day is " + (pack.higher ? pack.higher.toFixed(2) : "missing") + ".");
  lines.push(pack.trendSlope > 0 ? "The 50-day is rising, so the trend gate passes." : "The 50-day is not rising, so the trend gate fails.");
  lines.push(pack.dist != null && pack.dist >= 0 && pack.dist <= b.pullbackPct ? "It is " + pack.dist.toFixed(1) + "% above the 50-day, inside the " + b.pullbackPct + "% pullback band." : "It is " + (pack.dist == null ? "not" : pack.dist.toFixed(1) + "%") + " above the 50-day, outside the " + b.pullbackPct + "% pullback band.");
  lines.push(pack.r != null && pack.r >= b.rsiMin && pack.r <= b.rsiChase ? "RSI is " + pack.r.toFixed(0) + ", not chased." : "RSI is " + (pack.r == null ? "missing" : pack.r.toFixed(0)) + ", outside " + b.rsiMin + " to " + b.rsiChase + ".");
  lines.push("Stop is a close under the 50-day, " + pack.risk.toFixed(2) + " away. The " + pack.bars + "-session high is " + pack.swingHigh.toFixed(2) + ", " + pack.reward.toFixed(2) + " above. Reward to risk is " + pack.rr.toFixed(1) + " against a minimum of " + b.rrMin + ".");
  pack.lines = lines;
  return pack;
}

const SCAN_STORE = "scan-stocks-v1";
const SCAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function scanSavedFresh(savedAt, now) {
  if (savedAt == null || now == null) return false;
  const t = Number(savedAt);
  const n = Number(now);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return false;
  const age = n - t;
  return age >= 0 && age < SCAN_MAX_AGE_MS;
}

function savedScanLine(savedAt, now) {
  const t = Number(savedAt);
  const n = Number(now);
  const age = Number.isFinite(t) && Number.isFinite(n) ? Math.max(0, n - t) : 0;
  const hours = Math.floor(age / 3600000);
  if (hours < 1) return "Saved scan, less than 1 hour old";
  if (hours === 1) return "Saved scan, 1 hour old";
  return "Saved scan, " + hours + " hours old";
}

function sumLastVolumes(volumes, days) {
  const nums = (volumes || []).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  const slice = nums.slice(-(days || 7));
  if (!slice.length) return null;
  let s = 0;
  for (let i = 0; i < slice.length; i++) s += slice[i];
  return s;
}

function topByTraded(list, limit) {
  return list.slice().sort((a, b) => (b.traded || 0) - (a.traded || 0) || String(a.symbol).localeCompare(String(b.symbol))).slice(0, limit);
}

function sortByTraded(list, dir) {
  const sign = dir === "up" ? 1 : -1;
  return list.slice().sort((a, b) => sign * ((a.traded || 0) - (b.traded || 0)) || String(a.symbol).localeCompare(String(b.symbol)));
}

function searchUniverse(list, q) {
  const s = String(q || "").trim().toLowerCase();
  if (s.length < 3) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const sym = String(item.symbol || "").toLowerCase();
    const name = String(item.name || "").toLowerCase();
    if (sym.indexOf(s) !== -1 || name.indexOf(s) !== -1) out.push(item);
    if (out.length >= 12) break;
  }
  return out;
}

function formatVolume(n) {
  if (n == null || !Number.isFinite(n)) return "";
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(0) + "K";
  return String(Math.round(n));
}

function zoomWindow(start, end, len, t, zoomIn) {
  const span = Math.max(1, end - start);
  const anchorT = t == null ? 0.5 : t;
  let nspan = Math.round(span * (zoomIn ? 0.8 : 1.25));
  if (nspan < 15) nspan = 15;
  if (nspan > len) nspan = len;
  const anchor = start + span * anchorT;
  let ns = Math.round(anchor - nspan * anchorT);
  let ne = ns + nspan;
  if (ns < 0) { ne -= ns; ns = 0; }
  if (ne > len) { ns -= ne - len; ne = len; }
  if (ns < 0) ns = 0;
  return { start: ns, end: ne };
}

function panWindow(start, end, len, bars) {
  let ns = start + bars;
  let ne = end + bars;
  const span = end - start;
  if (ns < 0) { ns = 0; ne = span; }
  if (ne > len) { ne = len; ns = len - span; }
  if (ns < 0) ns = 0;
  return { start: ns, end: ne };
}

function scanPayload(passes, page, sortKey, sortDir) {
  return {
    passes: (passes || []).map((r) => ({
      order: r.order,
      symbol: r.symbol,
      name: r.name,
      loosePass: !!r.loosePass,
      tightPass: !!r.tightPass,
      looseState: r.looseState || null,
      tightState: r.tightState || null,
      baby: r.baby || "",
      confidence: r.confidence == null ? null : r.confidence,
      size: r.size || null,
      event: r.event || null,
      news: r.news || null
    })),
    page: page || 0,
    sortKey: sortKey || null,
    sortDir: sortDir || "up"
  };
}


function quoteFromChart(chart) {
  const res = chart && chart.chart && chart.chart.result && chart.chart.result[0];
  if (!res) return null;
  const meta = res.meta || {};
  const raw = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
  const closes = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] != null && Number.isFinite(Number(raw[i]))) closes.push(Number(raw[i]));
  }
  const last = Number.isFinite(Number(meta.regularMarketPrice)) ? Number(meta.regularMarketPrice) : (closes.length ? closes[closes.length - 1] : null);
  if (last == null) return null;
  let pct = Number.isFinite(Number(meta.regularMarketChangePercent)) ? Number(meta.regularMarketChangePercent) : null;
  let chg = null;
  if (pct != null && pct !== -100) {
    const prev = last / (1 + pct / 100);
    if (Number.isFinite(prev)) chg = last - prev;
  }
  if ((chg == null || pct == null) && closes.length >= 2) {
    const prevBar = closes[closes.length - 2];
    const lastBar = closes[closes.length - 1];
    const aligned = Math.abs(lastBar - last) <= Math.max(0.02, Math.abs(last) * 0.0005);
    if (aligned && prevBar) {
      if (chg == null) chg = last - prevBar;
      if (pct == null) pct = ((last - prevBar) / prevBar) * 100;
    }
  }
  return { last: last, chg: chg, pct: pct };
}

function formatDayMove(chg, pct) {
  if (chg == null || pct == null || !Number.isFinite(Number(chg)) || !Number.isFinite(Number(pct))) return "";
  const amt = (chg > 0 ? "+" : "") + Number(chg).toFixed(2);
  const p = (pct > 0 ? "+" : "") + Number(pct).toFixed(2) + "%";
  return amt + " " + p;
}

function yahooQuoteUrl(symbol) {
  return "https://finance.yahoo.com/quote/" + encodeURIComponent(symbol);
}

function fundamentalLabel(state) {
  if (state === "pass") return "pass";
  if (state === "fail") return "fail";
  if (state === "missing") return "no data";
  return "\u2014";
}

function parseStatNumber(v) {
  if (v == null) return null;
  const raw = String(v).trim();
  const pct = /%$/.test(raw);
  const s = raw.replace(/[$,]/g, "").replace(/%/g, "").trim();
  if (!s || /^n\/?a$/i.test(s) || s === "-" || s === "\u2014") return null;
  let n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (pct) n = n / 100;
  return n;
}

function grabQuotedStat(text, id) {
  const src = String(text || "");
  const re = new RegExp('"' + id + '"\\s*,\\s*"[^"]{0,80}"\\s*,\\s*"([^"]+)"');
  const m = src.match(re);
  if (m) return parseStatNumber(m[1]);
  const re2 = new RegExp('"' + id + '"\\s*:\\s*(-?[0-9]+(?:\\.[0-9]+)?)');
  const m2 = src.match(re2);
  if (m2) return parseStatNumber(m2[1]);
  return null;
}

function parseStockAnalysisStats(text) {
  return {
    pe: grabQuotedStat(text, "pe"),
    peg: grabQuotedStat(text, "pegRatio"),
    fpe: grabQuotedStat(text, "peForward"),
    de: grabQuotedStat(text, "debtEquity"),
    epsBeat: grabQuotedStat(text, "epsSurprise") != null ? grabQuotedStat(text, "epsSurprise") : grabQuotedStat(text, "epsBeat")
  };
}

function revenueGrowthFromSeries(revenues) {
  const nums = (revenues || []).map(Number).filter((n) => Number.isFinite(n));
  if (nums.length < 2 || !nums[1]) return { yoy: null, qoq: null };
  const qoq = (nums[0] - nums[1]) / Math.abs(nums[1]);
  const yoy = nums.length >= 5 && nums[4] ? (nums[0] - nums[4]) / Math.abs(nums[4]) : null;
  return { yoy, qoq };
}

function revenueGrowthFromText(text) {
  const m = String(text || "").match(/revenue\s*:\s*\[([0-9,\s.eE+-]+)\]/);
  if (!m) return { yoy: null, qoq: null };
  const nums = m[1].split(",").map((part) => Number(part.trim())).filter((n) => Number.isFinite(n));
  return revenueGrowthFromSeries(nums);
}

function buildSecondSource(statsText, finText) {
  if (!statsText && !finText) return null;
  const stats = parseStockAnalysisStats(statsText || "");
  const growth = revenueGrowthFromText(finText || "");
  const out = {
    pe: stats.pe,
    peg: stats.peg,
    fpe: stats.fpe,
    de: stats.de,
    epsBeat: stats.epsBeat,
    yoy: growth.yoy,
    qoq: growth.qoq
  };
  const any = ["pe", "peg", "fpe", "de", "epsBeat", "yoy", "qoq"].some((k) => out[k] != null);
  return any ? out : null;
}

function secondSourceAgrees(kind, second, rules) {
  if (!second) return false;
  if (kind === "tight") {
    const t = rules.tight;
    const need = ["pe", "fpe", "de", "qoq"];
    if (t.epsBeat !== "no") need.push("epsBeat");
    for (let i = 0; i < need.length; i++) {
      if (second[need[i]] == null || !Number.isFinite(Number(second[need[i]]))) return false;
    }
    const epsOk = t.epsBeat === "no" ? true : second.epsBeat > 0;
    return second.pe < t.pe && second.fpe < t.fpe && second.de < t.de && second.qoq > t.qoq && epsOk;
  }
  const L = rules.loose;
  const need = ["pe", "peg", "epsBeat", "de", "yoy"];
  for (let i = 0; i < need.length; i++) {
    if (second[need[i]] == null || !Number.isFinite(Number(second[need[i]]))) return false;
  }
  return second.pe < L.pe && second.peg < L.peg && second.epsBeat > L.epsBeat && second.de < L.de && second.yoy > L.yoy;
}

function applySecondSource(state, kind, second, rules) {
  if (state !== "pass") return state;
  return secondSourceAgrees(kind, second, rules) ? "pass" : "unconfirmed";
}

function stockAnalysisUrls(symbol) {
  const sym = String(symbol || "").trim();
  if (!sym || /[=^]/.test(sym)) return null;
  const ax = /^([A-Za-z0-9-]+)\.AX$/i.exec(sym);
  const path = ax ? "/quote/asx/" + ax[1].toLowerCase() : "/stocks/" + sym.toLowerCase().replace(/\./g, "-");
  return {
    stats: "https://stockanalysis.com" + path + "/statistics/__data.json",
    financials: "https://stockanalysis.com" + path + "/financials/?p=quarterly"
  };
}

function sleeveSymbols(cat) {
  if (cat === "ETFs") return ["NDQ.AX", "AINF.AX", "IVV.AX", "CURE.AX"];
  if (cat === "Commodities") return ["GC=F", "CL=F", "HG=F", "SI=F"];
  return [];
}

function isSleeveSymbol(symbol) {
  const s = String(symbol || "");
  return sleeveSymbols("ETFs").indexOf(s) !== -1 || sleeveSymbols("Commodities").indexOf(s) !== -1;
}

function usesStockFundamentals(cat) {
  return cat !== "ETFs" && cat !== "Commodities";
}
