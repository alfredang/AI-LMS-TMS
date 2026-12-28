-- Receipt Agentic Flow (user request, 2026-12-29; rule lib/finance/paymentReceiptRule.ts).
-- One row per QuickBooks Payment applied to a learner's invoice: QuickBooks' receipt PDF, who it was emailed
-- to, and the row the learner's Billing History lists. Twin of RECEIPT_TABLE_SQL in lib/finance/paymentReceipts.ts
-- (the app creates the table on first use): change both together. Holds no NRIC and no phone number.
CREATE TABLE IF NOT EXISTS payment_receipt (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  qbo_payment_id   TEXT NOT NULL,
  qbo_invoice_id   TEXT NOT NULL,
  invoice_job_id   UUID,
  user_id          UUID,
  learner_name     TEXT,
  learner_email    TEXT,
  enrolment_id     TEXT,
  course_code      TEXT,
  course_title     TEXT,
  course_run_id    TEXT,
  invoice_no       TEXT,
  amount           NUMERIC(12,2),
  payment_date     DATE,
  payment_ref      TEXT,
  payment_method   TEXT,
  source           TEXT NOT NULL,              -- quickbooks (the scheduled check) | staff (Paid on the invoice)
  recorded_payment BOOLEAN NOT NULL DEFAULT FALSE,   -- the TMS recorded the Payment in QuickBooks
  marked_by        TEXT,
  pdf              BYTEA,
  email_claimed_at TIMESTAMPTZ,
  emailed_at       TIMESTAMPTZ,
  emailed_to       TEXT,
  email_cc         TEXT,
  email_error      TEXT,
  voided_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (qbo_payment_id, qbo_invoice_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_user ON payment_receipt (user_id);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_job ON payment_receipt (invoice_job_id);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_email ON payment_receipt (lower(learner_email));
