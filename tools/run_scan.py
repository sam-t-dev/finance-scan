#!/usr/bin/env python3
"""Batch POST /api/scan for the full xyz universe (Worker free-tier subrequest budget)."""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

USER_AGENT = "finance-scan-runner/1.0 (+sam-t-dev)"
DEFAULT_TOKEN_PATH = "/home/box/.secrets/finance_scan_api_token"
DEFAULT_BASE_URL = "https://finance-scan-proxy.fr-labs.workers.dev"
BATCH_SIZE = 15
BATCH_GAP_SEC = 1.0


def load_token() -> str:
    token = os.environ.get("SCAN_API_TOKEN", "").strip()
    if token:
        return token
    try:
        with open(DEFAULT_TOKEN_PATH, encoding="utf-8") as f:
            return f.read().strip()
    except OSError as exc:
        raise SystemExit("SCAN_API_TOKEN not set and token file unreadable: " + str(exc)) from exc


def auth_headers(token: str) -> Dict[str, str]:
    return {
        "Authorization": "Bearer " + token,
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }


def http_json(
    method: str,
    url: str,
    token: str,
    body: Optional[Dict[str, Any]] = None,
    opener: Optional[Any] = None,
) -> Tuple[int, Any]:
    data = None
    headers = auth_headers(token)
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    open_fn = opener.open if opener is not None else urllib.request.urlopen
    try:
        with open_fn(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = {"error": raw or exc.reason}
        return exc.code, payload


def fetch_universe(base_url: str, token: str, opener: Optional[Any] = None) -> List[str]:
    status, payload = http_json("GET", base_url.rstrip("/") + "/api/scan/universe", token, opener=opener)
    if status != 200:
        raise SystemExit("universe request failed: HTTP " + str(status) + " " + json.dumps(payload))
    tickers = payload.get("tickers") if isinstance(payload, dict) else None
    if not isinstance(tickers, list):
        raise SystemExit("unexpected universe response")
    return [str(t).upper() for t in tickers]


def post_scan_batch(
    base_url: str,
    token: str,
    tickers: List[str],
    opener: Optional[Any] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    url = base_url.rstrip("/") + "/api/scan"
    last_err: Optional[str] = None
    for attempt in range(2):
        status, payload = http_json("POST", url, token, {"tickers": tickers}, opener=opener)
        if status == 200 and isinstance(payload, dict):
            return payload, None
        last_err = "HTTP " + str(status) + " " + json.dumps(payload)
        if attempt == 0:
            time.sleep(BATCH_GAP_SEC)
    return None, last_err


def merge_scan(
    base_url: str,
    token: str,
    tickers: List[str],
    opener: Optional[Any] = None,
) -> Dict[str, Any]:
    results: List[Dict[str, Any]] = []
    skipped: List[Dict[str, str]] = []
    errors: List[Dict[str, Any]] = []
    scan_time: Optional[str] = None

    batches = [tickers[i : i + BATCH_SIZE] for i in range(0, len(tickers), BATCH_SIZE)]
    for i, batch in enumerate(batches):
        if i > 0:
            time.sleep(BATCH_GAP_SEC)
        payload, err = post_scan_batch(base_url, token, batch, opener=opener)
        if err:
            errors.append({"batch": batch, "error": err})
            for t in batch:
                skipped.append({"ticker": t, "reason": "batch_failed"})
            continue
        if payload.get("scan_time"):
            scan_time = payload["scan_time"]
        for row in payload.get("results") or []:
            if isinstance(row, dict):
                results.append(row)
        for row in payload.get("skipped") or []:
            if isinstance(row, dict) and row.get("ticker"):
                skipped.append({"ticker": str(row["ticker"]), "reason": str(row.get("reason") or "skipped")})

    results.sort(key=lambda r: float(r.get("confidence") or 0), reverse=True)
    return {
        "scan_time": scan_time or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "results": results,
        "skipped": skipped,
        "errors": errors,
    }


def main(argv: Optional[List[str]] = None) -> int:
    base_url = os.environ.get("SCAN_API_BASE_URL", DEFAULT_BASE_URL).strip()
    token = load_token()
    universe = fetch_universe(base_url, token)
    out = merge_scan(base_url, token, universe)
    json.dump(out, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if not out["errors"] else 1


if __name__ == "__main__":
    raise SystemExit(main())