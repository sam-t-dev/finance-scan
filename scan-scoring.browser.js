/* Generated from scan-scoring.mjs + scan-swing-levels.mjs — run: node scripts/build-scoring-browser.mjs */
(function (root) {
  /** Swing support/resistance (same rules as tools/swing_levels.py). */
  
  const SWING_LOOKBACK = 3;
  const SWING_SEARCH_BARS = 60;
  const STOP_BUFFER_ATR = 0.3;
  const ATR_FALLBACK_MULT = 1.5;
  const MIN_RR = 2.0;
  
  function isPivotLow(lows, i, lookback = SWING_LOOKBACK) {
    if (i < lookback || i >= lows.length - lookback) return false;
    const v = lows[i];
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (lows[j] <= v) return false;
    }
    return true;
  }
  
  function isPivotHigh(highs, i, lookback = SWING_LOOKBACK) {
    if (i < lookback || i >= highs.length - lookback) return false;
    const v = highs[i];
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (highs[j] >= v) return false;
    }
    return true;
  }
  
  function latestPivotLow(lows, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
    if (lows.length < 2 * lookback + 1) return null;
    const end = Math.max(lookback, lows.length - search);
    for (let i = lows.length - 1 - lookback; i >= end; i--) {
      if (isPivotLow(lows, i, lookback)) return lows[i];
    }
    return null;
  }
  
  function latestPivotHigh(highs, lookback = SWING_LOOKBACK, search = SWING_SEARCH_BARS) {
    if (highs.length < 2 * lookback + 1) return null;
    const end = Math.max(lookback, highs.length - search);
    for (let i = highs.length - 1 - lookback; i >= end; i--) {
      if (isPivotHigh(highs, i, lookback)) return highs[i];
    }
    return null;
  }
  
  function signalToSide(signal) {
    if (signal === "buy") return "long";
    if (signal === "sell") return "short";
    return null;
  }
  
  /**
   * Side-aware stop/target for API scan rows.
   * @returns {{ side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note }}
   */
  function scanTradeLevels({ side, price, atr, highs, lows }) {
    const support = latestPivotLow(lows);
    const resistance = latestPivotHigh(highs);
    let suggested_stop = null;
    let suggested_target = null;
    let stop_basis = "atr_fallback";
    let stop_note = null;
  
    if (!side || atr == null || atr <= 0 || price == null) {
      return { side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note };
    }
  
    const buffer = STOP_BUFFER_ATR * atr;
  
    if (side === "long") {
      suggested_stop = support != null ? support - buffer : price - ATR_FALLBACK_MULT * atr;
      stop_basis = support != null ? "swing" : "atr_fallback";
      if (suggested_stop >= price) {
        stop_note = "stop_invalid_long";
        suggested_stop = null;
        suggested_target = null;
      } else {
        const risk = price - suggested_stop;
        const rrTarget = price + MIN_RR * risk;
        suggested_target = resistance != null ? Math.max(resistance, rrTarget) : rrTarget;
      }
    } else if (side === "short") {
      suggested_stop = resistance != null ? resistance + buffer : price + ATR_FALLBACK_MULT * atr;
      stop_basis = resistance != null ? "swing" : "atr_fallback";
      if (suggested_stop <= price) {
        stop_note = "stop_invalid_short";
        suggested_stop = null;
        suggested_target = null;
      } else {
        const risk = suggested_stop - price;
        const rrTarget = price - MIN_RR * risk;
        suggested_target = support != null ? Math.min(support, rrTarget) : rrTarget;
      }
    }
  
    return { side, support, resistance, stop_basis, suggested_stop, suggested_target, stop_note };
  }
  
  /** Shared scan scoring (browser via scan-scoring.browser.js, worker via import). */
  
  
  const DEFAULT_RULES = {
    name: "default",
    loose: { pe: 35, peg: 1.5, epsBeat: 0.05, de: 1.5, yoy: 0.08 },
    tight: { pe: 25, fpe: 25, rsiLow: 30, rsiHigh: 70, de: 1, epsBeat: "yes", qoq: 0.05 },
    babypips: { trendMa: 50, higherMa: 200, slopeBars: 5, rsiMin: 30, rsiChase: 70, pullbackPct: 8, rrMin: 1.5, rewardBars: 126 },
  };
  
  const TIGHT_CHECK_NAMES = ["pe", "fpe", "rsi", "de", "epsBeat", "qoq"];
  const TECH_CHECK_NAMES = ["aboveTrend", "aboveHigher", "rising", "rsiOk", "pullback", "rrOk"];
  
  function num(v) {
    if (v == null) return null;
    if (typeof v === "number") return v;
    if (typeof v === "object" && v.raw != null) return Number(v.raw);
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  
  function sma(closes, n) {
    if (closes.length < n) return null;
    let s = 0;
    for (let i = closes.length - n; i < closes.length; i++) s += closes[i];
    return s / n;
  }
  
  function slope(closes, n, bars) {
    if (closes.length < n + bars) return null;
    const now = sma(closes, n);
    const prev = sma(closes.slice(0, -bars), n);
    if (now == null || prev == null) return null;
    return now - prev;
  }
  
  function rsi(closes, n) {
    if (closes.length < n + 1) return null;
    let g = 0,
      l = 0;
    for (let i = closes.length - n; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      if (d >= 0) g += d;
      else l -= d;
    }
    if (!l) return 100;
    const rs = g / n / (l / n);
    return 100 - 100 / (1 + rs);
  }
  
  /** Wilder ATR(period) from parallel high/low/close arrays (last value). */
  function atr(highs, lows, closes, period = 14) {
    if (!highs || !lows || !closes || closes.length < period + 1) return null;
    const n = closes.length;
    let sumTr = 0;
    for (let i = n - period; i < n; i++) {
      const h = Number(highs[i]);
      const l = Number(lows[i]);
      const c0 = Number(closes[i - 1]);
      const c = Number(closes[i]);
      if (![h, l, c, c0].every(Number.isFinite)) return null;
      const tr = Math.max(h - l, Math.abs(h - c0), Math.abs(l - c0));
      sumTr += tr;
    }
    return sumTr / period;
  }
  
  function epsBeatRatio(row) {
    const eh = row && row.earningsHistory && row.earningsHistory.history;
    if (!Array.isArray(eh) || !eh.length) return null;
    const last = eh[eh.length - 1];
    const a = num(last.epsActual),
      e = num(last.epsEstimate);
    if (a == null || !e) return null;
    return (a - e) / Math.abs(e);
  }
  
  function fiveChecks(row, closes, rules) {
    const eps = epsBeatRatio(row);
    const pe = num(row.summaryDetail && row.summaryDetail.trailingPE);
    const peg = num(row.defaultKeyStatistics && row.defaultKeyStatistics.pegRatio);
    const deRaw = num(row.financialData && row.financialData.debtToEquity);
    const de = deRaw != null ? deRaw / 100 : null;
    const yoy = num(row.financialData && row.financialData.revenueGrowth);
    const ma20 = sma(closes, 20),
      ma50 = sma(closes, 50),
      s20 = slope(closes, 20, 5);
    const loose = rules.loose;
    return [
      pe != null && peg != null && pe < loose.pe && peg < loose.peg,
      ma20 != null && ma50 != null && s20 != null && ma20 > ma50 && s20 > 0,
      eps != null && eps > loose.epsBeat,
      de != null && de < loose.de,
      yoy != null && yoy > loose.yoy,
    ];
  }
  
  function passesLoose(row, closes, rules) {
    return fiveChecks(row, closes, rules).every(Boolean);
  }
  
  function qoqRevenue(row) {
    const q = row.earnings && row.earnings.financialsChart && row.earnings.financialsChart.quarterly;
    if (!Array.isArray(q) || q.length < 2) return null;
    const prev = num(q[q.length - 2].revenue);
    const last = num(q[q.length - 1].revenue);
    if (prev == null || last == null || !prev) return null;
    return (last - prev) / Math.abs(prev);
  }
  
  function tightChecks(row, closes, rules) {
    const t = rules.tight;
    const pe = num(row.summaryDetail && row.summaryDetail.trailingPE);
    const fpe = num((row.summaryDetail && row.summaryDetail.forwardPE) || (row.defaultKeyStatistics && row.defaultKeyStatistics.forwardPE));
    const deRaw = num(row.financialData && row.financialData.debtToEquity);
    const de = deRaw != null ? deRaw / 100 : null;
    const r = rsi(closes, 14);
    const eps = epsBeatRatio(row);
    const qoq = qoqRevenue(row);
    const epsBox = t.epsBeat === "no" ? true : eps != null && eps > 0;
    return [pe != null && pe < t.pe, fpe != null && fpe < t.fpe, r != null && r >= t.rsiLow && r <= t.rsiHigh, de != null && de < t.de, epsBox, qoq != null && qoq > t.qoq];
  }
  
  function weekPlus(closes, rules) {
    const b = rules.babypips;
    const last = closes[closes.length - 1];
    const trend = sma(closes, b.trendMa);
    const higher = sma(closes, b.higherMa);
    const trendSlope = slope(closes, b.trendMa, b.slopeBars);
    const r = rsi(closes, 14);
    const bars = b.rewardBars || 126;
    const window = closes.slice(-bars);
    const swingHigh = window.length ? Math.max.apply(null, window) : last;
    const dist = trend != null && trend > 0 ? ((last - trend) / trend) * 100 : null;
    const risk = trend != null ? last - trend : 0;
    const reward = swingHigh - last;
    const rr = risk > 0 ? reward / risk : 0;
    const aboveTrend = trend != null && last > trend;
    const aboveHigher = higher != null && last > higher;
    const rising = trendSlope != null && trendSlope > 0;
    const rsiOk = r != null && r >= b.rsiMin && r <= b.rsiChase;
    const pullback = dist != null && dist >= 0 && dist <= b.pullbackPct;
    const rrOk = rr >= b.rrMin;
    const checks = [aboveTrend, aboveHigher, rising, rsiOk, pullback, rrOk];
    const up = trend != null && last > trend && trendSlope != null && trendSlope > 0 && (higher == null || last > higher);
    const down = trend != null && last < trend && trendSlope != null && trendSlope < 0;
    const sell = down && higher != null && last < higher;
    const buy = up && rsiOk && pullback && rrOk;
    let signal = "hold";
    if (buy) signal = "buy";
    else if (sell) signal = "sell";
    return { signal, checks, last, trend, higher, trendSlope, r, dist, risk, reward, rr, bars, swingHigh, closes };
  }
  
  function babySignal(closes, rules) {
    if (!closes || closes.length < 2) return "hold";
    return weekPlus(closes, rules).signal;
  }
  
  function calendarDays(unixSeconds, nowMs) {
    const event = new Date(unixSeconds * 1000);
    const now = new Date(nowMs);
    const e = Date.UTC(event.getFullYear(), event.getMonth(), event.getDate());
    const n = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((e - n) / 86400000);
  }
  
  function eventText(kind, days) {
    const word = kind === "meeting" ? "Meeting" : "Earnings";
    if (days === 0) return word + " today";
    if (days > 0) return word + " in " + days + (days === 1 ? " day" : " days");
    const n = Math.abs(days);
    return word + " " + n + (n === 1 ? " day ago" : " days ago");
  }
  
  function unixOf(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number" && Number.isFinite(v)) {
      if (v > 1e12) return Math.round(v / 1000);
      return v;
    }
    if (typeof v === "string") {
      const ms = Date.parse(v);
      return Number.isFinite(ms) ? Math.round(ms / 1000) : null;
    }
    if (typeof v === "object") {
      if (v.raw != null) return unixOf(v.raw);
      if (v.fmt != null) return unixOf(v.fmt);
    }
    return null;
  }
  
  function asList(v) {
    if (v == null) return [];
    return Array.isArray(v) ? v : [v];
  }
  
  function pushEarningsDate(candidates, value) {
    asList(value).forEach((item) => {
      const u = unixOf(item);
      if (u) candidates.push({ kind: "earnings", unix: u, beat: null });
    });
  }
  
  function meetingUnix(meeting) {
    if (meeting == null) return null;
    if (typeof meeting !== "object") return unixOf(meeting);
    return unixOf(meeting.date || meeting.startDate || meeting.meetingDate || meeting.shareholderMeetingDate || meeting);
  }
  
  function pushChartEarnings(candidates, earnings) {
    if (!earnings) return;
    const list = Array.isArray(earnings) ? earnings : typeof earnings === "object" ? Object.keys(earnings).map((k) => earnings[k]) : [];
    list.forEach((item) => {
      if (item == null) return;
      const u = unixOf(typeof item === "object" ? item.date || item.reportedDate || item.reportDate || item.timestamp || item.raw : item);
      if (!u) return;
      const actual = num(item && (item.epsActual != null ? item.epsActual : item.actual));
      const estimate = num(item && (item.epsEstimate != null ? item.epsEstimate : item.estimate));
      let beat = null;
      if (actual != null && estimate != null && actual !== estimate) beat = actual > estimate;
      candidates.push({ kind: "earnings", unix: u, beat });
    });
  }
  
  function parseNextEvent(row, nowMs) {
    const now = nowMs == null ? Date.now() : nowMs;
    const candidates = [];
    const cal = row && row.calendarEvents;
    const earnings = cal && cal.earnings;
    pushEarningsDate(candidates, earnings && earnings.earningsDate);
    const chart = row && row.earnings && row.earnings.earningsChart;
    pushEarningsDate(candidates, chart && chart.earningsDate);
    const quarterly = chart && chart.quarterly;
    if (Array.isArray(quarterly)) {
      quarterly.forEach((q) => {
        if (!q) return;
        const u = unixOf(q.reportedDate || q.reportDate || q.earningsDate);
        if (!u) return;
        const actual = num(q.actual != null ? q.actual : q.epsActual);
        const estimate = num(q.estimate != null ? q.estimate : q.epsEstimate);
        let beat = null;
        if (actual != null && estimate != null && actual !== estimate) beat = actual > estimate;
        candidates.push({ kind: "earnings", unix: u, beat });
      });
    }
    pushChartEarnings(candidates, row && row.chartEarnings);
    [row && row.shareholderMeeting, cal && cal.shareholderMeeting, cal && cal.shareholderMeetingDate, cal && cal.shareHolderMeeting].forEach((meeting) => {
      const meetingUnixValue = meetingUnix(meeting);
      if (meetingUnixValue) candidates.push({ kind: "meeting", unix: meetingUnixValue, beat: null });
    });
    if (!candidates.length) return null;
    candidates.forEach((c) => {
      c.days = calendarDays(c.unix, now);
    });
    const past = candidates.filter((c) => c.days <= 0);
    const pool = past.length ? past : candidates;
    pool.sort((a, b) => {
      const da = Math.abs(a.days),
        db = Math.abs(b.days);
      if (da !== db) return da - db;
      const aKnown = a.beat != null,
        bKnown = b.beat != null;
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      if ((a.days >= 0) !== (b.days >= 0)) return a.days >= 0 ? -1 : 1;
      return 0;
    });
    const best = pool[0];
    const beat = best.kind === "earnings" && best.days <= 0 ? best.beat : null;
    return { kind: best.kind, days: best.days, beat, text: eventText(best.kind, best.days) };
  }
  
  function parseListedEvent(quote, chartEvents, nowMs) {
    const row = Object.assign({}, quote || {});
    if (chartEvents && chartEvents.earnings) row.chartEarnings = chartEvents.earnings;
    return parseNextEvent(row, nowMs);
  }
  
  function eventInside5(event) {
    return !!(event && event.days != null && Math.abs(event.days) <= 5);
  }
  
  function materialNewsInside5(news) {
    return !!(news && news.material);
  }
  
  function confidenceFromChecks(tight, tech, event, news, allThree) {
    const checks = (tight || []).concat(tech || []);
    const total = checks.length || 1;
    let score = Math.round((100 * checks.filter(Boolean).length) / total);
    if (eventInside5(event) || materialNewsInside5(news)) score = Math.round(score / 2);
    if (event && event.kind === "earnings" && event.days != null && event.days <= 0 && event.days >= -5 && event.beat != null) {
      score += event.beat ? 10 : -10;
    }
    score = Math.max(0, Math.min(100, score));
    if (allThree) return Math.max(91, score);
    return Math.min(89, score);
  }
  
  function sizeFromScore(score, event, news) {
    const order = ["low", "medium", "high"];
    let size = score >= 80 ? "high" : score >= 50 ? "medium" : "low";
    if (event && event.kind === "earnings" && event.days != null && event.days <= 0 && event.days >= -5 && event.beat != null) {
      let i = order.indexOf(size) + (event.beat ? 1 : -1);
      if (i < 0) i = 0;
      if (i > 2) i = 2;
      size = order[i];
    }
    if (eventInside5(event) || materialNewsInside5(news)) size = "low";
    return size;
  }
  
  function isRateHeadline(title) {
    const s = String(title || "");
    if (/\b(federal reserve|fomc|rba)\b/i.test(s)) return true;
    if (/\b(yields?|interest rates?)\b/i.test(s)) return true;
    if (/\brate\s+(cut|hike|cuts|hikes)\b/i.test(s)) return true;
    if (/\b(cut|hike|cuts|hikes)\s+(interest\s+)?rates?\b/i.test(s)) return true;
    if (/\b(fed|federal reserve)\b/i.test(s) && /\b(rate|rates|hike|cut|yield|policy)\b/i.test(s)) return true;
    if (/\bthe fed\b/i.test(s)) return true;
    return false;
  }
  
  function isAiSectorHeadline(title) {
    const s = String(title || "");
    if (/\bai\s+capex\b/i.test(s)) return true;
    if (/\bchip\s+wave\b/i.test(s)) return true;
    if (/\bai\s+trade\b/i.test(s)) return true;
    const hasAi = /\bai\b/i.test(s);
    const sector = /\b(sector|sectors|markets?|stocks|rally|sell-?off|chipmakers|semiconductors)\b/i.test(s);
    if (!(hasAi && sector)) return false;
    const companyStory = /\b(earnings|results|revenue|profit|beats|misses|unveils|launches|posts|reports)\b/i.test(s);
    const marketMove = /\b(stocks|markets|sector|chipmakers|semiconductors)\b/i.test(s) && /\b(rally|sell-?off|slide|jump|fall|rise|lift)\b/i.test(s);
    if (companyStory && !marketMove) return false;
    return true;
  }
  
  function isMaterialHeadline(title) {
    const s = String(title || "");
    if (/\b(earnings|oil|crude|guidance|lawsuit|lawsuits|downgrade|downgraded)\b/i.test(s)) return true;
    if (isRateHeadline(s)) return true;
    if (isAiSectorHeadline(s)) return true;
    return false;
  }
  
  function newsAgeText(days) {
    if (days === 0) return "today";
    const n = Math.abs(days);
    if (days > 0) return "in " + n + (n === 1 ? " day" : " days");
    return n + (n === 1 ? " day ago" : " days ago");
  }
  
  function parseNews(payload, nowMs) {
    const now = nowMs == null ? Date.now() : nowMs;
    const list = payload && (payload.news || payload.items);
    if (!Array.isArray(list)) return null;
    const stories = [];
    list.forEach((item) => {
      if (!item || typeof item !== "object") return;
      const title = item.title == null ? "" : String(item.title).trim();
      const link = item.link || item.url || "";
      const unix = unixOf(item.providerPublishTime != null ? item.providerPublishTime : item.pubDate || item.published);
      if (!title || !link || !/^https?:\/\//i.test(String(link)) || !unix) return;
      stories.push({ title, link: String(link), unix, days: calendarDays(unix, now), material: isMaterialHeadline(title) });
    });
    if (!stories.length) return null;
    stories.sort((a, b) => b.unix - a.unix);
    const latest = stories[0];
    const hits = stories.filter((story) => story.material && story.days <= 0 && story.days >= -5);
    const hit = hits.length ? hits[0] : null;
    return {
      title: latest.title,
      link: latest.link,
      days: latest.days,
      text: newsAgeText(latest.days),
      material: !!hit,
      materialTitle: hit ? hit.title : null,
      materialDays: hit ? hit.days : null,
      materialLink: hit ? hit.link : null,
    };
  }
  
  function newsMoveLine(news) {
    if (!news || !news.material || !news.materialTitle) return null;
    let title = String(news.materialTitle);
    if (title.length > 110) title = title.slice(0, 107).trim() + "...";
    const when = news.materialDays == null ? "recently" : newsAgeText(news.materialDays);
    return "Headline " + when + ': "' + title + '". Headline only, so this may be why the price moved.';
  }
  
  function checksRecord(tight, tech) {
    const out = {};
    TIGHT_CHECK_NAMES.forEach((name, i) => {
      out[name] = !!(tight && tight[i]);
    });
    TECH_CHECK_NAMES.forEach((name, i) => {
      out[name] = !!(tech && tech[i]);
    });
    return out;
  }
  
  /**
   * Score one symbol that already passed loose 4/5+ gate (same path as board.js second pass).
   */
  function scorePassingRow({ quote, closes, highs, lows, chartEvents, newsPayload, rules, nowMs, loosePass, tightPass }) {
    const tight = tightChecks(quote, closes, rules);
    const pack = weekPlus(closes, rules);
    const event = parseListedEvent(quote, chartEvents, nowMs);
    const news = parseNews(newsPayload, nowMs);
    const looseChecks = fiveChecks(quote, closes, rules);
    const looseOk = loosePass != null ? loosePass : looseChecks.every(Boolean);
    const tightOk = tightPass != null ? tightPass : tight.every(Boolean);
    const allThree = looseOk && tightOk && pack.signal === "buy";
    const confidence = confidenceFromChecks(tight, pack.checks, event, news, allThree);
    const atrVal = atr(highs, lows, closes, 14);
    const side = signalToSide(pack.signal);
    const levels = scanTradeLevels({
      side,
      price: pack.last,
      atr: atrVal,
      highs: highs || closes,
      lows: lows || closes,
    });
    let notes = buildScanNotes({ pack, event, news });
    if (levels.stop_note) notes = (notes ? notes + " · " : "") + levels.stop_note;
    return {
      confidence,
      checks: checksRecord(tight, pack.checks),
      last_price: pack.last,
      atr: atrVal,
      side: levels.side,
      support: levels.support,
      resistance: levels.resistance,
      stop_basis: levels.stop_basis,
      suggested_stop: levels.suggested_stop,
      suggested_target: levels.suggested_target,
      notes,
      baby: pack.signal,
      size: sizeFromScore(confidence, event, news),
      event,
      news,
    };
  }
  
  function buildScanNotes({ pack, event, news }) {
    const parts = [];
    parts.push("Technical: " + pack.signal);
    if (event && event.text) parts.push(event.text);
    const nl = newsMoveLine(news);
    if (nl) parts.push(nl);
    return parts.join(" · ");
  }
  
  function looseInputsMissing(row, closes) {
    const pe = num(row && row.summaryDetail && row.summaryDetail.trailingPE);
    const peg = num(row && row.defaultKeyStatistics && row.defaultKeyStatistics.pegRatio);
    const eps = epsBeatRatio(row);
    const deRaw = num(row && row.financialData && row.financialData.debtToEquity);
    const yoy = num(row && row.financialData && row.financialData.revenueGrowth);
    const ma20 = sma(closes || [], 20),
      ma50 = sma(closes || [], 50),
      s20 = slope(closes || [], 20, 5);
    return pe == null || peg == null || eps == null || deRaw == null || yoy == null || ma20 == null || ma50 == null || s20 == null;
  }
  
  function tightInputsMissing(row, closes, rules) {
    const t = rules.tight;
    const pe = num(row && row.summaryDetail && row.summaryDetail.trailingPE);
    const fpe = num((row && row.summaryDetail && row.summaryDetail.forwardPE) || (row && row.defaultKeyStatistics && row.defaultKeyStatistics.forwardPE));
    const deRaw = num(row && row.financialData && row.financialData.debtToEquity);
    const qoq = qoqRevenue(row || {});
    const r = rsi(closes || [], 14);
    const needEps = t.epsBeat !== "no";
    const eps = epsBeatRatio(row);
    return pe == null || fpe == null || deRaw == null || qoq == null || r == null || (needEps && eps == null);
  }
  
  function fundamentalCell(kind, row, closes, rules) {
    if (kind === "tight") {
      if (tightInputsMissing(row, closes, rules)) return "missing";
      return tightChecks(row, closes, rules).every(Boolean) ? "pass" : "fail";
    }
    if (looseInputsMissing(row, closes)) return "missing";
    return fiveChecks(row, closes, rules).every(Boolean) ? "pass" : "fail";
  }
  const api = {
    DEFAULT_RULES,
    TIGHT_CHECK_NAMES,
    TECH_CHECK_NAMES,
    num,
    sma,
    slope,
    rsi,
    atr,
    fiveChecks,
    passesLoose,
    qoqRevenue,
    tightChecks,
    weekPlus,
    babySignal,
    calendarDays,
    eventText,
    parseNextEvent,
    parseListedEvent,
    eventInside5,
    materialNewsInside5,
    confidenceFromChecks,
    sizeFromScore,
    isRateHeadline,
    isAiSectorHeadline,
    isMaterialHeadline,
    parseNews,
    newsMoveLine,
    epsBeatRatio,
    checksRecord,
    scorePassingRow,
    buildScanNotes,
    looseInputsMissing,
    tightInputsMissing,
    fundamentalCell,
    qoqRevenue,
    scanTradeLevels,
    signalToSide,
  };
  if (typeof globalThis !== "undefined") Object.assign(globalThis, api);
  else if (typeof root !== "undefined") Object.assign(root, api);
})(typeof globalThis !== "undefined" ? globalThis : this);
