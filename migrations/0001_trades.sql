-- D1: trade journal (run: wrangler d1 migrations apply finance-scan-journal)

CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  market TEXT NOT NULL CHECK (market IN ('crypto', 'stock')),
  ticker TEXT NOT NULL,
  side TEXT,
  entry REAL,
  size REAL,
  notional REAL,
  stop REAL,
  target REAL,
  risk_usd REAL,
  leverage INTEGER,
  thesis TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'passed')),
  sl_oid TEXT,
  tp_oid TEXT,
  exit_px REAL,
  exit_at TEXT,
  pnl_usd REAL,
  r_multiple REAL,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);
CREATE INDEX IF NOT EXISTS idx_trades_ticker ON trades(ticker);
CREATE INDEX IF NOT EXISTS idx_trades_created ON trades(created_at);