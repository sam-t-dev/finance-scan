# Hyperliquid 2-hourly trading routine — rules reference

Rules dated 9–10 Dec 2026. Routine: `3-hourly-hyperliquid-scan-and-trade` (runs 2-hourly, fires :16).

## Mandate (Sam, 9 Dec 2026)

- The bot is the trader on real mainnet, no confirmation. Goal: net profit every month, at least the bot subscription.
- Universe: everything on Hyperliquid's xyz dex (stocks, indexes, commodities, FX, ETFs); crypto only BTC/ETH/SOL, max 3.
- Scan checks are not a hard gate; weigh scan, X sentiment (incl. @Teds_Bill follows list x_trader_follows.json), prediction markets (Polymarket/Kalshi read-only), momentum, setups, seasonality, catalysts.
- Swings: 5% risk, >=2:1 after fees. Scalps: 2% risk, >=1.5:1 after fees. Max 10 positions, max 5x. Stop = 4h swing + 0.3x ATR. Never widen a stop; new SL before cancelling old; never mass-cancel.

## Risk lessons L1–L7 (added 10 Dec after the BTC/ETH losses)

- L1 Correlated groups (same-direction BTC/ETH/SOL; SP500/XYZ100/TQQQ/SMH/MAGS; GOLD/SILVER; CL/BRENT/HO) share one 5% risk cap.
- L2 No new rate-sensitive entries within 12h before FOMC/CPI/NFP; winners to breakeven, losers cut to half before the release.
- L3 Breakeven+fees at +0.75R, 1/3 off at +1R, trail or another 1/3 at +1.5R.
- L4 Before fading, confirm daily structure (lower highs for shorts); higher lows means skip or half size.
- L5 RR measured after fees and slippage (1.95:1 is a pass).
- L6 Scalp target >= 3x round-trip fee; no test round trips on mainnet.
- L7 3 losses in a row or -8% from 7-day high: halve risk until two winners close.