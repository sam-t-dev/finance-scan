import { authorizeScanRequest, HL_INFO_URL } from "./scan-api.mjs";
import { verifyAccessJwt } from "./access-jwt.mjs";
import { authorizeBearerOrAccess } from "./portfolio-api.mjs";

export const BASKET_READ_SUBREQUESTS = 2;
export const BASKET_WRITE_SUBREQUESTS = 0;
export const BASKET_GENERATE_SUBREQUESTS = 4;

export const BASKET_UNIVERSE_KV_KEY = "basket:hl-universe:v1";
export const BASKET_UNIVERSE_TTL_SEC = 60 * 60;

export const BASKET_GENERATE_MAX = 20;
export const BASKET_GENERATE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const BASKET_GENERATE_KV_PREFIX = "basket:gen:";

export const BASKET_MIN_LEGS = 3;
export const BASKET_MAX_LEGS = 10;
export const BASKET_CRYPTO = new Set(["BTC", "ETH", "SOL"]);
export const HIP3_DEX = "xyz";

export const TRADE_PLAN_MAX_LEVERAGE = 5;
export const TRADE_PLAN_MAX_POSITIONS = 10;

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

export async function authorizeBasketWrite(req, env) {
  return authorizeBearerOrAccess(req, env);
}

async function hlPost(fetchFn, body) {
  const res = await fetchFn(HL_INFO_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("hyperliquid " + res.status);
  return res.json();
}

export function tickersFromXyzMetaAndCtxs(meta, allowedOnly = true) {
  const universe = (meta && meta.universe) || [];
  const out = new Set();
  for (const row of universe) {
    const name = row && row.name;
    if (typeof name !== "string" || !name.startsWith("xyz:")) continue;
    const sym = name.slice(4).toUpperCase();
    if (!/^[A-Z0-9]+$/.test(sym)) continue;
    out.add(sym);
  }
  if (!allowedOnly) return out;
  return out;
}

export function buildMarkMaps(mainPack, xyzPack) {
  const marks = new Map();
  function ingest(meta, ctxs) {
    const universe = (meta && meta.universe) || [];
    for (let i = 0; i < universe.length; i++) {
      const name = universe[i] && universe[i].name;
      const ctx = ctxs[i] || {};
      const px = Number(ctx.markPx);
      if (!name || !Number.isFinite(px)) continue;
      marks.set(name, px);
      if (name.startsWith("xyz:")) marks.set(name.slice(4).toUpperCase(), px);
    }
  }
  if (mainPack) ingest(mainPack[0], mainPack[1]);
  if (xyzPack) ingest(xyzPack[0], xyzPack[1]);
  return marks;
}

export function legHlCoin(leg) {
  const ticker = String(leg.ticker || "")
    .trim()
    .toUpperCase();
  if (leg.market === "crypto") return ticker;
  return `xyz:${ticker}`;
}

export function markForLeg(leg, marks) {
  const coin = legHlCoin(leg);
  if (marks.has(coin)) return marks.get(coin);
  const t = String(leg.ticker || "").toUpperCase();
  return marks.get(t) ?? null;
}

export function filterLegsToAllowed(legs, stockTickers) {
  const allowedStock = stockTickers instanceof Set ? stockTickers : new Set(stockTickers);
  const out = [];
  for (const leg of legs || []) {
    const ticker = String(leg.ticker || "")
      .trim()
      .toUpperCase();
    const market = String(leg.market || "").toLowerCase();
    if (!ticker) continue;
    if (market === "crypto") {
      if (!BASKET_CRYPTO.has(ticker)) continue;
    } else if (market === "stock") {
      if (!allowedStock.has(ticker)) continue;
    } else continue;
    const side = String(leg.side || "long").toLowerCase();
    if (side !== "long" && side !== "short") continue;
    out.push({
      ticker,
      market: market === "crypto" ? "crypto" : "stock",
      weight: Number(leg.weight) || 0,
      side,
      rationale: leg.rationale != null ? String(leg.rationale) : "",
    });
  }
  return out;
}

export function normalizeLegWeights(legs) {
  const rows = (legs || []).map((l) => ({ ...l }));
  let sum = rows.reduce((s, l) => s + Math.max(0, Number(l.weight) || 0), 0);
  if (sum <= 0 && rows.length) {
    const each = 100 / rows.length;
    rows.forEach((l) => {
      l.weight = each;
    });
    return rows;
  }
  for (const l of rows) {
    l.weight = (Math.max(0, Number(l.weight) || 0) / sum) * 100;
  }
  return rows;
}

/** Weighted basket % return since save (decimal, e.g. 0.05 = +5%). */
export function computeBasketReturnPct(legs) {
  let total = 0;
  for (const leg of legs || []) {
    const w = Number(leg.weight) || 0;
    const entry = Number(leg.entryPx != null ? leg.entryPx : leg.markPx);
    const mark = Number(leg.livePx != null ? leg.livePx : leg.markPx);
    if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(mark)) continue;
    const side = String(leg.side || "long").toLowerCase();
    let legRet = (mark - entry) / entry;
    if (side === "short") legRet = -legRet;
    total += (w / 100) * legRet;
  }
  return total;
}

export function computeTradePlan(accountValue, legs) {
  const av = Number(accountValue);
  if (!Number.isFinite(av) || av <= 0) return { legs: [], buyingPower: 0 };
  const buyingPower = av * TRADE_PLAN_MAX_LEVERAGE;
  const rows = normalizeLegWeights((legs || []).slice(0, TRADE_PLAN_MAX_POSITIONS));
  const planLegs = rows.map((leg) => {
    const notional = (Number(leg.weight) / 100) * buyingPower;
    const mark = Number(leg.markPx || leg.livePx);
    const size = Number.isFinite(mark) && mark > 0 ? notional / mark : null;
    return {
      ticker: leg.ticker,
      market: leg.market,
      side: leg.side,
      weight: leg.weight,
      notional,
      markPx: Number.isFinite(mark) ? mark : null,
      size,
    };
  });
  return { buyingPower, maxLeverage: TRADE_PLAN_MAX_LEVERAGE, maxPositions: TRADE_PLAN_MAX_POSITIONS, legs: planLegs };
}

export function basketModelId(env) {
  const raw = (env && env.BASKET_MODEL) || "meta-llama/llama-3.2-3b-instruct:free";
  return String(raw).trim() || "meta-llama/llama-3.2-3b-instruct:free";
}

export function assertFreeModel(model) {
  if (!String(model).includes(":free")) {
    throw new Error("BASKET_MODEL must be a :free OpenRouter model");
  }
}

export function parseLlmBasketJson(text) {
  const trimmed = String(text || "").trim();
  let raw = trimmed;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence) raw = fence[1].trim();
  const parsed = JSON.parse(raw);
  const legs = parsed.legs || parsed.assets || parsed.holdings;
  if (!Array.isArray(legs)) throw new Error("invalid basket JSON");
  return {
    name: String(parsed.name || parsed.title || "Generated basket").slice(0, 120),
    thesis: String(parsed.thesis || parsed.summary || "").slice(0, 2000),
    legs,
  };
}

export async function loadAllowedUniverse(env, deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const kv = env.SCAN_LIMITS;
  if (kv && !deps.skipCache) {
    const cached = await kv.get(BASKET_UNIVERSE_KV_KEY);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {}
    }
  }
  const xyz = await hlPost(fetchFn, { type: "metaAndAssetCtxs", dex: HIP3_DEX });
  const main = await hlPost(fetchFn, { type: "metaAndAssetCtxs", dex: "" });
  const stockSet = tickersFromXyzMetaAndCtxs(xyz[0]);
  const marks = buildMarkMaps(main, xyz);
  const payload = { stockTickers: [...stockSet], marks: Object.fromEntries(marks), at: Date.now() };
  if (kv) {
    await kv.put(BASKET_UNIVERSE_KV_KEY, JSON.stringify(payload), { expirationTtl: BASKET_UNIVERSE_TTL_SEC });
  }
  return payload;
}

export async function checkBasketGenerateRateLimit(env, ip, deps = {}) {
  const key = BASKET_GENERATE_KV_PREFIX + ip;
  const now = deps.now == null ? Date.now() : deps.now;
  let raw = deps.kvGet ? await deps.kvGet(key) : await env.SCAN_LIMITS.get(key);
  let stamps = [];
  if (raw) {
    try {
      stamps = JSON.parse(raw).filter((t) => now - t < BASKET_GENERATE_WINDOW_MS);
    } catch (e) {}
  }
  if (stamps.length >= BASKET_GENERATE_MAX) {
    const oldest = Math.min(...stamps);
    const retryAfter = Math.ceil((oldest + BASKET_GENERATE_WINDOW_MS - now) / 1000);
    return { ok: false, retryAfter, remaining: 0 };
  }
  stamps.push(now);
  const ttl = Math.ceil(BASKET_GENERATE_WINDOW_MS / 1000);
  const val = JSON.stringify(stamps);
  if (deps.kvPut) await deps.kvPut(key, val, ttl);
  else await env.SCAN_LIMITS.put(key, val, { expirationTtl: ttl });
  return { ok: true, remaining: BASKET_GENERATE_MAX - stamps.length, retryAfter: null };
}

function rowToJson(row, extras = {}) {
  if (!row) return null;
  let legs = [];
  try {
    legs = JSON.parse(row.legs || "[]");
  } catch (e) {
    legs = [];
  }
  return {
    id: row.id,
    created_at: row.created_at,
    name: row.name,
    prompt: row.prompt,
    thesis: row.thesis,
    legs,
    status: row.status,
    ...extras,
  };
}

export async function enrichBasketsWithLiveMarks(baskets, marksObj) {
  const marks = new Map(Object.entries(marksObj || {}));
  return baskets.map((b) => {
    const legs = (b.legs || []).map((leg) => {
      const livePx = markForLeg(leg, marks);
      return { ...leg, livePx: livePx != null ? livePx : leg.markPx };
    });
    return {
      ...b,
      legs,
      returnPct: computeBasketReturnPct(legs),
    };
  });
}

export async function listBaskets(db, { includeArchived = false } = {}) {
  let sql = "SELECT * FROM baskets WHERE 1=1";
  if (!includeArchived) sql += " AND status != 'archived'";
  sql += " ORDER BY datetime(created_at) DESC LIMIT 100";
  const { results } = await db.prepare(sql).all();
  return (results || []).map((r) => rowToJson(r));
}

export async function getBasket(db, id) {
  const row = await db.prepare("SELECT * FROM baskets WHERE id = ?1").bind(id).first();
  return rowToJson(row);
}

export async function insertBasket(db, data) {
  const legs = JSON.stringify(data.legs || []);
  const row = await db
    .prepare(
      `INSERT INTO baskets (name, prompt, thesis, legs, status)
       VALUES (?1, ?2, ?3, ?4, ?5) RETURNING *`,
    )
    .bind(data.name, data.prompt || null, data.thesis || null, legs, data.status || "draft")
    .first();
  return rowToJson(row);
}

export async function patchBasket(db, id, patch) {
  const cur = await getBasket(db, id);
  if (!cur) throw new Error("not found");
  const name = patch.name !== undefined ? String(patch.name) : cur.name;
  const status = patch.status !== undefined ? String(patch.status).toLowerCase() : cur.status;
  if (!["draft", "traded", "archived"].includes(status)) throw new Error("invalid status");
  let legs = cur.legs;
  if (patch.legs !== undefined) {
    legs = patch.legs;
    legs = legs.map((leg) => {
      const entryPx = leg.entryPx != null ? leg.entryPx : leg.markPx;
      return { ...leg, entryPx };
    });
  }
  await db
    .prepare("UPDATE baskets SET name = ?1, status = ?2, legs = ?3 WHERE id = ?4")
    .bind(name, status, JSON.stringify(legs), id)
    .run();
  return getBasket(db, id);
}

async function openRouterGenerate(env, prompt, allowedList, deps = {}) {
  const model = basketModelId(env);
  assertFreeModel(model);
  const key = env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY not configured");
  const system = `You build thematic trade baskets for Hyperliquid. Respond with ONLY valid JSON (no markdown): {"name":"...","thesis":"...","legs":[{"ticker":"...","market":"stock|crypto","weight":number,"side":"long|short","rationale":"..."}]}
Rules:
- Choose 3-10 legs; weights are positive numbers (they will be normalized to 100).
- tickers MUST be from this allowlist only. For stocks use ticker without xyz: prefix. For crypto only BTC, ETH, SOL.
ALLOWED: ${allowedList.join(", ")}`;
  const fetchFn = deps.fetch || fetch;
  const res = await fetchFn(OPENROUTER_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + key,
      "HTTP-Referer": "https://scan.frlabs.app",
      "X-Title": "finance-scan-baskets",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: String(prompt || "").slice(0, 4000) },
      ],
      temperature: 0.4,
    }),
  });
  if (!res.ok) throw new Error("openrouter " + res.status);
  const data = await res.json();
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return parseLlmBasketJson(content);
}

export async function generateBasketFromPrompt(env, prompt, deps = {}) {
  const universe = await loadAllowedUniverse(env, deps);
  const stockSet = new Set(universe.stockTickers);
  const marks = new Map(Object.entries(universe.marks || {}));
  const allowedList = [...stockSet, ...BASKET_CRYPTO];

  let subrequests = 2;
  const parsed = await openRouterGenerate(env, prompt, allowedList, deps);
  subrequests += 1;

  let legs = filterLegsToAllowed(parsed.legs, stockSet);
  legs = normalizeLegWeights(legs);
  if (legs.length > BASKET_MAX_LEGS) {
    legs.sort((a, b) => b.weight - a.weight);
    legs = legs.slice(0, BASKET_MAX_LEGS);
    legs = normalizeLegWeights(legs);
  }
  if (legs.length < BASKET_MIN_LEGS) {
    throw new Error("too few allowed legs after filtering");
  }

  legs = legs.map((leg) => {
    const markPx = markForLeg(leg, marks);
    return { ...leg, markPx: markPx != null ? markPx : null };
  });

  return {
    name: parsed.name,
    thesis: parsed.thesis,
    prompt: String(prompt || ""),
    legs,
    status: "draft",
    subrequests,
    subrequest_budget: BASKET_GENERATE_SUBREQUESTS,
  };
}

export async function handleBasketsRequest(req, url, env, cors, deps = {}) {
  const path = url.pathname;
  const method = req.method;
  const jsonHeaders = { ...cors, "content-type": "application/json", "cache-control": "no-store" };

  if (!env.JOURNAL_DB) {
    return new Response(JSON.stringify({ error: "Baskets DB not configured" }), { status: 503, headers: jsonHeaders });
  }

  const idMatch = /^\/api\/baskets\/(\d+)$/.exec(path);

  if (path === "/api/baskets/generate" && method === "POST") {
    if (!(await authorizeBasketWrite(req, env))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    const ip = deps.ipOf ? deps.ipOf(req) : "0.0.0.0";
    if (!env.SCAN_LIMITS) {
      return new Response(JSON.stringify({ error: "Rate limits not configured" }), { status: 503, headers: jsonHeaders });
    }
    const rl = await checkBasketGenerateRateLimit(env, ip, deps);
    if (!rl.ok) {
      const headers = { ...jsonHeaders };
      if (rl.retryAfter != null) headers["retry-after"] = String(rl.retryAfter);
      return new Response(
        JSON.stringify({ error: "Generate limit reached", limit: BASKET_GENERATE_MAX, retryAfter: rl.retryAfter }),
        { status: 429, headers },
      );
    }
    try {
      const body = await req.json();
      const draft = await generateBasketFromPrompt(env, body.prompt, deps);
      const saved = await insertBasket(env.JOURNAL_DB, draft);
      const universe = await loadAllowedUniverse(env, { ...deps, skipCache: true }).catch(() => ({ marks: {} }));
      const [enriched] = await enrichBasketsWithLiveMarks([saved], universe.marks);
      return new Response(
        JSON.stringify({ basket: enriched, remaining: rl.remaining, subrequest_budget: BASKET_GENERATE_SUBREQUESTS }),
        { status: 201, headers: jsonHeaders },
      );
    } catch (e) {
      return new Response(JSON.stringify({ error: "Generate failed", message: String(e && e.message ? e.message : e) }), {
        status: 400,
        headers: jsonHeaders,
      });
    }
  }

  if (path === "/api/baskets" && method === "GET") {
    let rows = await listBaskets(env.JOURNAL_DB);
    try {
      const universe = await loadAllowedUniverse(env, deps);
      rows = await enrichBasketsWithLiveMarks(rows, universe.marks);
    } catch (e) {
      rows = rows.map((b) => ({ ...b, returnPct: computeBasketReturnPct(b.legs) }));
    }
    return new Response(JSON.stringify({ baskets: rows, subrequest_budget: BASKET_READ_SUBREQUESTS }), { headers: jsonHeaders });
  }

  if (path === "/api/baskets" && method === "POST") {
    if (!(await authorizeBasketWrite(req, env))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    try {
      const body = await req.json();
      const legs = (body.legs || []).map((leg) => ({
        ...leg,
        entryPx: leg.entryPx != null ? leg.entryPx : leg.markPx,
      }));
      const saved = await insertBasket(env.JOURNAL_DB, { ...body, legs, status: body.status || "draft" });
      return new Response(JSON.stringify({ basket: saved, subrequest_budget: BASKET_WRITE_SUBREQUESTS }), {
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

  if (idMatch && method === "GET") {
    const id = parseInt(idMatch[1], 10);
    const row = await getBasket(env.JOURNAL_DB, id);
    if (!row) return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: jsonHeaders });
    let enriched = row;
    try {
      const universe = await loadAllowedUniverse(env, deps);
      [enriched] = await enrichBasketsWithLiveMarks([row], universe.marks);
    } catch (e) {}
    return new Response(JSON.stringify({ basket: enriched, subrequest_budget: BASKET_READ_SUBREQUESTS }), { headers: jsonHeaders });
  }

  if (idMatch && method === "PATCH") {
    if (!(await authorizeBasketWrite(req, env))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    try {
      const id = parseInt(idMatch[1], 10);
      const body = await req.json();
      const row = await patchBasket(env.JOURNAL_DB, id, body);
      return new Response(JSON.stringify({ basket: row, subrequest_budget: BASKET_WRITE_SUBREQUESTS }), { headers: jsonHeaders });
    } catch (e) {
      return new Response(JSON.stringify({ error: "Bad request", message: String(e && e.message ? e.message : e) }), {
        status: 400,
        headers: jsonHeaders,
      });
    }
  }

  if (idMatch && method === "DELETE") {
    if (!(await authorizeBasketWrite(req, env))) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: jsonHeaders });
    }
    const id = parseInt(idMatch[1], 10);
    await patchBasket(env.JOURNAL_DB, id, { status: "archived" });
    return new Response(JSON.stringify({ ok: true, subrequest_budget: BASKET_WRITE_SUBREQUESTS }), { headers: jsonHeaders });
  }

  return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: jsonHeaders });
}