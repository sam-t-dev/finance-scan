import { verifyAccessJwt } from "./access-jwt.mjs";

export const CUSTOM_DOMAIN = "scan.frlabs.app";
export const SITE_ORIGIN = `https://${CUSTOM_DOMAIN}`;

export function isWorkersDevHost(hostname) {
  return typeof hostname === "string" && hostname.endsWith(".workers.dev");
}

export function isCustomSiteHost(hostname) {
  return hostname === CUSTOM_DOMAIN;
}

export function isScanApiPath(pathname) {
  return pathname === "/api/scan" || pathname === "/api/scan/universe" || pathname.startsWith("/api/scan/");
}

export function isJournalApiPath(pathname) {
  return pathname === "/api/journal" || pathname.startsWith("/api/journal/");
}

export function journalWriteMethod(method) {
  return method === "POST" || method === "PATCH";
}

export function isBearerExemptPath(pathname, method) {
  if (isScanApiPath(pathname)) return true;
  if (isJournalApiPath(pathname) && journalWriteMethod(method)) return true;
  return false;
}

export function scanOrJournalApi(pathname) {
  return isScanApiPath(pathname) || isJournalApiPath(pathname);
}

function redirectToSite(url) {
  const dest = SITE_ORIGIN + url.pathname + url.search;
  return Response.redirect(dest, 302);
}

function jsonErr(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function enforceSiteAccess(req, url, env, authorizeBearer) {
  const host = url.hostname;
  const path = url.pathname;
  const method = req.method;

  if (isWorkersDevHost(host)) {
    if (scanOrJournalApi(path)) {
      if (!authorizeBearer(req, env)) return jsonErr(401, { error: "Unauthorized" });
      return null;
    }
    return redirectToSite(url);
  }

  if (isCustomSiteHost(host)) {
    if (isBearerExemptPath(path, method)) {
      if (!authorizeBearer(req, env)) return jsonErr(401, { error: "Unauthorized" });
      return null;
    }
    const jwt = req.headers.get("Cf-Access-Jwt-Assertion");
    const verdict = await verifyAccessJwt(jwt, env);
    if (!verdict.ok) return jsonErr(403, { error: "Access required", reason: verdict.reason });
    return null;
  }

  return jsonErr(403, { error: "Forbidden" });
}