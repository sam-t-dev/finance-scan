import { verifyAccessJwt } from "./access-jwt.mjs";

export const CUSTOM_DOMAIN = "scan.frlabs.app";

export function isWorkersDevHost(hostname) {
  return typeof hostname === "string" && hostname.endsWith(".workers.dev");
}

export function isCustomSiteHost(hostname) {
  return hostname === CUSTOM_DOMAIN;
}

export function isAllowedAppHost(hostname) {
  return isWorkersDevHost(hostname) || isCustomSiteHost(hostname);
}

export function isScanApiPath(pathname) {
  return pathname === "/api/scan" || pathname === "/api/scan/universe" || pathname.startsWith("/api/scan/");
}

export function isJournalApiPath(pathname) {
  return pathname === "/api/journal" || pathname.startsWith("/api/journal/");
}

export function isCryptoApiPath(pathname) {
  return pathname === "/api/crypto" || pathname.startsWith("/api/crypto/");
}

export function isBasketsApiPath(pathname) {
  return pathname === "/api/baskets" || pathname.startsWith("/api/baskets/");
}

export function isPortfolioApiPath(pathname) {
  return pathname === "/api/portfolio" || pathname.startsWith("/api/portfolio/");
}

export function scanOrJournalApi(pathname) {
  return (
    isScanApiPath(pathname) ||
    isJournalApiPath(pathname) ||
    isCryptoApiPath(pathname) ||
    isBasketsApiPath(pathname) ||
    isPortfolioApiPath(pathname)
  );
}

function jsonErr(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

async function requireAccessJwt(req, env) {
  const jwt = req.headers.get("Cf-Access-Jwt-Assertion");
  const verdict = await verifyAccessJwt(jwt, env);
  if (!verdict.ok) return jsonErr(403, { error: "Access required", reason: verdict.reason });
  return null;
}

export async function enforceSiteAccess(req, url, env, authorizeBearer) {
  const host = url.hostname;
  const path = url.pathname;
  const method = req.method;

  if (!isAllowedAppHost(host)) {
    return jsonErr(403, { error: "Forbidden" });
  }

  if (scanOrJournalApi(path)) {
    if (authorizeBearer(req, env)) return null;
    const jwt = req.headers.get("Cf-Access-Jwt-Assertion");
    const verdict = await verifyAccessJwt(jwt, env);
    if (verdict.ok) return null;
    if (method === "GET") return requireAccessJwt(req, env);
    return jsonErr(401, { error: "Unauthorized" });
  }

  return requireAccessJwt(req, env);
}