import { SCAN_MAX_SUBREQUESTS, authorizeScanRequest } from "./scan-api.mjs";

/** Subrequest budgets declared per handler (Worker free-tier guardrails). */
export const JOURNAL_READ_SUBREQUESTS = 0;
export const JOURNAL_WRITE_SUBREQUESTS = 0;
export const JOURNAL_SYNC_SUBREQUESTS = SCAN_MAX_SUBREQUESTS;

const HL_INFO = "https://api.hyperliquid.xyz/info";
const HIP3_DEX = "xyz";

export function journalCoin(market, ticker) {
  const sym = String(ticker || "")
    .trim()
    .toUpperCase();
  if (market === "stock") return `xyz:${sym}`;
  return sym;
}

export function computeCloseMetrics(row, exitPx, closedPnlUsd = null) {
  const entry = Number(row.entry);
  const size = Number(row.size);
  const side = row.side;
  const riskUsd = Number(row.risk_usd);
  let pnl = closedPnlUsd;
  if (pnl == null && Number.isFinite(entry) && Number.isFinite(size) && Number.isFinite(exitPx)) {
    if (side === "short") pnl = (entry - exitPx) * size;
    else pnl = (exitPx - entry) * size;
  }
  let rMultiple = null;
  if (pnl != null && Number.isFinite(riskUsd) && riskUsd > 0) rMultiple = pnl / riskUsd;
  return { exit_px: exitPx, pnl_usd: pnl, r_multiple: rMultiple };
}

export function pickClosingFill(fills, coin) {
  const list = (fills || []).filter((f) => f && f.coin === coin);
  list.sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
  for (const f of list) {
    const closed = f.closedPnl != null ? Number(f.closedPnl) : null;
    if (closed != null && closed !== 0) return f;
  }
  return list[0] || null;
}

export function openPositionCoins(clearinghouseStates) {
  const out = new Set();
  for (const st of clearinghouseStates || []) {
    for (const ap of (st && st.assetPositions) || []) {
      const pos = (ap && ap.position) || {};
      const szi = Number(pos.szi || 0);
      if (Math.abs(szi) > 0 && pos.coin) out.add(pos.coin);
    }
  }
  return out;
}

function rowToJson(row) {
  if (!row) return null;
  return {
    id: row.id,
    created_at: row.created_at,
    market: row.market,
    ticker: row.ticker,
    side: row.side,
    entry: row.entry,
    size: row.size,
    notional: row.notional,
    stop: row.stop,
    target: row.target,
    risk_usd: row.risk_usd,
    leverage: row.leverage,
    thesis: row.thesis,
    status: row.status,
    sl_oid: row.sl_oid,
    tp_oid: row.tp_oid,
    exit_px: row.exit_px,
    exit_at: row.exit_at,
    pnl_usd: row.pnl_usd,
    r_multiple: row.r_multiple,
    notes: row.notes,
  };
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

function normalizeTradeInput(raw) {
  const market = String(raw.market || "").toLowerCase();
  if (market !== "crypto" && market !== "stock") throw new Error("invalid market");
  const ticker = String(raw.ticker || "")
    .trim()
    .toUpperCase();
  if (!ticker) throw new Error("ticker required");
  const status = String(raw.status || "open").toLowerCase();
  if (!["open", "closed", "passed"].includes(status)) throw new Error("invalid status");
  if (status === "passed") {
    return {
      market,
      ticker,
      status,
      thesis: String(raw.thesis || raw.reason || ""),
      side: null,
      entry: null,
      size: null,
      notional: null,
      stop: null,
      target: null,
      risk_usd: null,
      leverage: null,
      sl_oid: null,
      tp_oid: null,
      notes: raw.notes != null ? String(raw.notes) : null,
    };
  }
  const side = String(raw.side || "").toLowerCase();
  if (side !== "long" && side !== "short") throw new Error("invalid side");
  return {
    market,
    ticker,
    status,
    side,
    entry: raw.entry != null ? Number(raw.entry) : null,
    size: raw.size != null ? Number(raw.size) : null,
    notional: raw.notional != null ? Number(raw.notional) : null,
    stop: raw.stop != null ? Number(raw.stop) : null,
    target: raw.target != null ? Number(raw.target) : null,
    risk_usd: raw.risk_usd != null ? Number(raw.risk_usd) : null,
    leverage: raw.leverage != null ? parseInt(raw.leverage, 10) : null,
    thesis: raw.thesis != null ? String(raw.thesis) : null,
    sl_oid: raw.sl_oid != null ? String(raw.sl_oid) : null,
    tp_oid: raw.tp_oid != null ? String(raw.tp_oid) : null,
    notes: raw.notes != null ? String(raw.notes) : null,
  };
}

export async function insertTrade(db, data) {
  const row = normalizeTradeInput(data);
  const res = await db
    .prepare(
      `INSERT INTO trades (market, ticker, side, entry, size, notional, stop, target, risk_usd, leverage, thesis, status, sl_oid, tp_oid, notes)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
       RETURNING *`,
    )
    .bind(
      row.market,
      row.ticker,
      row.side,
      row.entry,
      row.size,
      row.notional,
      row.stop,
      row.target,
      row.risk_usd,
      row.leverage,
      row.thesis,
      row.status,
      row.sl_oid,
      row.tp_oid,
      row.notes,
    )
    .first();
  return rowToJson(res);
}

export async function patchTrade(db, id, patch) {
  const allowed = ["status", "exit_px", "exit_at", "pnl_usd", "r_multiple", "notes", "sl_oid", "tp_oid"];
  const sets = [];
  const binds = [];
  let i = 1;
  for (const key of allowed) {
    if (patch[key] === undefined) continue;
    sets.push(`${key} = ?${i++}`);
    binds.push(patch[key]);
  }
  if (!sets.length) throw new Error("no fields to update");
  binds.push(id);
  await db.prepare(`UPDATE trades SET ${sets.join(", ")} WHERE id = ?${i}`).bind(...binds).run();
  const row = await db.prepare("SELECT * FROM trades WHERE id = ?1").bind(id).first();
  return rowToJson(row);
}

export async function listTrades(db, filters = {}) {
  let sql = "SELECT * FROM trades WHERE 1=1";
  const binds = [];
  let i = 1;
  if (filters.status) {
    sql += ` AND status = ?${i++}`;
    binds.push(String(filters.status).toLowerCase());
  }
  if (filters.ticker) {
    sql += ` AND ticker = ?${i++}`;
    binds.push(
      String(filters.ticker)
        .trim()
        .toUpperCase(),
    );
  }
  sql += " ORDER BY datetime(created_at) DESC LIMIT 500";
  const { results } = await db.prepare(sql).bind(...binds).all();
  return (results || []).map(rowToJson);
}

export async function syncJournalTrades(env, deps = {}) {
  const db = env.JOURNAL_DB;
  const address = (env.HL_ACCOUNT_ADDRESS || "").trim();
  if (!db) throw new Error("JOURNAL_DB not bound");
  if (!address) throw new Error("HL_ACCOUNT_ADDRESS not set");

  const fetchFn = deps.fetch || fetch;
  let subrequests = 0;
  const budget = JOURNAL_SYNC_SUBREQUESTS;

  async function hl(body) {
    subrequests += 1;
    if (subrequests > budget) throw new Error("journal_sync_subrequest_budget");
    return hlPost(fetchFn, body);
  }

  const openRows = (await listTrades(db, { status: "open" })).filter((r) => r && r.status === "open");
  const mainState = await hl({ type: "clearinghouseState", user: address });
  const xyzState = await hl({ type: "clearinghouseState", user: address, dex: HIP3_DEX });
  const fills = await hl({ type: "userFills", user: address });

  const openCoins = openPositionCoins([mainState, xyzState]);
  const closed = [];
  const nowIso = new Date().toISOString();

  for (const row of openRows) {
    const coin = journalCoin(row.market, row.ticker);
    if (openCoins.has(coin)) continue;
    const fill = pickClosingFill(fills, coin);
    const exitPx = fill ? Number(fill.px) : null;
    const closedPnl = fill && fill.closedPnl != null ? Number(fill.closedPnl) : null;
    const metrics = computeCloseMetrics(row, exitPx, closedPnl);
    const patch = {
      status: "closed",
      exit_px: metrics.exit_px,
      exit_at: nowIso,
      pnl_usd: metrics.pnl_usd,
      r_multiple: metrics.r_multiple,
    };
    const updated = await patchTrade(db, row.id, patch);
    closed.push(updated);
  }

  return {
    ok: true,
    subrequests,
    budget,
    closed_count: closed.length,
    closed,
  };
}

export function journalStats(trades) {
  const closed = (trades || []).filter((t) => t && t.status === "closed");
  const wins = closed.filter((t) => Number(t.pnl_usd) > 0).length;
  const totalPnl = closed.reduce((s, t) => s + Number(t.pnl_usd || 0), 0);
  const rs = closed.map((t) => Number(t.r_multiple)).filter((r) => Number.isFinite(r));
  const avgR = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
  const winRate = closed.length ? wins / closed.length : null;
  let cum = 0;
  const equity = closed
    .slice()
    .reverse()
    .map((t) => {
      cum += Number(t.pnl_usd || 0);
      return cum;
    });
  return { winRate, totalPnl, avgR, equity, closedCount: closed.length, wins };
}

export async function handleJournalRequest(req, url, env, cors) {
  const path = url.pathname;
  const method = req.method;
  const jsonHeaders = { ...cors, "content-type": "application/json", "cache-control": "no-store" };

  if (!env.JOURNAL_DB) {
    return new Response(JSON.stringify({ error: "Journal DB not configured" }), { status: 503, headers: jsonHeaders });
  }

  if (path === "/api/journal/sync" && method === "GET") {
    try {
      const result = await syncJournalTrades(env);
      return new Response(JSON.stringify(result), { headers: jsonHeaders });
    } catch (e) {
      return new Response(JSON.stringify({ error: "Sync failed", message: String(e && e.message ? e.message : e) }), {
        status: 500,
        headers: jsonHeaders,
      });
    }
  }

  if (path === "/api/journal" && method === "GET") {
    const status = url.searchParams.get("status");
    const ticker = url.searchParams.get("ticker");
    const rows = await listTrades(env.JOURNAL_DB, { status, ticker });
    const stats = journalStats(rows);
    return new Response(JSON.stringify({ trades: rows, stats, subrequest_budget: JOURNAL_READ_SUBREQUESTS }), {
      headers: jsonHeaders,
    });
  }

  if (path === "/api/journal" && method === "POST") {
    if (!authorizeScanRequest(req, env)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    try {
      const body = await req.json();
      const row = await insertTrade(env.JOURNAL_DB, body);
      return new Response(JSON.stringify({ trade: row, subrequest_budget: JOURNAL_WRITE_SUBREQUESTS }), {
        status: 201,
        headers: jsonHeaders,
      });
    } catch (e) {
      return new Response(JSON.stringify({ error: "Bad request", message: String(e && e.message ? e.message : e) }), {
        status: 400,
        headers: jsonHeaders,
      });
    }
  }

  const patchMatch = /^\/api\/journal\/(\d+)$/.exec(path);
  if (patchMatch && method === "PATCH") {
    if (!authorizeScanRequest(req, env)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    try {
      const id = parseInt(patchMatch[1], 10);
      const body = await req.json();
      const row = await patchTrade(env.JOURNAL_DB, id, body);
      return new Response(JSON.stringify({ trade: row, subrequest_budget: JOURNAL_WRITE_SUBREQUESTS }), { headers: jsonHeaders });
    } catch (e) {
      return new Response(JSON.stringify({ error: "Bad request", message: String(e && e.message ? e.message : e) }), {
        status: 400,
        headers: jsonHeaders,
      });
    }
  }

  return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: jsonHeaders });
}