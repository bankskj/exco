-- Overhead charge-backs: a fixed rand amount per month, per supplier, moved out
-- of the Shared Overhead pool into one client/project's direct cost. Unlike a
-- fixed cost rule (which applies per bill line), this is once per month.
CREATE TABLE IF NOT EXISTS overhead_chargebacks (
  id TEXT PRIMARY KEY,
  supplier TEXT NOT NULL,            -- label / traceability (Xero contact)
  project_id TEXT NOT NULL REFERENCES projects(id),
  default_c INTEGER NOT NULL DEFAULT 0, -- monthly amount, cents
  start_period TEXT NOT NULL,        -- YYYY-MM
  end_period TEXT,                   -- YYYY-MM, inclusive; NULL = open-ended
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A month's amount when it differs from the default (0 = nothing that month).
CREATE TABLE IF NOT EXISTS overhead_chargeback_months (
  chargeback_id TEXT NOT NULL REFERENCES overhead_chargebacks(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  amount_c INTEGER NOT NULL,
  PRIMARY KEY (chargeback_id, period)
);
