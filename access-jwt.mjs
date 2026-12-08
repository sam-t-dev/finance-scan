/** Cloudflare Access JWT verification (Cf-Access-Jwt-Assertion). */

export const JWKS_CACHE_MS = 5 * 60 * 1000;

let jwksCache = { at: 0, team: "", keys: [] };

function b64UrlDecode(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function parseJwt(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64UrlDecode(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(b64UrlDecode(parts[1])));
    return { header, payload, signingInput: parts[0] + "." + parts[1], signature: parts[2] };
  } catch {
    return null;
  }
}

export function validateAccessClaims(payload, env, nowSec = Math.floor(Date.now() / 1000)) {
  const team = env && env.ACCESS_TEAM;
  const aud = env && env.ACCESS_AUD;
  if (!team || !aud) return { ok: false, reason: "access_not_configured" };
  if (!payload || typeof payload !== "object") return { ok: false, reason: "invalid_payload" };
  const iss = `https://${team}.cloudflareaccess.com`;
  if (payload.iss !== iss) return { ok: false, reason: "bad_iss" };
  const audOk = payload.aud === aud || (Array.isArray(payload.aud) && payload.aud.includes(aud));
  if (!audOk) return { ok: false, reason: "bad_aud" };
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) return { ok: false, reason: "expired" };
  return { ok: true };
}

async function fetchJwks(team, fetchFn, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && jwksCache.team === team && now - jwksCache.at < JWKS_CACHE_MS && jwksCache.keys.length) {
    return jwksCache.keys;
  }
  const url = `https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`;
  const res = await fetchFn(url);
  if (!res.ok) throw new Error("jwks_fetch_" + res.status);
  const data = await res.json();
  const keys = (data && data.keys) || [];
  jwksCache = { at: now, team, keys };
  return keys;
}

export async function resolveJwkByKid(team, kid, fetchFn) {
  let keys = await fetchJwks(team, fetchFn, false);
  let jwk = keys.find((k) => k.kid === kid);
  if (jwk) return jwk;
  keys = await fetchJwks(team, fetchFn, true);
  return keys.find((k) => k.kid === kid) || null;
}

async function importRsaKey(jwk) {
  return crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export async function verifyAccessJwt(token, env, deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const parsed = parseJwt(token);
  if (!parsed) return { ok: false, reason: "malformed_jwt" };
  const claims = validateAccessClaims(parsed.payload, env, deps.nowSec);
  if (!claims.ok) return claims;
  const team = env.ACCESS_TEAM;
  const kid = parsed.header && parsed.header.kid;
  let jwk;
  try {
    jwk = await resolveJwkByKid(team, kid, fetchFn);
  } catch {
    return { ok: false, reason: "jwks_unavailable" };
  }
  if (!jwk) return { ok: false, reason: "unknown_kid" };
  try {
    const key = await importRsaKey(jwk);
    const sig = b64UrlDecode(parsed.signature);
    const data = new TextEncoder().encode(parsed.signingInput);
    const valid = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sig, data);
    return valid ? { ok: true } : { ok: false, reason: "bad_signature" };
  } catch {
    return { ok: false, reason: "verify_error" };
  }
}

export function _resetJwksCacheForTests() {
  jwksCache = { at: 0, team: "", keys: [] };
}