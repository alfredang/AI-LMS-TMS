-- Non-direct invoice jobs: whether the main invoice carries a SkillsFuture Credit line (user request, 2026-12-24).
-- sfc_line_kind: 'line' (a negative SFC line with an amount), 'text_only' (SFC wording with no amount line), 'none'.
-- Applied by the app on first use (ensureInvoiceJobSfcColumns in lib/services/invoiceJobs.ts); safe to re-run.
ALTER TABLE public.invoice_jobs
  ADD COLUMN IF NOT EXISTS sfc_line_kind text,
  ADD COLUMN IF NOT EXISTS sfc_line_amount numeric,
  ADD COLUMN IF NOT EXISTS sfc_line_checked_at timestamptz;
