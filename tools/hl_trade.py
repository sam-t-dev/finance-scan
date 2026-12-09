#!/usr/bin/env python3
"""Hyperliquid MAINNET trade helper (main-dex crypto + HIP-3 xyz stocks)."""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

SCAN_DEFAULT_BASE_URL = "https://scan.frlabs.app"
SCAN_USER_AGENT = "finance-scan-runner/1.0 (+sam-t-dev)"
DEFAULT_ACTION_LOG = os.path.expanduser("~/.hl_actions.log")

RISK_PCT = 0.05
RISK_OVERSHOOT_MULT = 1.25
MAX_LEVERAGE = 5
MAX_OPEN_POSITIONS = 10
MAX_SPREAD_PCT = 0.005
MIN_VOLUME_USD = 100_000
MIN_NOTIONAL_USD = 10
ENTRY_SLIP_PCT = 0.01
HIP3_PREFIX = "xyz:"
HIP3_DEX = "xyz"
MAIN_DEX = ""
PERP_DEXS = [MAIN_DEX, HIP3_DEX]
CRYPTO_ALLOWLIST = ("BTC", "ETH", "SOL")


def hip3_coin(ticker: str) -> str:
    sym = ticker.strip().upper()
    if not sym or not sym.replace("-", "").isalnum():
        raise ValueError("invalid ticker")
    return f"{HIP3_PREFIX}{sym}"


def resolve_coin(market: str, ticker: str) -> Tuple[Optional[str], Optional[str]]:
    m = (market or "stock").strip().lower()
    sym = (ticker or "").strip().upper()
    if m == "stock":
        if not sym:
            return None, "invalid_ticker"
        return hip3_coin(sym), None
    if m == "crypto":
        if sym not in CRYPTO_ALLOWLIST:
            return None, "crypto_not_allowed"
        return sym, None
    return None, "invalid_market"


def dex_for_coin(coin: str) -> str:
    return HIP3_DEX if str(coin).startswith(HIP3_PREFIX) else MAIN_DEX


def spread_pct(bid: float, ask: float) -> Optional[float]:
    if bid <= 0 or ask <= 0 or ask < bid:
        return None
    mid = (bid + ask) / 2.0
    if mid <= 0:
        return None
    return (ask - bid) / mid


def round_perp_price(px: float, sz_decimals: int) -> float:
    decimals = max(0, 6 - int(sz_decimals))
    return round(float(f"{px:.5g}"), decimals)


def round_size(sz: float, sz_decimals: int) -> float:
    return round(float(sz), int(sz_decimals))


def position_size_usd(account_value: float, entry: float, stop: float) -> float:
    risk_usd = account_value * RISK_PCT
    per_unit = abs(entry - stop)
    if per_unit <= 0:
        return 0.0
    return risk_usd / per_unit


def cap_size_by_leverage(notional: float, account_value: float) -> float:
    cap = account_value * MAX_LEVERAGE
    return min(notional, cap)


def risk_usd_at_fill(account_value: float, entry: float, stop: float, size: float) -> float:
    return abs(entry - stop) * size


def spot_usdc_total(spot_state: Dict[str, Any]) -> float:
    for bal in spot_state.get("balances") or []:
        if bal and str(bal.get("coin") or "").upper() == "USDC":
            return float(bal.get("total") or 0)
    return 0.0


def sum_perp_unrealized(*states: Dict[str, Any]) -> float:
    total = 0.0
    for st in states:
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            total += float(pos.get("unrealizedPnl") or 0)
    return total


def parse_unified_account(abstraction_resp: Any) -> Optional[bool]:
    if abstraction_resp is None:
        return None
    if isinstance(abstraction_resp, str):
        if abstraction_resp in ("unifiedAccount", "u"):
            return True
        if abstraction_resp in ("disabled", "i"):
            return False
        return None
    if isinstance(abstraction_resp, dict):
        for key in ("abstraction", "userAbstraction", "mode", "value"):
            if key not in abstraction_resp:
                continue
            v = abstraction_resp.get(key)
            if v in ("unifiedAccount", "u"):
                return True
            if v in ("disabled", "i"):
                return False
    return None


def is_unified_account(info: Any, address: str) -> Optional[bool]:
    if not hasattr(info, "query_user_abstraction_state"):
        return None
    try:
        return parse_unified_account(info.query_user_abstraction_state(address))
    except Exception:
        return None


def compute_account_value(info: Any, address: str) -> Dict[str, Any]:
    main_st = info.user_state(address, MAIN_DEX)
    xyz_st = info.user_state(address, HIP3_DEX)
    spot_st = info.spot_user_state(address)

    perp_main = float((main_st.get("marginSummary") or {}).get("accountValue") or 0)
    perp_xyz = float((xyz_st.get("marginSummary") or {}).get("accountValue") or 0)
    perp_total = perp_main + perp_xyz
    spot_usdc = spot_usdc_total(spot_st)
    perp_upnl = sum_perp_unrealized(main_st, xyz_st)
    unified = is_unified_account(info, address)

    if unified is True:
        # Unified: collateral lives in spot USDC total; perp marginSummary already mirrors reserved equity.
        account_value = spot_usdc
        method = "unified_spot"
    elif unified is False and perp_total > 0:
        account_value = perp_total
        method = "perp_only"
    else:
        account_value = max(perp_total, spot_usdc + perp_upnl)
        method = "max_fallback"

    return {
        "accountValue": account_value,
        "breakdown": {
            "perpMainAccountValue": perp_main,
            "perpXyzAccountValue": perp_xyz,
            "perpTotal": perp_total,
            "spotUsdcTotal": spot_usdc,
            "perpUnrealizedPnl": perp_upnl,
            "unified": unified,
            "method": method,
        },
    }


def collect_open_positions(info: Any, address: str) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for dex in PERP_DEXS:
        st = info.user_state(address, dex)
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            szi = float(pos.get("szi") or 0)
            if abs(szi) <= 0:
                continue
            out.append({**pos, "dex": dex})
    return out


def count_open_positions(positions: List[Dict[str, Any]], coin: str) -> Tuple[int, bool]:
    open_in_market = False
    count = 0
    for pos in positions:
        count += 1
        if pos.get("coin") == coin:
            open_in_market = True
    return count, open_in_market


def evaluate_trade(
    *,
    coin: str,
    side: str,
    stop: float,
    target: float,
    account_value: float,
    bid: float,
    ask: float,
    volume_24h_usd: Optional[float],
    positions: List[Dict[str, Any]],
    market_exists: bool,
    sz_decimals: int,
    max_leverage_asset: int,
) -> Dict[str, Any]:
    if not market_exists:
        return refuse("market_not_found", coin=coin)

    if side not in ("long", "short"):
        return refuse("invalid_side")

    if volume_24h_usd is None:
        return refuse("volume_unavailable", coin=coin)

    sp = spread_pct(bid, ask)
    if sp is None:
        return refuse("invalid_book")
    if sp > MAX_SPREAD_PCT:
        return refuse("spread_too_wide", spread_pct=sp, limit=MAX_SPREAD_PCT)

    if volume_24h_usd < MIN_VOLUME_USD:
        return refuse("volume_too_low", volume_24h_usd=volume_24h_usd, min=MIN_VOLUME_USD)

    open_count, open_here = count_open_positions(positions, coin)
    if open_here:
        return refuse("position_already_open", coin=coin)
    if open_count >= MAX_OPEN_POSITIONS:
        return refuse("max_open_positions", open=open_count, limit=MAX_OPEN_POSITIONS)

    mid = (bid + ask) / 2.0
    is_long = side == "long"
    raw_entry = mid * (1 + ENTRY_SLIP_PCT) if is_long else mid * (1 - ENTRY_SLIP_PCT)
    entry_limit = round_perp_price(raw_entry, sz_decimals)
    stop_px = round_perp_price(stop, sz_decimals)
    target_px = round_perp_price(target, sz_decimals)

    if is_long and not (stop_px < entry_limit < target_px):
        return refuse("invalid_stops_long", entry=entry_limit, stop=stop_px, target=target_px)
    if not is_long and not (target_px < entry_limit < stop_px):
        return refuse("invalid_stops_short", entry=entry_limit, stop=stop_px, target=target_px)

    units = position_size_usd(account_value, entry_limit, stop_px)
    notional = units * entry_limit
    notional = cap_size_by_leverage(notional, account_value)
    units = notional / entry_limit if entry_limit else 0.0
    size = round_size(units, sz_decimals)
    notional = size * entry_limit

    if size <= 0 or not math.isfinite(size):
        return refuse("size_zero")
    if notional < MIN_NOTIONAL_USD:
        return refuse("notional_below_min", notional_usd=notional, min=MIN_NOTIONAL_USD)

    leverage = min(MAX_LEVERAGE, int(max_leverage_asset or MAX_LEVERAGE))

    return {
        "ok": True,
        "coin": coin,
        "side": side,
        "mid": mid,
        "spread_pct": sp,
        "entry_limit": entry_limit,
        "stop": stop_px,
        "target": target_px,
        "size": size,
        "notional_usd": notional,
        "risk_pct": RISK_PCT,
        "max_leverage": leverage,
        "sz_decimals": sz_decimals,
        "account_value": account_value,
    }


def refuse(reason: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ok": False, "reason": reason}
    out.update(extra)
    return out


def _load_sdk():
    try:
        from hyperliquid.exchange import Exchange
        from hyperliquid.info import Info
        from hyperliquid.utils import constants
    except ImportError as e:
        raise SystemExit("hyperliquid-python-sdk not installed") from e
    return Exchange, Info, constants


def make_info(Info: Any, base_url: str) -> Any:
    return Info(base_url, skip_ws=True, perp_dexs=PERP_DEXS)


def account_address_or_refuse() -> Optional[str]:
    acct = (os.environ.get("HL_ACCOUNT_ADDRESS") or "").strip()
    if not acct:
        return None
    return acct


def meta_and_asset_ctxs_for_dex(info: Any, dex: str) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    raw = info.post("/info", {"type": "metaAndAssetCtxs", "dex": dex})
    if not isinstance(raw, list) or len(raw) < 2:
        raise ValueError("unexpected metaAndAssetCtxs response")
    return raw[0], raw[1]


def fetch_market_context(info: Any, coin: str) -> Tuple[bool, float, float, Optional[float], Optional[Dict[str, Any]]]:
    dex = dex_for_coin(coin)
    meta, ctxs = meta_and_asset_ctxs_for_dex(info, dex)
    universe = meta.get("universe") or []
    idx = next((i for i, u in enumerate(universe) if u.get("name") == coin), None)
    if idx is None:
        return False, 0.0, 0.0, None, None

    asset_info = universe[idx]
    ctx = ctxs[idx] if idx < len(ctxs) else {}
    day_vol_raw = ctx.get("dayNtlVlm")
    volume: Optional[float]
    if day_vol_raw is None or day_vol_raw == "":
        volume = None
    else:
        volume = float(day_vol_raw)

    book = info.l2_snapshot(coin)
    levels = book.get("levels") or [[], []]
    bids, asks = levels[0], levels[1]
    if not bids or not asks:
        return True, 0.0, 0.0, volume, asset_info
    bid = float(bids[0]["px"])
    ask = float(asks[0]["px"])
    return True, bid, ask, volume, asset_info


def parse_ioc_fill(resp: Dict[str, Any]) -> Tuple[float, float, Optional[str]]:
    if resp.get("status") != "ok":
        return 0.0, 0.0, "entry_rejected"
    statuses = (resp.get("response") or {}).get("data", {}).get("statuses") or []
    total_sz = 0.0
    weighted = 0.0
    err: Optional[str] = None
    for st in statuses:
        if not isinstance(st, dict):
            continue
        if "error" in st:
            err = str(st["error"])
            continue
        filled = st.get("filled")
        if not filled:
            continue
        sz = float(filled.get("totalSz") or 0)
        px = float(filled.get("avgPx") or 0)
        if sz <= 0:
            continue
        total_sz += sz
        weighted += sz * px
    if total_sz <= 0:
        return 0.0, 0.0, err or "no_fill"
    return total_sz, weighted / total_sz, None


def action_failed(resp: Dict[str, Any]) -> bool:
    if resp.get("status") != "ok":
        return True
    statuses = (resp.get("response") or {}).get("data", {}).get("statuses") or []
    return any(isinstance(st, dict) and "error" in st for st in statuses)


def action_log_path() -> str:
    return (os.environ.get("HL_ACTION_LOG") or DEFAULT_ACTION_LOG).strip() or DEFAULT_ACTION_LOG


def order_oid_from_response(resp: Dict[str, Any]) -> Optional[Any]:
    if resp.get("status") != "ok":
        return None
    statuses = (resp.get("response") or {}).get("data", {}).get("statuses") or []
    for st in statuses:
        if not isinstance(st, dict):
            continue
        resting = st.get("resting")
        if isinstance(resting, dict) and resting.get("oid") is not None:
            return resting.get("oid")
    return None


def append_action_log(
    *,
    mode: str,
    action: str,
    coin: str,
    side: Optional[str],
    size: Optional[float],
    px: Optional[float],
    trigger: Optional[Any],
    response: Dict[str, Any],
    oid: Optional[Any] = None,
    log_path: Optional[str] = None,
) -> None:
    path = log_path or action_log_path()
    if oid is None:
        oid = order_oid_from_response(response)
    line = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "caller": "hl_trade.py",
        "mode": mode,
        "action": action,
        "coin": coin,
        "side": side,
        "size": size,
        "px": px,
        "trigger": trigger,
        "response_status": response.get("status"),
        "oid": oid,
    }
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(line, default=str) + "\n")


def position_side_from_szi(szi: float) -> str:
    return "long" if szi > 0 else "short"


def closing_order_side(szi: float) -> str:
    return "A" if szi > 0 else "B"


def journal_coin_for_row(row: Dict[str, Any]) -> str:
    market = str(row.get("market") or "").lower()
    ticker = str(row.get("ticker") or "").strip().upper()
    if market == "stock":
        return hip3_coin(ticker)
    return ticker


def load_scan_token() -> Optional[str]:
    token = (os.environ.get("SCAN_API_TOKEN") or "").strip()
    return token or None


def scan_api_request(method: str, url: str, token: str, body: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/json",
        "User-Agent": SCAN_USER_AGENT,
    }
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


def fetch_journal_trades(token: str, base_url: str) -> List[Dict[str, Any]]:
    status, payload = scan_api_request("GET", base_url.rstrip("/") + "/api/journal", token)
    if status != 200 or not isinstance(payload, dict):
        return []
    trades = payload.get("trades")
    return trades if isinstance(trades, list) else []


def patch_journal_trade(
    token: str, base_url: str, trade_id: int, body: Dict[str, Any]
) -> Tuple[int, Any]:
    url = base_url.rstrip("/") + f"/api/journal/{trade_id}"
    return scan_api_request("PATCH", url, token, body)


def find_open_journal_row(trades: List[Dict[str, Any]], coin: str, side: str) -> Optional[Dict[str, Any]]:
    for row in trades:
        if str(row.get("status") or "").lower() != "open":
            continue
        if journal_coin_for_row(row) != coin:
            continue
        if str(row.get("side") or "").lower() != side:
            continue
        return row
    return None


def mark_px_for_coin(info: Any, coin: str) -> Tuple[Optional[float], int]:
    dex = dex_for_coin(coin)
    meta, ctxs = meta_and_asset_ctxs_for_dex(info, dex)
    universe = meta.get("universe") or []
    idx = next((i for i, u in enumerate(universe) if u.get("name") == coin), None)
    if idx is None:
        return None, 0
    asset_info = universe[idx]
    ctx = ctxs[idx] if idx < len(ctxs) else {}
    mark_raw = ctx.get("markPx")
    if mark_raw is None or mark_raw == "":
        return None, int(asset_info.get("szDecimals") or 0)
    return float(mark_raw), int(asset_info.get("szDecimals") or 0)


def stop_valid_for_mark(side: str, stop: float, mark: float) -> bool:
    if not math.isfinite(stop) or not math.isfinite(mark):
        return False
    if side == "short":
        return stop > mark
    return stop < mark


def is_take_profit_market_order(order: Dict[str, Any]) -> bool:
    if str(order.get("orderType") or "") == "Take Profit Market":
        return True
    return str(order.get("tpsl") or "").lower() == "tp"


def is_stop_market_order(order: Dict[str, Any]) -> bool:
    if is_take_profit_market_order(order):
        return False
    order_type = str(order.get("orderType") or "")
    tpsl = str(order.get("tpsl") or "").lower()
    if order_type == "Stop Market":
        return not tpsl or tpsl == "sl"
    return tpsl == "sl"


def is_resting_sl_order(order: Dict[str, Any], coin: str, close_side: str) -> bool:
    if order.get("coin") != coin:
        return False
    if not order.get("reduceOnly"):
        return False
    if not is_stop_market_order(order):
        return False
    if not (order.get("isTrigger") or order.get("isPositionTpsl")):
        return False
    if order.get("side") != close_side:
        return False
    return True


def has_resting_sl(info: Any, address: str, coin: str, dex: str, szi: float) -> bool:
    close_side = closing_order_side(szi)
    orders = info.frontend_open_orders(address, dex) or []
    return any(is_resting_sl_order(o, coin, close_side) for o in orders)


def restore_stops(
    info: Any,
    address: str,
    *,
    dry_run: bool = False,
    exchange: Any = None,
    journal_trades: Optional[List[Dict[str, Any]]] = None,
    journal_fetcher: Optional[Callable[[], List[Dict[str, Any]]]] = None,
    journal_patcher: Optional[Callable[[int, Dict[str, Any]], Tuple[int, Any]]] = None,
    log_path: Optional[str] = None,
    mode: str = "restore-stops",
) -> Dict[str, Any]:
    checked: List[str] = []
    restored: List[Dict[str, Any]] = []
    refused: List[Dict[str, Any]] = []

    trades: List[Dict[str, Any]]
    if journal_trades is not None:
        trades = journal_trades
    elif journal_fetcher is not None:
        trades = journal_fetcher()
    else:
        token = load_scan_token()
        base = os.environ.get("SCAN_API_BASE_URL", SCAN_DEFAULT_BASE_URL).strip()
        if not token:
            return {"checked": checked, "restored": restored, "refused": [{"coin": "*", "reason": "missing_scan_token"}]}
        trades = fetch_journal_trades(token, base)

    ex_holder: List[Any] = [exchange]
    positions = collect_open_positions(info, address)
    for pos in positions:
        coin = str(pos.get("coin") or "")
        szi = float(pos.get("szi") or 0)
        dex = str(pos.get("dex", dex_for_coin(coin)))
        if not coin or abs(szi) <= 0:
            continue
        checked.append(coin)
        if has_resting_sl(info, address, coin, dex, szi):
            continue

        side = position_side_from_szi(szi)
        row = find_open_journal_row(trades, coin, side)
        stop_raw = row.get("stop") if row else None
        if stop_raw is None:
            refused.append({"coin": coin, "reason": "no_valid_journal_stop"})
            continue

        mark, sz_decimals = mark_px_for_coin(info, coin)
        if mark is None:
            refused.append({"coin": coin, "reason": "no_valid_journal_stop"})
            continue

        stop_px = round_perp_price(float(stop_raw), sz_decimals)
        if not stop_valid_for_mark(side, stop_px, mark):
            refused.append({"coin": coin, "reason": "no_valid_journal_stop"})
            continue

        size = round_size(abs(szi), sz_decimals)
        if dry_run:
            continue

        if ex_holder[0] is None:
            wallet_key = os.environ.get("HL_MAINNET_API_WALLET_KEY")
            if not wallet_key:
                refused.append({"coin": coin, "reason": "missing_credentials"})
                continue
            Exchange, _, constants = _load_sdk()
            import eth_account

            wallet = eth_account.Account.from_key(wallet_key)
            ex_holder[0] = Exchange(
                wallet,
                constants.MAINNET_API_URL,
                account_address=address,
                perp_dexs=PERP_DEXS,
            )

        is_buy = szi < 0
        trigger = {"isMarket": True, "triggerPx": stop_px, "tpsl": "sl"}
        stop_resp = ex_holder[0].order(
            coin,
            is_buy,
            size,
            stop_px,
            {"trigger": trigger},
            reduce_only=True,
        )
        append_action_log(
            mode=mode,
            action="order",
            coin=coin,
            side="buy" if is_buy else "sell",
            size=size,
            px=stop_px,
            trigger=trigger,
            response=stop_resp,
            log_path=log_path,
        )
        if action_failed(stop_resp):
            refused.append({"coin": coin, "reason": "order_failed", "response": stop_resp})
            continue

        oid = order_oid_from_response(stop_resp)
        restored.append({"coin": coin, "stop": stop_px, "oid": oid})

        if row and journal_patcher is not None:
            notes = row.get("notes") or ""
            stamp = datetime.now(timezone.utc).isoformat()
            suffix = f"SL restored {stamp}"
            new_notes = (notes + "\n" + suffix).strip() if notes else suffix
            journal_patcher(int(row["id"]), {"sl_oid": str(oid) if oid is not None else None, "notes": new_notes})
        elif row and load_scan_token():
            token = load_scan_token()
            base = os.environ.get("SCAN_API_BASE_URL", SCAN_DEFAULT_BASE_URL).strip()
            if token:
                notes = row.get("notes") or ""
                stamp = datetime.now(timezone.utc).isoformat()
                suffix = f"SL restored {stamp}"
                new_notes = (notes + "\n" + suffix).strip() if notes else suffix
                patch_journal_trade(
                    token,
                    base,
                    int(row["id"]),
                    {"sl_oid": str(oid) if oid is not None else None, "notes": new_notes},
                )

    return {"checked": checked, "restored": restored, "refused": refused}


def execute_trade(plan: Dict[str, Any], *, dry_run: bool, exchange: Any = None, mode: str = "trade", log_path: Optional[str] = None) -> Dict[str, Any]:
    if not plan.get("ok"):
        return plan
    if dry_run:
        return {**plan, "dry_run": True, "placed": False}

    if exchange is None:
        wallet_key = os.environ.get("HL_MAINNET_API_WALLET_KEY")
        account = account_address_or_refuse()
        if not wallet_key or not account:
            return refuse("missing_credentials")

        Exchange, Info, constants = _load_sdk()
        import eth_account

        wallet = eth_account.Account.from_key(wallet_key)
        exchange = Exchange(
            wallet,
            constants.MAINNET_API_URL,
            account_address=account,
            perp_dexs=PERP_DEXS,
        )

    coin = plan["coin"]
    is_buy = plan["side"] == "long"
    sz = plan["size"]
    entry = plan["entry_limit"]
    account_value = float(plan.get("account_value") or 0)

    lev_resp = exchange.update_leverage(int(plan["max_leverage"]), coin, is_cross=False)
    append_action_log(
        mode=mode,
        action="update_leverage",
        coin=coin,
        side=None,
        size=None,
        px=None,
        trigger=None,
        response=lev_resp,
        log_path=log_path,
    )
    if action_failed(lev_resp):
        return refuse("leverage_update_failed", response=lev_resp)

    entry_resp = exchange.order(coin, is_buy, sz, entry, {"limit": {"tif": "Ioc"}})
    append_action_log(
        mode=mode,
        action="order",
        coin=coin,
        side="buy" if is_buy else "sell",
        size=sz,
        px=entry,
        trigger={"limit": {"tif": "Ioc"}},
        response=entry_resp,
        log_path=log_path,
    )
    filled_sz, avg_px, fill_err = parse_ioc_fill(entry_resp)
    if filled_sz <= 0:
        return refuse("no_fill", detail=fill_err, entry_order=entry_resp)

    filled_sz = round_size(filled_sz, int(plan["sz_decimals"]))
    stop_px = plan["stop"]
    risk = risk_usd_at_fill(account_value, avg_px, stop_px, filled_sz)
    risk_cap = account_value * RISK_PCT * RISK_OVERSHOOT_MULT
    if risk > risk_cap:
        close_resp = exchange.market_close(coin, sz=filled_sz)
        append_action_log(
            mode=mode,
            action="market_close",
            coin=coin,
            side="sell" if is_buy else "buy",
            size=filled_sz,
            px=None,
            trigger=None,
            response=close_resp,
            log_path=log_path,
        )
        return refuse(
            "risk_exceeded_closed",
            filled_size=filled_sz,
            avg_price=avg_px,
            risk_usd=risk,
            risk_cap_usd=risk_cap,
            close_order=close_resp,
            entry_order=entry_resp,
        )

    stop_trigger = {"isMarket": True, "triggerPx": stop_px, "tpsl": "sl"}
    stop_resp = exchange.order(
        coin,
        not is_buy,
        filled_sz,
        stop_px,
        {"trigger": stop_trigger},
        reduce_only=True,
    )
    append_action_log(
        mode=mode,
        action="order",
        coin=coin,
        side="sell" if is_buy else "buy",
        size=filled_sz,
        px=stop_px,
        trigger=stop_trigger,
        response=stop_resp,
        log_path=log_path,
    )
    if action_failed(stop_resp):
        close_resp = exchange.market_close(coin, sz=filled_sz)
        append_action_log(
            mode=mode,
            action="market_close",
            coin=coin,
            side="sell" if is_buy else "buy",
            size=filled_sz,
            px=None,
            trigger=None,
            response=close_resp,
            log_path=log_path,
        )
        return refuse(
            "stop_failed",
            filled_size=filled_sz,
            avg_price=avg_px,
            stop_order=stop_resp,
            close_order=close_resp,
            entry_order=entry_resp,
        )

    tp_trigger = {"isMarket": True, "triggerPx": plan["target"], "tpsl": "tp"}
    tp_resp = exchange.order(
        coin,
        not is_buy,
        filled_sz,
        plan["target"],
        {"trigger": tp_trigger},
        reduce_only=True,
    )
    append_action_log(
        mode=mode,
        action="order",
        coin=coin,
        side="sell" if is_buy else "buy",
        size=filled_sz,
        px=plan["target"],
        trigger=tp_trigger,
        response=tp_resp,
        log_path=log_path,
    )

    return {
        **plan,
        "dry_run": False,
        "placed": True,
        "filled_size": filled_sz,
        "avg_price": avg_px,
        "risk_usd": risk,
        "entry_order": entry_resp,
        "stop_order": stop_resp,
        "take_profit_order": tp_resp,
        "leverage_order": lev_resp,
    }


def build_account_summary(info: Any, address: str) -> Dict[str, Any]:
    av_pack = compute_account_value(info, address)
    summary: Dict[str, Any] = {
        "account": address,
        "accountValue": av_pack["accountValue"],
        "accountValueBreakdown": av_pack["breakdown"],
        "dexes": {},
    }
    positions_out: List[Dict[str, Any]] = []
    triggers_out: List[Dict[str, Any]] = []

    spot_st = info.spot_user_state(address)
    summary["spot"] = {"usdcTotal": spot_usdc_total(spot_st)}

    for dex in PERP_DEXS:
        st = info.user_state(address, dex)
        ms = st.get("marginSummary") or {}
        av = float(ms.get("accountValue") or 0)
        label = "main" if dex == MAIN_DEX else dex
        summary["dexes"][label] = {
            "accountValue": av,
            "marginSummary": ms,
        }
        for ap in st.get("assetPositions") or []:
            pos = (ap or {}).get("position") or {}
            szi = float(pos.get("szi") or 0)
            if abs(szi) <= 0:
                continue
            positions_out.append(
                {
                    "dex": label,
                    "coin": pos.get("coin"),
                    "size": szi,
                    "entryPx": pos.get("entryPx"),
                    "unrealizedPnl": pos.get("unrealizedPnl"),
                    "liquidationPx": pos.get("liquidationPx"),
                    "leverage": pos.get("leverage"),
                }
            )
        for o in info.frontend_open_orders(address, dex) or []:
            if not (o.get("isTrigger") or o.get("isPositionTpsl")):
                continue
            role = "tp" if is_take_profit_market_order(o) else ("sl" if is_stop_market_order(o) else None)
            triggers_out.append(
                {
                    "dex": label,
                    "coin": o.get("coin"),
                    "side": o.get("side"),
                    "sz": o.get("sz"),
                    "triggerPx": o.get("triggerPx"),
                    "orderType": o.get("orderType"),
                    "triggerCondition": o.get("triggerCondition"),
                    "reduceOnly": o.get("reduceOnly"),
                    "tpsl": o.get("tpsl"),
                    "role": role,
                    "oid": o.get("oid"),
                }
            )

    summary["openPositions"] = positions_out
    summary["restingTriggerOrders"] = triggers_out
    return summary


def main(argv: Optional[List[str]] = None) -> int:
    p = argparse.ArgumentParser(description="Place Hyperliquid perp trade with guardrails")
    p.add_argument("--account-summary", action="store_true", help="Read-only account JSON")
    p.add_argument("--market", choices=["crypto", "stock"], default="stock")
    p.add_argument("--ticker")
    p.add_argument("--side", choices=["long", "short"])
    p.add_argument("--stop", type=float)
    p.add_argument("--target", type=float)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--restore-stops", action="store_true", help="Restore missing SL stop orders from journal")
    args = p.parse_args(argv)

    account = account_address_or_refuse()
    if not account:
        print(json.dumps(refuse("missing_account_address")))
        return 1

    _, Info, constants = _load_sdk()
    info = make_info(Info, constants.MAINNET_API_URL)

    if args.account_summary:
        print(json.dumps(build_account_summary(info, account), default=str))
        return 0

    if args.restore_stops:
        result = restore_stops(info, account, dry_run=args.dry_run)
        print(json.dumps(result, default=str))
        return 0

    missing = [k for k, v in (("ticker", args.ticker), ("side", args.side), ("stop", args.stop), ("target", args.target)) if v is None]
    if missing:
        print(json.dumps(refuse("missing_trade_args", fields=missing)))
        return 1

    coin, coin_err = resolve_coin(args.market, args.ticker)
    if coin_err:
        print(json.dumps(refuse(coin_err, ticker=args.ticker, market=args.market)))
        return 1

    exists, bid, ask, vol, asset_info = fetch_market_context(info, coin)
    account_value = compute_account_value(info, account)["accountValue"]
    positions = collect_open_positions(info, account)

    sz_decimals = int((asset_info or {}).get("szDecimals") or 0)
    max_lev = int((asset_info or {}).get("maxLeverage") or MAX_LEVERAGE)

    plan = evaluate_trade(
        coin=coin,
        side=args.side,
        stop=args.stop,
        target=args.target,
        account_value=account_value,
        bid=bid,
        ask=ask,
        volume_24h_usd=vol,
        positions=positions,
        market_exists=exists and asset_info is not None,
        sz_decimals=sz_decimals,
        max_leverage_asset=max_lev,
    )

    result = execute_trade(plan, dry_run=args.dry_run)
    print(json.dumps(result, default=str))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())