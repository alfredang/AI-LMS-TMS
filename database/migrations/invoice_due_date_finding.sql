-- Daily invoice due date check (user request, 2027-01-02): what the Finance team was already told about, so the same
-- invoice is not emailed every day. One row per open QuickBooks invoice whose due date does not follow the rule;
-- removed once it is corrected, paid or voided. No names and no amounts.
-- Created by the app on first use (lib/quickbooks/invoiceDueDateCheck.ts); this is its twin.
CREATE TABLE IF NOT EXISTS invoice_due_date_finding (
  qbo_invoice_id TEXT PRIMARY KEY,
  doc_number     TEXT,
  fingerprint    TEXT NOT NULL,
  first_found_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_found_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  emailed_at     TIMESTAMPTZ
);
