function apiBase() {
  const host = location.hostname;
  if (host.endsWith("workers.dev") || host === "scan.frlabs.app") return "";
  return "https://scan.frlabs.app";
}

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
  clearTimeout(timer);
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

async function loadQuote(sym) {
  const row = await getJson(apiBase() + "/yahoo/quote?symbol=" + encodeURIComponent(sym));
  return (row.quoteSummary && row.quoteSummary.result && row.quoteSummary.result[0]) || {};
}

function assetUrl(name) {
  const url = new URL(document.baseURI);
  let path = url.pathname || "/";
  if (path.endsWith(".html")) path = path.slice(0, path.lastIndexOf("/") + 1);
  else if (!path.endsWith("/")) path += "/";
  url.pathname = path + String(name).replace(/^\/+/, "");
  url.search = "";
  url.hash = "";
  return url.href;
}

async function loadChart(sym, range) {
  const chart = await getJson(apiBase() + "/yahoo/chart?symbol=" + encodeURIComponent(sym) + "&range=" + encodeURIComponent(range || "1y") + "&interval=1d");
  const res = chart.chart.result[0];
  const raw = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
  const stamps = res.timestamp || [];
  const closes = [];
  const times = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] == null) continue;
    closes.push(raw[i]);
    times.push(stamps[i] == null ? null : Number(stamps[i]));
  }
  const meta = res.meta || {};
  const feedName = meta.longName || meta.shortName || "";
  return { closes, times, events: res.events || null, name: String(feedName || ""), quote: quoteFromChart(chart) };
}

async function loadCloses(sym) {
  const series = await loadChart(sym, "1y");
  return series.closes;
}

async function loadNews(sym) {
  try {
    return await getJson(apiBase() + "/yahoo/news?symbol=" + encodeURIComponent(sym));
  } catch (e) {
    return null;
  }
}

const state = { running: false, abort: false, passes: [], page: 0, sortKey: "confidence", sortDir: "down", scanSavedAt: null };

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function sortedPasses() {
  const rows = state.passes.slice();
  if (!state.sortKey) return rows;
  rows.sort((a, b) => compareRows(a, b, state.sortKey, state.sortDir));
  return rows;
}


const SOURCE_CYCLE = ["yahoo", "stockanalysis", "cnbc", "nasdaq"];

function sourceName(i) {
  return SOURCE_CYCLE[i % SOURCE_CYCLE.length] || "yahoo";
}

function reloadBtn(row, kind, list, pageLabel) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "reload";
  b.textContent = "\u21bb";
  b.title = "Reload " + kind + " from the next source";
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    cycleSource(row, kind, list, pageLabel);
  });
  return b;
}

async function cycleSource(row, kind, list, pageLabel) {
  const rules = loadRules();
  row.srcIndex = ((row.srcIndex || 0) + 1) % SOURCE_CYCLE.length;
  const src = sourceName(row.srcIndex);
  row.srcLabel = src;
  try {
    if (src === "yahoo") {
      const quote = await loadQuote(row.symbol);
      const series = await loadChart(row.symbol, "1y");
      row.loose = fiveChecks(quote, series.closes, rules);
      row.tight = tightChecks(quote, series.closes, rules);
    } else {
      const data = await getJson(apiBase() + "/source?symbol=" + encodeURIComponent(row.symbol) + "&src=" + encodeURIComponent(src));
      const second = src === "stockanalysis" ? buildSecondSource(data.stats, data.financials) : null;
      if (second) {
        const L = rules.loose;
        row.loose = [
          second.pe != null && second.peg != null && second.pe < L.pe && second.peg < L.peg,
          row.loose && row.loose[1],
          second.epsBeat != null && second.epsBeat > L.epsBeat,
          second.de != null && second.de < L.de,
          second.yoy != null && second.yoy > L.yoy
        ];
      }
    }
  } catch (e) {
    row.srcLabel = src + " failed";
  }
  const loose = Array.isArray(row.loose) ? row.loose : [];
  const known = loose.filter((v) => v != null).length;
  const passed = loose.filter(Boolean).length;
  row.looseState = known && passed === known && passed === 5 ? "pass" : "fail";
  row.loosePass = passed === 5;
  paintList(list, pageLabel);
}


function metricTitle(m) {
  if (!m) return "";
  const L = m.loose || {}, T = m.tight || {}, P = m.tech || {};
  const fmt = (v, d=2) => v == null ? "missing" : Number(v).toFixed(d);
  const pct = (v) => v == null ? "missing" : (v*100).toFixed(1) + "%";
  return [
    "Loose: PE " + fmt(L.pe) + (L.peOk ? " ok" : " fail"),
    "PEG " + fmt(L.peg) + (L.pegOk ? " ok" : " fail"),
    "MA20 " + fmt(L.ma20) + " MA50 " + fmt(L.ma50) + " slope " + fmt(L.slope20,3) + (L.maOk ? " ok" : " fail"),
    "EPS beat " + pct(L.eps) + (L.epsOk ? " ok" : " fail"),
    "D/E " + fmt(L.de) + (L.deOk ? " ok" : " fail"),
    "YoY " + pct(L.yoy) + (L.yoyOk ? " ok" : " fail"),
    "",
    "Tight: PE " + fmt(T.pe) + (T.peOk ? " ok" : " fail"),
    "FPE " + fmt(T.fpe) + (T.fpeOk ? " ok" : " fail"),
    "RSI " + fmt(T.rsi,0) + (T.rsiOk ? " ok" : " fail"),
    "D/E " + fmt(T.de) + (T.deOk ? " ok" : " fail"),
    "EPS " + (T.eps == null ? "missing" : (T.eps>0?"beat":"miss")) + (T.epsOk ? " ok" : " fail"),
    "QoQ " + pct(T.qoq) + (T.qoqOk ? " ok" : " fail"),
    "",
    "Tech: price " + fmt(P.last),
    "50MA " + fmt(P.trend) + " 200MA " + fmt(P.higher),
    "RSI " + fmt(P.r,0) + " dist " + (P.dist==null?"missing":P.dist.toFixed(1)+"%"),
    "target " + fmt(P.swingHigh) + " RR " + (P.rr==null?"missing":P.rr.toFixed(2)),
    "signal " + (P.signal || "")
  ].join("\n");
}


function ruleBlock(title, rows) {
  const wrap = document.createElement("div");
  wrap.className = "ruleblock";
  const h = document.createElement("div");
  h.className = "ruletitle";
  h.textContent = title;
  wrap.appendChild(h);
  rows.forEach(([label, actual, target, ok]) => {
    const line = document.createElement("div");
    line.className = "ruleline" + (ok === false ? " fail" : ok === true ? " pass" : "");
    const a = actual == null ? "missing" : actual;
    const t = target == null ? "" : " / " + target;
    line.textContent = label + ": " + a + t;
    wrap.appendChild(line);
  });
  return wrap;
}

function paintList(list, pageLabel) {
  state.passes = state.passes.filter((row) => {
    const n = Array.isArray(row.loose) ? row.loose.filter(Boolean).length : (row.loosePass ? 5 : 0);
    return n >= 4;
  });
  const rows = sortedPasses();
  const win = pageWindow(rows.length, state.page, PAGE_SIZE);
  state.page = win.page;
  const slice = rows.slice(win.start, win.end);
  const body = list.querySelectorAll(".row.data");
  body.forEach((n) => n.remove());
  slice.forEach((row) => {
    const href = "index.html?symbol=" + encodeURIComponent(row.symbol) + "&name=" + encodeURIComponent(row.name);
    const a = document.createElement("div");
    a.className = "row data";
    a.addEventListener("click", (e) => {
      if (e.target.closest && e.target.closest("a")) return;
      location.href = href;
    });
    const baby = row.baby || "\u2014";
    const babyClass = row.baby || "wait";
    const looseState = row.looseState || "unconfirmed";
    const tightState = row.tightState || "unconfirmed";
    const looseN = Array.isArray(row.loose) ? row.loose.filter(Boolean).length : (looseState === "pass" ? 5 : null);
    const looseText = looseN != null ? (looseN + "/5") : (looseState === "pass" ? "pass" : fundamentalLabel(looseState));
    const tightText = fundamentalLabel(tightState);
    const looseClass = looseState === "pass" || (looseN === 5) ? "pass" : (looseState === "fail" || (looseN != null && looseN < 5) ? "fail" : "wait");
    const tightClass = tightState === "pass" || tightState === "fail" ? tightState : "wait";
    const conf = row.confidence == null ? "—" : String(row.confidence);
    const size = row.size || "—";
    let ev = "";
    let evClass = "ev";
    if (row.event && row.event.text) {
      ev = row.event.text;
      if (row.event.kind === "earnings" && row.event.beat === true) evClass += " beat";
      else if (row.event.kind === "earnings" && row.event.beat === false) evClass += " miss";
    }
    const tick = document.createElement("a");
    tick.className = "tick";
    tick.href = href;
    tick.textContent = row.symbol;
    const title = document.createElement("a");
    title.className = "title";
    title.href = href;
    title.textContent = row.name;
    const looseEl = document.createElement("div");
    looseEl.className = "res " + looseClass;
    if (row.metrics && row.metrics.loose) {
      const L = row.metrics.loose;
      const rules = loadRules().loose;
      looseEl.appendChild(ruleBlock("LOOSE", [
        ["Trailing P/E under", L.pe == null ? null : L.pe.toFixed(1), rules.pe, L.peOk],
        ["PEG under", L.peg == null ? null : L.peg.toFixed(2), rules.peg, L.pegOk],
        ["EPS beat over %", L.eps == null ? null : (L.eps * 100).toFixed(1) + "%", (rules.epsBeat * 100).toFixed(0) + "%", L.epsOk],
        ["D/E under", L.de == null ? null : L.de.toFixed(2), rules.de, L.deOk],
        ["YoY revenue over %", L.yoy == null ? null : (L.yoy * 100).toFixed(1) + "%", (rules.yoy * 100).toFixed(0) + "%", L.yoyOk]
      ]));
    } else {
      looseEl.textContent = looseText;
    }
    if (row.srcLabel) {
      const tag = document.createElement("small");
      tag.className = "src";
      tag.textContent = " " + row.srcLabel;
      looseEl.appendChild(tag);
    }
    looseEl.appendChild(reloadBtn(row, "loose", list, pageLabel));
    const tightEl = document.createElement("div");
    tightEl.className = "res " + tightClass;
    if (row.metrics && row.metrics.tight) {
      const T = row.metrics.tight;
      const rules = loadRules().tight;
      tightEl.appendChild(ruleBlock("TIGHT", [
        ["Trailing P/E under", T.pe == null ? null : T.pe.toFixed(1), rules.pe, T.peOk],
        ["Forward P/E under", T.fpe == null ? null : T.fpe.toFixed(1), rules.fpe, T.fpeOk],
        ["RSI from–to", T.rsi == null ? null : T.rsi.toFixed(0), rules.rsiLow + "–" + rules.rsiHigh, T.rsiOk],
        ["D/E under", T.de == null ? null : T.de.toFixed(2), rules.de, T.deOk],
        ["EPS beat", T.eps == null ? null : (T.eps > 0 ? "beat" : "miss"), rules.epsBeat, T.epsOk],
        ["QoQ revenue over %", T.qoq == null ? null : (T.qoq * 100).toFixed(1) + "%", (rules.qoq * 100).toFixed(0) + "%", T.qoqOk]
      ]));
    } else {
      tightEl.textContent = tightText;
    }
    tightEl.appendChild(reloadBtn(row, "tight", list, pageLabel));
    const babyEl = document.createElement("div");
    babyEl.className = "res " + babyClass;
    if (row.metrics && row.metrics.tech) {
      const P = row.metrics.tech;
      const B = loadRules().babypips;
      babyEl.appendChild(ruleBlock("TECH " + (P.signal || "").toUpperCase(), [
        ["Price", P.last == null ? null : P.last.toFixed(2), null, null],
        ["50-day", P.trend == null ? null : P.trend.toFixed(2), null, P.last != null && P.trend != null && P.last > P.trend],
        ["200-day", P.higher == null ? null : P.higher.toFixed(2), null, P.last != null && P.higher != null && P.last > P.higher],
        ["RSI", P.r == null ? null : P.r.toFixed(0), B.rsiMin + "–" + B.rsiChase, P.r != null && P.r >= B.rsiMin && P.r <= B.rsiChase],
        ["Dist above 50 %", P.dist == null ? null : P.dist.toFixed(1) + "%", "0–" + B.pullbackPct + "%", P.dist != null && P.dist >= 0 && P.dist <= B.pullbackPct],
        ["Target (high)", P.swingHigh == null ? null : P.swingHigh.toFixed(2), null, null],
        ["Reward:risk", P.rr == null ? null : P.rr.toFixed(2), B.rrMin, P.rr != null && P.rr >= B.rrMin]
      ]));
    } else {
      babyEl.textContent = baby;
    }
    const confEl = document.createElement("span");
    confEl.className = "num";
    confEl.textContent = conf;
    const sizeEl = document.createElement("span");
    sizeEl.className = "size";
    sizeEl.textContent = size;
    const evEl = document.createElement("span");
    evEl.className = evClass;
    evEl.textContent = ev;
    const newsEl = document.createElement("span");
    newsEl.className = "news";
    if (row.news && row.news.title && row.news.link) {
      if (row.news.text) {
        const when = document.createElement("span");
        when.className = "when";
        when.textContent = row.news.text + " ";
        newsEl.appendChild(when);
      }
      const link = document.createElement("a");
      link.href = row.news.link;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = row.news.title;
      newsEl.appendChild(link);
    }
    a.append(tick, title, looseEl, tightEl, babyEl, confEl, sizeEl, evEl, newsEl);
    list.appendChild(a);
  });
  if (pageLabel) pageLabel.textContent = pageLabelText(win.page, win.pages, rows.length);
  saveScan();
  return win;
}

function pageLabelText(page, pages, count) {
  return pageLabel(page, pages, count);
}

function arrowButtons(key) {
  const up = document.createElement("button");
  up.type = "button";
  up.className = "arr";
  up.textContent = "\u25b2";
  up.setAttribute("aria-label", key + " up");
  const down = document.createElement("button");
  down.type = "button";
  down.className = "arr";
  down.textContent = "\u25bc";
  down.setAttribute("aria-label", key + " down");
  up.onclick = () => setSort(key, "up");
  down.onclick = () => setSort(key, "down");
  return [up, down];
}

function titleWithArrows(label, key) {
  const span = document.createElement("span");
  span.className = "htitle";
  const text = document.createElement("button");
  text.type = "button";
  text.className = "htxt";
  text.textContent = label;
  text.setAttribute("aria-label", "Sort by " + label);
  text.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    let dir;
    if (state.sortKey === key) dir = state.sortDir === "up" ? "down" : "up";
    else dir = key === "ticker" || key === "name" ? "up" : "down";
    setSort(key, dir);
  };
  span.appendChild(text);
  arrowButtons(key).forEach((b) => {
    b.addEventListener("click", (e) => e.stopPropagation());
    span.appendChild(b);
  });
  return span;
}

let listEl = null;
let pageEl = null;

function setSort(key, dir) {
  state.sortKey = key;
  state.sortDir = dir;
  state.page = 0;
  if (listEl) paintList(listEl, pageEl);
}

function buildHead(list) {
  const groups = document.createElement("div");
  groups.className = "row head groups";
  const blankA = document.createElement("span");
  const blankB = document.createElement("span");
  const fund = document.createElement("span");
  fund.className = "group";
  fund.textContent = "Fundamentals";
  const tech = titleWithArrows("Technical analysis", "tech");
  const conf = document.createElement("span");
  conf.className = "confhead";
  conf.appendChild(titleWithArrows("Confidence", "confidence"));
  groups.append(blankA, blankB, fund, tech, conf, titleWithArrows("Size", "size"), titleWithArrows("Event", "event"), titleWithArrows("News", "news"));
  const cols = document.createElement("div");
  cols.className = "row head cols";
  cols.append(
    titleWithArrows("Ticker", "ticker"),
    titleWithArrows("Name", "name"),
    titleWithArrows("Loose", "loose"),
    titleWithArrows("Tight", "tight"),
    document.createElement("span"),
    document.createElement("span"),
    document.createElement("span"),
    document.createElement("span"),
    document.createElement("span")
  );
  list.append(groups, cols);
}

async function runScan(ui) {
  if (state.running) return;
  // Gate: 2 scans per IP per 4 hours
  try {
    const base = apiBase();
    const r = await fetch(base + "/scan/begin", { cache: "no-store" });
    if (r.status === 429) {
      const j = await r.json().catch(() => ({}));
      const mins = Math.ceil((j.retryAfter || 14400) / 60);
      ui.eta.textContent = "Scan limit reached (2 per 4 hours for this connection). Try again in about " + mins + " min.";
      return;
    }
    if (!r.ok) {
      ui.eta.textContent = "Could not start scan. Try again.";
      return;
    }
  } catch (e) {
    ui.eta.textContent = "Could not reach scan gate. Try again.";
    return;
  }
  state.running = true;
  state.abort = false;
  state.passes = [];
  state.page = 0;
  state.scanSavedAt = Date.now();
  ui.btn.disabled = true;
  ui.spin.style.display = "inline-block";
  ui._lastEta = Date.now();
  ui.eta.textContent = "Estimated time of completion \u2026";
  const rules = loadRules();
  let universe = [];
  try {
    universe = await getJson(assetUrl("universe.json"));
  } catch (e) {
    ui.eta.textContent = "Could not load the universe list.";
    state.running = false;
    ui.btn.disabled = false;
    ui.spin.style.display = "none";
    return;
  }
  universe = universe.slice(0, 1000);
  const started = Date.now();
  let done = 0;
  const queue = universe.slice();
  const workers = 4;
  function noteEta(ms) {
    if (!shouldPaintEta(Date.now(), ui._lastEta, false)) return;
    ui._lastEta = Date.now();
    ui.eta.textContent = etaLine(ms);
  }
  async function one(item) {
    try {
      const [quote, series, newsRaw] = await Promise.all([
        loadQuote(item.symbol).catch(() => ({})),
        loadChart(item.symbol, "1y"),
        loadNews(item.symbol)
      ]);
      const closes = series.closes;
      const loose = fiveChecks(quote, closes, rules);
      const passed = loose.filter(Boolean).length;
      if (passed < 4) { /* only 4/5 and 5/5 stay on the list */ }
      else {
        const looseState = passed === 5 ? "pass" : "fail";
        let tightState = fundamentalCell("tight", quote, closes, rules);
        const tight = tightChecks(quote, closes, rules);
        const metrics = metricValues(quote, closes, rules);
        state.passes.push({
          order: state.passes.length,
          symbol: item.symbol,
          name: item.name,
          loose,
          srcIndex: 0,
          srcLabel: "yahoo",
          loosePass: passed === 5,
          tightPass: tightState === "pass",
          looseState,
          tightState,
          tight,
          metrics,
          baby: "",
          confidence: null,
          size: null,
          event: parseListedEvent(quote, series.events),
          news: parseNews(newsRaw),
          closes
        });
        paintList(ui.list, ui.pageLabel);
      }
    } catch (e) {}
    done += 1;
    const avg = (Date.now() - started) / done;
    const left = (universe.length - done) * avg / workers;
    noteEta(left);
  }
  async function pump() {
    while (queue.length && !state.abort) {
      const item = queue.shift();
      await one(item);
    }
  }
  await Promise.all(Array.from({ length: workers }, pump));
  const babyStarted = Date.now();
  for (let i = 0; i < state.passes.length; i++) {
    const row = state.passes[i];
    const spent = Date.now() - babyStarted;
    const avg = i === 0 ? 40 : spent / i;
    noteEta((state.passes.length - i) * avg);
    try {
      const pack = weekPlus(row.closes, rules);
      row.baby = pack.signal;
      const allThree = row.loosePass && row.tightPass && pack.signal === "buy";
      row.confidence = confidenceFromChecks(row.tight, pack.checks, row.event, row.news, allThree);
      row.size = sizeFromScore(row.confidence, row.event, row.news);
    } catch (e) {
      row.baby = "hold";
      row.confidence = confidenceFromChecks(row.tight, [false, false, false, false, false, false], row.event, row.news);
      row.size = sizeFromScore(row.confidence, row.event, row.news);
    }
    delete row.closes;
    paintList(ui.list, ui.pageLabel);
  }
  ui.spin.style.display = "none";
  ui.eta.textContent = "Done. " + state.passes.length + " names at 4/5 or 5/5 of " + universe.length + ". Technical scan finished.";
  ui.btn.disabled = false;
  state.running = false;
  if (state.passes.length) saveScan();
  else {
    state.scanSavedAt = null;
    try { localStorage.removeItem(SCAN_STORE); } catch (e) {}
  }
}

function rulesKey() {
  try { return JSON.stringify(loadRules().loose); } catch (e) { return ""; }
}

function saveScan() {
  try {
    if (!state.passes.length || state.scanSavedAt == null) return;
    const payload = scanPayload(state.passes, state.page, state.sortKey, state.sortDir);
    payload.savedAt = state.scanSavedAt;
    payload.rulesKey = rulesKey();
    localStorage.setItem(SCAN_STORE, JSON.stringify(payload));
  } catch (e) {}
}

function restoreScan() {
  try {
    const raw = localStorage.getItem(SCAN_STORE);
    const data = JSON.parse(raw || "null");
    if (!data || !Array.isArray(data.passes) || !data.passes.length || !scanSavedFresh(data.savedAt, Date.now())) {
      if (raw) localStorage.removeItem(SCAN_STORE);
      return false;
    }
    if (data.rulesKey && data.rulesKey !== rulesKey()) {
      localStorage.removeItem(SCAN_STORE);
      return "stale";
    }
    if (data.passes.some((row) => !Array.isArray(row.loose))) {
      localStorage.removeItem(SCAN_STORE);
      return "stale";
    }
    if (data.passes.some((row) => row.loose.filter(Boolean).length < 4)) {
      localStorage.removeItem(SCAN_STORE);
      return "stale";
    }
    state.passes = data.passes;
    state.page = data.page || 0;
    state.sortKey = data.sortKey || "confidence";
    state.sortDir = data.sortDir || "down";
    state.scanSavedAt = Number(data.savedAt);
    return true;
  } catch (e) { return false; }
}

function drawHome() {
  const board = document.getElementById("board");
  board.innerHTML = "";
  const card = document.createElement("section");
  card.className = "home-board";
  const portfolioWrap = document.createElement("section");
  portfolioWrap.className = "portfolio-board card";
  portfolioWrap.innerHTML =
    "<div class='wide-head'><span class='htitle'>\ud83d\udcbc Portfolio &amp; Baskets</span><span class='muted'>HL read-only \u00b7 watchlist returns</span></div>" +
    "<div id='pfAv' class='pf-av muted'>\u2026</div>" +
    "<div id='portfolioGrid' class='portfolio-grid'><p class='muted'>Loading positions\u2026</p></div>" +
    "<div class='baskets-watch'><div class='wide-head'><span class='htitle'>\ud83e\uddfa Baskets</span><a class='muted' href='baskets.html'>Generate \u2192</a></div><div id='basketsWatch'></div></div>";
  const cryptoWrap = document.createElement("section");
  cryptoWrap.className = "crypto-board card";
  cryptoWrap.innerHTML =
    "<div class='wide-head'><span class='htitle'>\u20bf Crypto</span><span class='muted'>Hyperliquid \u00b7 daily trend + 4h pullback</span></div><div id='cryptoGrid' class='crypto-grid'><p class='muted'>Loading crypto scan\u2026</p></div>";
  const cats = document.createElement("div");
  cats.className = "cats home";
  const icons = {
    Scanners: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 12h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    Stocks: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16l5-5 4 3 7-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    ETFs: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l8 4-8 4-8-4 8-4zM4 12l8 4 8-4M4 16l8 4 8-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    Commodities: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4V8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 12v8M12 12L4 8M12 12l8-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>'
  };
  [
    ["Scanners", "index.html?cat=Scanners"],
    ["Stocks", "index.html?cat=Stocks"],
    ["ETFs", "index.html?cat=ETFs"],
    ["Commodities", "index.html?cat=Commodities"]
  ].forEach((item) => {
    const a = document.createElement("a");
    a.href = item[1];
    a.innerHTML = icons[item[0]] + "<span>" + esc(item[0]) + "</span>";
    cats.appendChild(a);
  });
  const head = document.createElement("div");
  head.className = "wide-head";
  const title = document.createElement("span");
  title.className = "htitle";
  title.textContent = "Most traded, 7 days";
  const up = document.createElement("button");
  up.type = "button"; up.className = "arr"; up.textContent = "\u25b2"; up.setAttribute("aria-label", "least traded first");
  const down = document.createElement("button");
  down.type = "button"; down.className = "arr"; down.textContent = "\u25bc"; down.setAttribute("aria-label", "most traded first");
  title.append(up, down);
  const note = document.createElement("span");
  note.className = "muted";
  note.textContent = "Top 20";
  head.append(title, note);
  const list = document.createElement("div");
  list.className = "wides cols";
  card.append(portfolioWrap, cryptoWrap, cats, head, list);
  board.appendChild(card);
  function coinIcon(sym) {
    if (sym === "BTC") return "\u20bf";
    if (sym === "ETH") return "\u039e";
    if (sym === "SOL") return "\u25ce";
    return "\u25c6";
  }
  function fmtPx(v) {
    if (v == null || !Number.isFinite(Number(v))) return "\u2014";
    const n = Number(v);
    return n >= 1000 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(4);
  }
  function paintCrypto(rows) {
    const grid = document.getElementById("cryptoGrid");
    if (!grid) return;
    if (!rows.length) {
      grid.innerHTML = "<p class='muted'>No crypto rows.</p>";
      return;
    }
    grid.innerHTML = "";
    rows.forEach((row) => {
      const el = document.createElement("article");
      el.className = "crypto-card";
      const sig = row.signal ? "pass" : "wait";
      const side = row.side && row.side !== "none" ? row.side : "flat";
      const rr = row.rr != null && Number.isFinite(row.rr) ? row.rr.toFixed(2) + "R" : "\u2014";
      el.innerHTML =
        "<div class='cc-head'><span class='cc-ico'>" +
        coinIcon(row.coin) +
        "</span><b>" +
        esc(row.coin) +
        "</b><span class='res " +
        sig +
        "'>" +
        (row.signal ? "\u2713 signal" : "\u23f8 wait") +
        "</span></div>" +
        "<div class='cc-price'>" +
        esc(fmtPx(row.price)) +
        "</div>" +
        "<dl class='cc-facts'>" +
        "<dt>\u2197 trend</dt><dd>" +
        esc(row.trend || "none") +
        "</dd>" +
        "<dt>\u2194 side</dt><dd class='" +
        (side === "long" ? "pass" : side === "short" ? "fail" : "") +
        "'>" +
        esc(side) +
        "</dd>" +
        "<dt>\u26d4 stop</dt><dd>" +
        esc(fmtPx(row.stop)) +
        "</dd>" +
        "<dt>\ud83c\udfaf target</dt><dd>" +
        esc(fmtPx(row.target)) +
        "</dd>" +
        "<dt>\ud83d\udccf R:R</dt><dd>" +
        esc(rr) +
        "</dd>" +
        "</dl>";
      grid.appendChild(el);
    });
  }
  function fmtUsdHome(v) {
    if (v == null || !Number.isFinite(Number(v))) return "\u2014";
    const n = Number(v);
    const sign = n < 0 ? "-" : "";
    return sign + "$" + Math.abs(n).toFixed(2);
  }
  function fmtPctHome(v) {
    if (v == null || !Number.isFinite(Number(v))) return "\u2014";
    return (Number(v) * 100).toFixed(2) + "%";
  }
  function paintPortfolio(data) {
    const avEl = document.getElementById("pfAv");
    const grid = document.getElementById("portfolioGrid");
    if (avEl) avEl.textContent = fmtUsdHome(data.accountValue);
    if (!grid) return;
    const rows = data.positions || [];
    if (!rows.length) {
      grid.innerHTML = "<p class='muted'>No open perp positions.</p>";
      return;
    }
    grid.innerHTML = "";
    rows.forEach((p) => {
      const el = document.createElement("article");
      el.className = "portfolio-pos";
      const sideIco = p.side === "short" ? "\ud83d\udd3b" : p.side === "long" ? "\ud83d\udd3a" : "\u2796";
      const badge = p.hasStop ? "" : "<span class='pf-badge'>NO STOP</span>";
      el.innerHTML =
        "<div class='pf-head'>" +
        sideIco +
        " <b>" +
        esc(p.coin) +
        "</b> " +
        badge +
        "</div>" +
        "<div class='pf-meta'>sz " +
        esc(p.size) +
        " \u00b7 entry " +
        esc(fmtPx(p.entry)) +
        " \u00b7 mark " +
        esc(fmtPx(p.mark)) +
        "</div>" +
        "<div class='pf-meta'>uPnL " +
        esc(fmtUsdHome(p.unrealizedPnl)) +
        " (" +
        esc(fmtPctHome(p.unrealizedPnlPct)) +
        ") \u00b7 stop " +
        esc(fmtPx(p.stop)) +
        " \u00b7 TP " +
        esc(fmtPx(p.takeProfit)) +
        "</div>";
      grid.appendChild(el);
    });
  }
  function paintBasketsWatch(rows) {
    const el = document.getElementById("basketsWatch");
    if (!el) return;
    if (!rows.length) {
      el.innerHTML = "<p class='muted'>No saved baskets. <a href='baskets.html'>Generate one</a>.</p>";
      return;
    }
    el.innerHTML = "";
    rows.forEach((b) => {
      const det = document.createElement("details");
      det.className = "basket-watch";
      det.open = rows.length <= 2;
      const ret = b.returnPct != null ? (Number(b.returnPct) * 100).toFixed(2) + "%" : "\u2014";
      const tone = Number(b.returnPct) > 0 ? "pass" : Number(b.returnPct) < 0 ? "fail" : "muted";
      let summary = document.createElement("summary");
      summary.innerHTML = "\ud83e\uddfa " + esc(b.name) + " <span class='" + tone + "'>" + esc(ret) + "</span>";
      det.appendChild(summary);
      (b.legs || []).forEach((leg) => {
        const row = document.createElement("div");
        row.className = "leg-watch";
        const entry = leg.entryPx != null ? leg.entryPx : leg.markPx;
        row.textContent =
          (leg.side === "short" ? "\ud83d\udd3b" : "\ud83d\udd3a") +
          " " +
          leg.ticker +
          " " +
          (Number(leg.weight) || 0).toFixed(0) +
          "% \u00b7 $" +
          fmtPx(leg.livePx != null ? leg.livePx : leg.markPx) +
          " (saved $" +
          fmtPx(entry) +
          ")";
        det.appendChild(row);
      });
      el.appendChild(det);
    });
  }
  getJson(apiBase() + "/api/portfolio")
    .then((data) => paintPortfolio(data))
    .catch(() => {
      const grid = document.getElementById("portfolioGrid");
      if (grid) grid.innerHTML = "<p class='muted'>Could not load portfolio.</p>";
    });
  getJson(apiBase() + "/api/baskets")
    .then((data) => paintBasketsWatch(data.baskets || []))
    .catch(() => {
      const el = document.getElementById("basketsWatch");
      if (el) el.innerHTML = "<p class='muted'>Could not load baskets.</p>";
    });
  getJson(apiBase() + "/api/crypto")
    .then((data) => paintCrypto(data.results || []))
    .catch(() => {
      const grid = document.getElementById("cryptoGrid");
      if (grid) grid.innerHTML = "<p class='muted'>Could not load crypto scan.</p>";
    });
  const home = { rows: [], dir: "down", label: "listed volume" };
  function paint() {
    const ordered = sortByTraded(home.rows, home.dir);
    list.innerHTML = "";
    ordered.forEach((row) => {
      const a = document.createElement("a");
      a.className = "wide quote-card";
      a.href = "index.html?symbol=" + encodeURIComponent(row.symbol) + "&name=" + encodeURIComponent(row.name);
      const move = formatDayMove(row.chg, row.pct);
      const tone = row.chg > 0 ? "up" : row.chg < 0 ? "down" : "flat";
      const price = row.last != null && Number.isFinite(row.last) ? row.last.toFixed(2) : "\u2014";
      a.innerHTML = "<span class='id'><b>" + esc(row.symbol) + "</b><span class='co muted'>" + esc(row.name) + "</span></span><span class='quote'><span class='qlabel'>Last price</span><span class='qprice'>" + esc(price) + "</span>" + (move ? "<span class='qchg " + tone + "'>" + esc(move) + "</span>" : "<span class='qchg muted'>\u2014</span>") + "</span>";
      list.appendChild(a);
    });
    note.textContent = "Top " + ordered.length + " \u00b7 " + home.label;
  }
  up.onclick = () => { home.dir = "up"; paint(); };
  down.onclick = () => { home.dir = "down"; paint(); };
  getJson(assetUrl("universe.json")).then(async (universe) => {
    const seed = topByTraded((universe || []).map((row) => ({ symbol: row.symbol, name: row.name, traded: Number(row.volume) || 0 })), 40);
    home.rows = seed.slice(0, 20);
    home.label = "listed volume";
    paint();
    const ranked = [];
    const queue = seed.slice();
    async function one() {
      while (queue.length) {
        const row = queue.shift();
        let traded = row.traded;
        let last = null, chg = null, pct = null;
        try {
          const chart = await getJson(apiBase() + "/yahoo/chart?symbol=" + encodeURIComponent(row.symbol) + "&range=1mo&interval=1d");
          try {
            const vol = chart.chart.result[0].indicators.quote[0].volume || [];
            const sum = sumLastVolumes(vol, 7);
            if (sum != null) traded = sum;
          } catch (e) {}
          const q = quoteFromChart(chart);
          if (q) { last = q.last; chg = q.chg; pct = q.pct; }
        } catch (e) {}
        const item = { symbol: row.symbol, name: row.name, traded, last, chg, pct };
        ranked.push(item);
        const shown = home.rows.find((r) => r.symbol === row.symbol);
        if (shown && last != null) { shown.last = last; shown.chg = chg; shown.pct = pct; paint(); }
      }
    }
    await Promise.all([one(), one(), one(), one()]);
    const seven = ranked.filter((row) => row.traded != null);
    if (seven.length) {
      home.rows = topByTraded(seven, 20);
      home.label = "last 7 sessions";
      paint();
    }
  }).catch(() => { note.textContent = "Could not load the universe list."; });
}

function drawCategory(cat) {
  if (cat === "ETFs" || cat === "Commodities") {
    drawSleeve(cat);
    return;
  }
  const board = document.getElementById("board");
  board.innerHTML = "";
  const card = document.createElement("section");
  card.className = "card";
  if (cat === "Scanners") {
    card.innerHTML = "<div class='sec-head'><h2>Scanners</h2><a class='ghost link' href='index.html'>Back</a></div><div class='wides'><a class='wide' href='index.html?cat=Stocks'><span><b>Stocks</b> <span class='muted'>Loose 5/5 gate, then technical analysis</span></span><span class='muted'>Top 1,000</span></a></div>";
  } else {
    card.innerHTML = "<div class='sec-head'><h2>" + esc(cat) + "</h2><a class='ghost link' href='index.html'>Back</a></div><p class='muted'>No scan yet. Names are not invented here.</p>";
  }
  board.appendChild(card);
}

async function readPublicText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if (!r.ok) return null;
    return await r.text();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function confirmFundamentals(symbol, looseState, tightState, rules) {
  const out = { loose: looseState, tight: tightState };
  if (looseState !== "pass" && tightState !== "pass") return out;
  const urls = stockAnalysisUrls(symbol);
  if (!urls) return out;
  const statsText = await readPublicText(urls.stats);
  const finText = await readPublicText(urls.financials);
  const second = buildSecondSource(statsText, finText);
  // Second source is optional. If it cannot load (CORS, timeout), keep the Yahoo result.
  if (!second) return out;
  if (out.loose === "pass") out.loose = applySecondSource("pass", "loose", second, rules);
  if (out.tight === "pass") out.tight = applySecondSource("pass", "tight", second, rules);
  return out;
}

function drawSleeve(cat) {
  const board = document.getElementById("board");
  board.innerHTML = "";
  const card = document.createElement("section");
  card.className = "card";
  const symbols = sleeveSymbols(cat);
  const head = document.createElement("div");
  head.className = "sec-head";
  head.innerHTML = "<h2>" + esc(cat) + "</h2><a class='ghost link' href='index.html'>Back</a>";
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = usesStockFundamentals(cat) ? "" : "Price and technical rules only. No stock P/E, PEG, EPS, debt, or revenue gate. Checking the chart feed.";
  const list = document.createElement("div");
  list.className = "wides";
  card.append(head, note, list);
  board.appendChild(card);
  const rules = loadRules();
  Promise.all(symbols.map(async (symbol) => {
    try {
      const series = await loadChart(symbol, "1y");
      const q = series.quote;
      if (!q || q.last == null || !Number.isFinite(Number(q.last))) return null;
      const name = series.name || "";
      let news = null;
      try { news = parseNews(await loadNews(symbol)); } catch (e) {}
      const pack = weekPlus(series.closes, rules);
      const event = parseListedEvent({}, series.events);
      const confidence = confidenceFromChecks(null, pack.checks, event, news);
      const size = sizeFromScore(confidence, event, news);
      return { symbol, name, last: q.last, chg: q.chg, pct: q.pct, baby: pack.signal, confidence, size, event, news };
    } catch (e) {
      return null;
    }
  })).then((rows) => {
    const order = {};
    symbols.forEach((symbol, i) => { order[symbol] = i; });
    const live = rows.filter(Boolean).sort((a, b) => order[a.symbol] - order[b.symbol]);
    list.innerHTML = "";
    if (!live.length) {
      note.textContent = "No symbol on this list resolved. Nothing is filled in.";
      return;
    }
    note.textContent = "Price and technical rules only. No stock P/E, PEG, EPS, debt, or revenue gate.";
    live.forEach((row) => {
      const href = "index.html?symbol=" + encodeURIComponent(row.symbol) + "&name=" + encodeURIComponent(row.name || row.symbol);
      const a = document.createElement("a");
      a.className = "wide quote-card";
      a.href = href;
      const price = Number.isFinite(row.last) ? row.last.toFixed(2) : "\u2014";
      const move = formatDayMove(row.chg, row.pct);
      const tone = row.chg > 0 ? "up" : row.chg < 0 ? "down" : "flat";
      const nameText = row.name || "\u2014";
      const id = document.createElement("span");
      id.className = "id";
      const b = document.createElement("b");
      b.textContent = row.symbol;
      const co = document.createElement("span");
      co.className = "co muted";
      co.textContent = nameText;
      id.append(b, co);
      const quote = document.createElement("span");
      quote.className = "quote";
      const label = document.createElement("span");
      label.className = "qlabel";
      label.textContent = "Last price";
      const qprice = document.createElement("span");
      qprice.className = "qprice";
      qprice.textContent = price;
      const qchg = document.createElement("span");
      qchg.className = move ? "qchg " + tone : "qchg muted";
      qchg.textContent = move || "\u2014";
      const meta = document.createElement("span");
      meta.className = "co muted";
      meta.textContent = (row.baby || "\u2014") + " \u00b7 " + (row.confidence == null ? "\u2014" : String(row.confidence)) + " \u00b7 " + (row.size || "\u2014");
      quote.append(label, qprice, qchg, meta);
      a.append(id, quote);
      list.appendChild(a);
    });
  });
}

function drawStocks() {
  const board = document.getElementById("board");
  board.innerHTML = "";
  const card = document.createElement("section");
  card.className = "card";
  const head = document.createElement("div");
  head.className = "sec-head";
  head.innerHTML = "<h2>Stocks</h2>";
  const pager = document.createElement("div");
  pager.className = "pager";
  const prev = document.createElement("button");
  prev.type = "button"; prev.className = "ghost"; prev.textContent = "<";
  const pageLabelEl = document.createElement("span");
  pageLabelEl.className = "muted";
  pageLabelEl.textContent = pageLabel(0, 1, 0);
  const next = document.createElement("button");
  next.type = "button"; next.className = "ghost"; next.textContent = ">";
  const list = document.createElement("div");
  list.className = "list";
  listEl = list;
  pageEl = pageLabelEl;
  prev.onclick = () => {
    state.page = Math.max(0, state.page - 1);
    paintList(list, pageLabelEl);
  };
  next.onclick = () => {
    const win = pageWindow(state.passes.length, state.page + 1, PAGE_SIZE);
    state.page = win.page;
    paintList(list, pageLabelEl);
  };
  pager.append(prev, pageLabelEl, next);
  head.appendChild(pager);
  const bar = document.createElement("div");
  bar.className = "scan-bar";
  const btn = document.createElement("button");
  btn.type = "button"; btn.textContent = "Scan";
  const status = document.createElement("div");
  status.className = "scan-status";
  const spin = document.createElement("span");
  spin.className = "spin"; spin.style.display = "none";
  const eta = document.createElement("span");
  eta.className = "muted";
  const r = loadRules().loose;
  const ruleLine = "Loose: P/E < " + r.pe + ", PEG < " + r.peg + ", EPS beat > " + Math.round(r.epsBeat * 100) + "%, D/E < " + r.de + ", YoY > " + Math.round(r.yoy * 100) + "%.";
  eta.textContent = "Top 1,000 by volume. " + ruleLine;
  status.append(spin, eta);
  card.append(head, bar, status, list);
  bar.appendChild(btn);
  board.appendChild(card);
  buildHead(list);
  const restored = restoreScan();
  if (restored === true) {
    paintList(list, pageLabelEl);
    eta.textContent = savedScanLine(state.scanSavedAt, Date.now()) + ". " + ruleLine;
  } else if (restored === "stale") {
    eta.textContent = "Loose rules changed. Previous scan dropped. Press Scan. " + ruleLine;
  }
  btn.onclick = () => runScan({ btn, spin, eta, list, pageLabel: pageLabelEl });
}

const theme = localStorage.getItem("scan-theme") || "dark";
document.documentElement.dataset.theme = theme;
document.getElementById("themeBtn").textContent = theme === "dark" ? "Light" : "Dark";
document.getElementById("themeBtn").onclick = () => {
  const n = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = n;
  localStorage.setItem("scan-theme", n);
  document.getElementById("themeBtn").textContent = n === "dark" ? "Light" : "Dark";
};
document.getElementById("menuBtn").onclick = () => document.getElementById("nav").classList.toggle("open");

const searchForm = document.getElementById("searchForm");
const searchBox = document.getElementById("q");
const suggest = document.getElementById("suggest");
let universeCache = null;
if (searchForm && searchForm.tagName === "FORM") searchForm.onsubmit = (e) => e.preventDefault();
async function paintSearch() {
  const q = searchBox.value.trim();
  suggest.innerHTML = "";
  if (q.length < 3) { suggest.style.display = "none"; return; }
  if (!universeCache) {
    try { universeCache = await getJson(assetUrl("universe.json")); } catch (e) { universeCache = []; }
  }
  const hits = searchUniverse(Array.isArray(universeCache) ? universeCache : [], q);
  if (!hits.length) { suggest.style.display = "none"; return; }
  hits.forEach((hit) => {
    const a = document.createElement("a");
    a.href = assetUrl("index.html") + "?symbol=" + encodeURIComponent(hit.symbol) + "&name=" + encodeURIComponent(hit.name);
    a.textContent = hit.symbol + " \u2014 " + hit.name;
    suggest.appendChild(a);
  });
  suggest.style.display = "block";
}
searchBox.addEventListener("input", () => { paintSearch(); });
document.addEventListener("click", (e) => {
  if (!searchForm.contains(e.target)) suggest.style.display = "none";
});

function axisDate(unix) {
  if (unix == null || !Number.isFinite(Number(unix))) return "";
  const d = new Date(Number(unix) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return d.getUTCDate() + " " + months[d.getUTCMonth()] + " " + String(d.getUTCFullYear());
}

function drawChart(canvas, pack) {
  const full = pack.closes;
  const fullTimes = pack.times || [];
  const view = { start: Math.max(0, full.length - 180), end: full.length };
  let drag = null;
  function draw() {
    const ctx = canvas.getContext("2d");
    const w = canvas.width = canvas.clientWidth * 2;
    const h = canvas.height = canvas.clientHeight * 2;
    const closes = full.slice(view.start, view.end);
    const times = fullTimes.slice(view.start, view.end);
    const s50 = closes.map((_, i) => sma(full.slice(0, view.start + i + 1), 50));
    const s200 = closes.map((_, i) => sma(full.slice(0, view.start + i + 1), 200));
    const vals = closes.concat(s50.filter(Boolean), s200.filter(Boolean));
    if (pack.swingHigh != null) vals.push(pack.swingHigh);
    const lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    const pad = (hi - lo) * 0.08 || 1;
    const axis = 52;
    function X(i) { return 24 + (w - 36) * i / Math.max(1, closes.length - 1); }
    function Y(v) { return 16 + (h - 16 - axis) * (1 - (v - (lo - pad)) / (hi - lo + pad * 2)); }
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0b0b0c";
    ctx.fillRect(0, 0, w, h);
    if (pack.swingHigh != null) {
      ctx.strokeStyle = "#c9a227";
      ctx.setLineDash([8, 8]);
      ctx.beginPath(); ctx.moveTo(24, Y(pack.swingHigh)); ctx.lineTo(w - 12, Y(pack.swingHigh)); ctx.stroke();
      ctx.setLineDash([]);
    }
    function line(arr, color) {
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      arr.forEach((v, i) => { if (v == null) return; const x = X(i), y = Y(v); if (i === 0 || arr[i - 1] == null) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
    }
    line(closes, "#ececec");
    line(s50, "#3dd68c");
    line(s200, "#6ea8ff");
    ctx.fillStyle = "#3dd68c";
    ctx.beginPath(); ctx.arc(X(closes.length - 1), Y(closes[closes.length - 1]), 5, 0, 7); ctx.fill();
    const baseY = h - axis + 8;
    ctx.strokeStyle = "#8d8d96";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, baseY);
    ctx.lineTo(w - 12, baseY);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "22px sans-serif";
    ctx.textBaseline = "top";
    const slots = Math.min(4, closes.length);
    for (let t = 0; t < slots; t++) {
      const i = slots === 1 ? 0 : Math.round(t * (closes.length - 1) / (slots - 1));
      const label = axisDate(times[i]);
      if (!label) continue;
      const x = X(i);
      ctx.textAlign = t === 0 ? "left" : t === slots - 1 ? "right" : "center";
      ctx.fillText(label, x, baseY + 8);
    }
  }
  canvas.onwheel = (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const t = rect.width ? (e.clientX - rect.left) / rect.width : 0.5;
    const next = zoomWindow(view.start, view.end, full.length, Math.min(1, Math.max(0, t)), e.deltaY < 0);
    view.start = next.start;
    view.end = next.end;
    draw();
  };
  canvas.onpointerdown = (e) => {
    drag = { x: e.clientX, start: view.start, end: view.end };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    const rect = canvas.getBoundingClientRect();
    const span = drag.end - drag.start;
    const bars = Math.round((drag.x - e.clientX) / Math.max(1, rect.width) * span);
    const next = panWindow(drag.start, drag.end, full.length, bars);
    view.start = next.start;
    view.end = next.end;
    draw();
  };
  canvas.onpointerup = () => { drag = null; };
  canvas.ondblclick = () => {
    view.start = Math.max(0, full.length - 180);
    view.end = full.length;
    draw();
  };
  draw();
}

function summaryRow(dl, label, value, cls) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  if (cls) dd.className = cls;
  dl.append(dt, dd);
}

async function drawSymbol(symbol, name) {
  const board = document.getElementById("board");
  board.innerHTML = "";
  const card = document.createElement("section");
  card.className = "card";
  card.innerHTML = "<div class='sec-head'><h2>" + esc(symbol) + "</h2><a class='ghost link' href='index.html?cat=Stocks'>Back</a></div><h1>" + esc(name || symbol) + "</h1><p class='price' id='lastPrice'>\u2014</p><p><a class='ghost link' id='yahooLink' href='" + esc(yahooQuoteUrl(symbol)) + "' target='_blank' rel='noopener'>Open in Yahoo Finance</a></p><p class='muted' id='whyStatus'>Loading the chart.</p><canvas id='chartBox'></canvas><p class='muted chart-hint'>Scroll to zoom. Drag to move. Double-click to reset.</p><dl class='facts' id='facts'></dl><div id='why'></div>";
  board.appendChild(card);
  const facts = document.getElementById("facts");
  try {
    const sleeve = isSleeveSymbol(symbol);
    let quote = {};
    let news = null;
    if (!sleeve) { try { quote = await loadQuote(symbol); } catch (e) {} }
    try { news = parseNews(await loadNews(symbol)); } catch (e) {}
    const series = await loadChart(symbol, "1y");
    const closes = series.closes;
    const rules = loadRules();
    const pack = explainPack(closes, rules);
    pack.times = series.times;
    const haveFundamentals = !sleeve && !!(quote.summaryDetail || quote.financialData || quote.earningsHistory || quote.defaultKeyStatistics);
    let looseState = haveFundamentals ? fundamentalCell("loose", quote, closes, rules) : "missing";
    let tightState = haveFundamentals ? fundamentalCell("tight", quote, closes, rules) : "missing";
    if (!sleeve && (looseState === "pass" || tightState === "pass")) {
      const confirmed = await confirmFundamentals(symbol, looseState, tightState, rules);
      looseState = confirmed.loose;
      tightState = confirmed.tight;
    }
    const tight = haveFundamentals ? tightChecks(quote, closes, rules) : null;
    const event = parseListedEvent(quote, series.events);
    const confidence = sleeve ? confidenceFromChecks(null, pack.checks, event, news) : (tight ? confidenceFromChecks(tight, pack.checks, event, news) : null);
    const size = confidence == null ? null : sizeFromScore(confidence, event, news);
    const price = pack.last;
    const priceEl = document.getElementById("lastPrice");
    priceEl.textContent = price.toFixed(2);
    document.getElementById("whyStatus").textContent = pack.signal.toUpperCase();
    document.getElementById("whyStatus").className = "res " + pack.signal;
    const looseChecks = haveFundamentals ? fiveChecks(quote, closes, rules) : null;
    const looseLabels = ["P/E and PEG", "20MA above 50MA, rising", "EPS beat", "D/E", "YoY revenue"];
    summaryRow(facts, "Loose", looseChecks ? (looseChecks.every(Boolean) ? "pass" : "fail") : "no data", looseChecks ? (looseChecks.every(Boolean) ? "pass" : "fail") : "");
    if (looseChecks) looseChecks.forEach((ok, i) => summaryRow(facts, "  " + looseLabels[i], ok ? "pass" : "fail", ok ? "pass" : "fail"));
    summaryRow(facts, "Tight", fundamentalLabel(tightState), tightState === "pass" || tightState === "fail" ? tightState : "");
    summaryRow(facts, "Technical analysis", pack.signal, pack.signal);
    summaryRow(facts, "Confidence", confidence == null ? "\u2014" : String(confidence));
    summaryRow(facts, "Size", size || "\u2014");
    const evText = event && event.text ? event.text : "";
    const evCls = event && event.kind === "earnings" && event.beat === true ? "beat" : event && event.kind === "earnings" && event.beat === false ? "miss" : "";
    summaryRow(facts, "Event", evText, evCls);
    const newsDt = document.createElement("dt");
    newsDt.textContent = "News";
    const newsDd = document.createElement("dd");
    if (news && news.title && news.link) {
      if (news.text) newsDd.appendChild(document.createTextNode(news.text + " "));
      const link = document.createElement("a");
      link.href = news.link;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = news.title;
      newsDd.appendChild(link);
    }
    facts.append(newsDt, newsDd);
    summaryRow(facts, "50-day", pack.trend ? pack.trend.toFixed(2) : "\u2014");
    summaryRow(facts, "200-day", pack.higher ? pack.higher.toFixed(2) : "\u2014");
    summaryRow(facts, "RSI", pack.r == null ? "\u2014" : pack.r.toFixed(0));
    const why = document.getElementById("why");
    const moveLine = newsMoveLine(news);
    const lines = pack.lines.slice();
    if (moveLine) lines.push(moveLine);
    lines.forEach((line) => { const para = document.createElement("p"); para.className = "why"; para.textContent = line; why.appendChild(para); });
    drawChart(document.getElementById("chartBox"), pack);
  } catch (e) {
    document.getElementById("whyStatus").textContent = "No chart data.";
  }
}

window.addEventListener("pagehide", () => { if (state.passes.length) saveScan(); });

const boot = new URLSearchParams(location.search);
if (boot.get("symbol")) drawSymbol(boot.get("symbol"), boot.get("name"));
else if (boot.get("cat") === "Stocks") drawStocks();
else if (boot.get("cat") === "Scanners" || boot.get("cat") === "ETFs" || boot.get("cat") === "Commodities") drawCategory(boot.get("cat"));
else drawHome();

// Diagnostic panel
(function() {
  const btn = document.getElementById("diagBtn");
  const panel = document.getElementById("diag");
  const logEl = document.getElementById("diagLog");
  const close = document.getElementById("diagClose");
  if (!btn || !panel || !logEl) return;
  const lines = [];
  function log(msg) {
    const t = new Date().toISOString().slice(11, 19);
    lines.push(t + " " + msg);
    if (lines.length > 40) lines.shift();
    logEl.textContent = lines.join("\n");
    console.log("[diag]", msg);
  }
  window.diagLog = log;
  btn.onclick = () => { panel.style.display = panel.style.display === "none" ? "block" : "none"; };
  if (close) close.onclick = () => { panel.style.display = "none"; };
  log("page " + location.href);
  log("base " + document.baseURI);
  const origGet = window.getJson;
  if (typeof getJson === "function") {
    window.getJson = async function(url) {
      log("fetch " + url);
      try {
        const r = await origGet(url);
        log("ok " + url + " " + (Array.isArray(r) ? r.length + " items" : typeof r));
        return r;
      } catch (e) {
        log("fail " + url + " " + (e && e.message || e));
        throw e;
      }
    };
  }
  log("diag ready");
})();
