#!/usr/bin/env python3
"""Trade journal CLI (POST/sync via SCAN API bearer token)."""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Dict, Optional, Tuple

USER_AGENT = "finance-scan-runner/1.0 (+sam-t-dev)"
DEFAULT_TOKEN_PATH = "/home/box/.secrets/finance_scan_api_token"
DEFAULT_BASE_URL = "https://finance-scan-proxy.fr-labs.workers.dev"


def load_token() -> str:
    token = os.environ.get("SCAN_API_TOKEN", "").strip()
    if token:
        return token
    try:
        with open(DEFAULT_TOKEN_PATH, encoding="utf-8") as f:
            return f.read().strip()
    except OSError as exc:
        raise SystemExit("SCAN_API_TOKEN not set and token file unreadable: " + str(exc)) from exc


def request_json(method: str, url: str, token: str, body: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = {"error": raw or exc.reason}
        return exc.code, payload


def cmd_add(args: argparse.Namespace, base: str, token: str) -> int:
    if args.pass_reason:
        body = {"market": args.market, "ticker": args.ticker.upper(), "status": "passed", "thesis": args.pass_reason}
    else:
        if not args.side:
            print(json.dumps({"error": "side required for trade"}))
            return 1
        body = {
            "market": args.market,
            "ticker": args.ticker.upper(),
            "status": "open",
            "side": args.side,
            "entry": args.entry,
            "size": args.size,
            "notional": args.notional,
            "stop": args.stop,
            "target": args.target,
            "risk_usd": args.risk_usd,
            "leverage": args.leverage,
            "thesis": args.thesis,
            "notes": args.notes,
        }
    status, payload = request_json("POST", base.rstrip("/") + "/api/journal", token, body)
    print(json.dumps(payload, indent=2))
    return 0 if status in (200, 201) else 1


def cmd_sync(_args: argparse.Namespace, base: str, token: str) -> int:
    status, payload = request_json("GET", base.rstrip("/") + "/api/journal/sync", token)
    print(json.dumps(payload, indent=2))
    return 0 if status == 200 else 1


def main(argv: Optional[list] = None) -> int:
    base = os.environ.get("SCAN_API_BASE_URL", DEFAULT_BASE_URL).strip()
    token = load_token()
    p = argparse.ArgumentParser(description="Finance scan trade journal")
    sub = p.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("add", help="Log open trade or passed candidate")
    a.add_argument("--market", choices=["crypto", "stock"], default="stock")
    a.add_argument("--ticker", required=True)
    a.add_argument("--pass-reason", dest="pass_reason", help="Log as passed/skipped with this reason")
    a.add_argument("--side", choices=["long", "short"])
    a.add_argument("--entry", type=float)
    a.add_argument("--size", type=float)
    a.add_argument("--notional", type=float)
    a.add_argument("--stop", type=float)
    a.add_argument("--target", type=float)
    a.add_argument("--risk-usd", dest="risk_usd", type=float)
    a.add_argument("--leverage", type=int)
    a.add_argument("--thesis")
    a.add_argument("--notes")
    a.set_defaults(func=cmd_add)

    s = sub.add_parser("sync", help="Sync open rows from Hyperliquid fills")
    s.set_defaults(func=cmd_sync)

    args = p.parse_args(argv)
    return args.func(args, base, token)


if __name__ == "__main__":
    raise SystemExit(main())