-- Direct Application payment status from TPGateway (paymentDetail.status: Paid / Pending).
-- User rule 2026-12-16: the TMS records whether the learner has paid the Direct Application.
-- Twin: ensureDaPaymentColumns() in lib/directApplicationPayment.ts. Idempotent.
ALTER TABLE public.da_application
  ADD COLUMN IF NOT EXISTS tpg_payment_status TEXT,
  ADD COLUMN IF NOT EXISTS tpg_payment_checked_at TIMESTAMPTZ;
