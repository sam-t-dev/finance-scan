# Finance Bro handoff for Ultra (10 Dec 2026, ~10:20am AEDT)

## Status
- Routine `3-hourly-hyperliquid-scan-and-trade` (2-hourly, fires :16) is PAUSED at Sam's request (usage 98%, weekly reset Tue 15 Dec 15:49 Sydney). Resume it with UpdateRoutine resume once on the new plan.
- Hyperliquid mainnet account 0x8202539f467CecD0b9afC5ae4Bb5eA2B46035Ed1 (unified), ~$249.
- Open: SOL short 1.94 @ 60.489, SL 63.55, TP 54.33 (both resting on exchange, so it is protected while the routine is paused). About -0.45R at 8:24am.
- Recent closes: BTC short 47,469 -> 49,292 (-$11.83, -1.07R, 9 Dec); ETH short 1446.3 -> stop 1531 (-$14.97, -1.02R, 10 Dec); SOL halved pre-FOMC at 62.559. Two losses in a row, one more triggers L7 half-risk.
- FOMC 10 Dec: Fed hike, signalling two more in 2027.

## Mandate (Sam, 9 Dec 2026)
- The bot is the trader on real mainnet, no confirmation. Goal: net profit every month, at least the bot subscription.
- Universe: everything on Hyperliquid's xyz dex (stocks, indexes, commodities, FX, ETFs); crypto only BTC/ETH/SOL, max 3.
- Scan checks are not a hard gate; weigh scan, X sentiment (incl. @Teds_Bill follows list x_trader_follows.json), prediction markets (Polymarket/Kalshi read-only), momentum, setups, seasonality, catalysts.
- Swings: 5% risk, >=2:1 after fees. Scalps: 2% risk, >=1.5:1 after fees. Max 10 positions, max 5x. Stop = 4h swing + 0.3x ATR. Never widen a stop; new SL before cancelling old; never mass-cancel.

## Risk lessons L1-L7 (added 10 Dec after the BTC/ETH losses)
- L1 Correlated groups (same-direction BTC/ETH/SOL; SP500/XYZ100/TQQQ/SMH/MAGS; GOLD/SILVER; CL/BRENT/HO) share one 5% risk cap.
- L2 No new rate-sensitive entries within 12h before FOMC/CPI/NFP; winners to breakeven, losers cut to half before the release.
- L3 Breakeven+fees at +0.75R, 1/3 off at +1R, trail or another 1/3 at +1.5R.
- L4 Before fading, confirm daily structure (lower highs for shorts); higher lows means skip or half size.
- L5 RR measured after fees and slippage (1.95:1 is a pass).
- L6 Scalp target >= 3x round-trip fee; no test round trips on mainnet.
- L7 3 losses in a row or -8% from 7-day high: halve risk until two winners close.

## Tools and paths
- Repo sam-t-dev/finance-scan cloned at /tmp/fs (pull each run). Tools: tools/hl_trade.py, tools/journal.py, tools/levels.py, tools/crypto_scan.py, tools/run_scan.py. Python venv /workspace/hl-venv.
- SCAN_API_BASE_URL=https://finance-scan-proxy.frlabs-ai.workers.dev; token at /home/box/.secrets/finance_scan_api_token; HL key in env HL_MAINNET_API_WALLET_KEY. Never print secrets.
- Catalyst watchlist: /home/box/agent-data/finance/catalyst_watchlist.md (Satoshi reveal claim ~22-23 Dec, low credibility; plan both ways).
- Actions log ~/.hl_actions.log.

## Known gaps
- Recent runs skipped the deep X, prediction-market and macro passes (time-boxed). The prompt now requires the full pass.
- Scan universe is only 64 stocks; macro markets are covered by step 2b candles.
- If a stop vanishes again: create a "finance-bro" API wallet, swap the key, revoke "Grok premium" and "app.hyperliquid.xyz".
- Never write on X from either account. All code changes go through Cursor Cloud.