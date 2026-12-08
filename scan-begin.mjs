/** Per-IP browser scan start allowance (KV-backed). Bearer-authed callers skip the cap. */

export const SCAN_BEGIN_MAX = 8;
export const SCAN_BEGIN_WINDOW_MS = 3 * 60 * 60 * 1000;

export function scanBeginWindowHours() {
  return SCAN_BEGIN_WINDOW_MS / (60 * 60 * 1000);
}

export async function handleScanBegin(req, env, deps = {}) {
  const authorizeBearer = deps.authorizeBearer;
  const ipOf = deps.ipOf || (() => "0.0.0.0");
  const now = deps.now == null ? Date.now() : deps.now;

  if (authorizeBearer && authorizeBearer(req, env)) {
    return {
      status: 200,
      body: {
        ok: true,
        remaining: SCAN_BEGIN_MAX,
        windowHours: scanBeginWindowHours(),
        capped: false,
      },
    };
  }

  const ip = ipOf(req);
  const key = "scan:" + ip;
  let raw = deps.kvGet ? await deps.kvGet(key) : await env.SCAN_LIMITS.get(key);
  let stamps = [];
  if (raw) {
    try {
      stamps = JSON.parse(raw).filter((t) => now - t < SCAN_BEGIN_WINDOW_MS);
    } catch (e) {}
  }
  if (stamps.length >= SCAN_BEGIN_MAX) {
    const oldest = Math.min(...stamps);
    const retry = Math.ceil((oldest + SCAN_BEGIN_WINDOW_MS - now) / 1000);
    return {
      status: 429,
      body: {
        error: "Scan limit reached",
        limit: SCAN_BEGIN_MAX,
        windowHours: scanBeginWindowHours(),
        retryAfter: retry,
      },
      retryAfter: retry,
    };
  }
  stamps.push(now);
  const ttl = Math.ceil(SCAN_BEGIN_WINDOW_MS / 1000);
  const payload = JSON.stringify(stamps);
  if (deps.kvPut) await deps.kvPut(key, payload, ttl);
  else await env.SCAN_LIMITS.put(key, payload, { expirationTtl: ttl });

  return {
    status: 200,
    body: {
      ok: true,
      remaining: SCAN_BEGIN_MAX - stamps.length,
      windowHours: scanBeginWindowHours(),
      capped: true,
    },
  };
}