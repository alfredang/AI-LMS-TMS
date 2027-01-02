import pool from '../db';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { ensureCompanyApplicationsTable } from '../companyApplicationsTable';

/**
 * Tables of the storefront order → enrolment flow (lib/orderIntake/orderIntakeRule.ts).
 * Twin of database/migrations/order_intake.sql: tests/order-intake-rule.test.ts fails when the
 * two differ. Created on first use, so a tenant that never turns the flow on is not touched.
 */
export const ORDER_INTAKE_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS order_intake (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'ai-mms',
  order_item_id BIGINT NOT NULL,
  order_number TEXT,
  course_code TEXT NOT NULL,
  course_title TEXT,
  start_date DATE,
  end_date DATE,
  date_label TEXT,
  external_run_id TEXT,
  sponsorship TEXT NOT NULL DEFAULT 'unknown' CHECK (sponsorship IN ('self', 'company', 'unknown')),
  buyer_name TEXT,
  buyer_email TEXT,
  buyer_phone TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  company JSONB,
  course_run_uuid UUID,
  token TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'received'
    CHECK (state IN ('received', 'class_pending', 'form_sent', 'form_submitted', 'enrolled', 'review', 'cancelled', 'skipped')),
  last_error TEXT,
  run_request JSONB,
  form_kind TEXT,
  form_email_to TEXT,
  form_email_sent_at TIMESTAMPTZ,
  form_submitted_at TIMESTAMPTZ,
  enrolled_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  source_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, order_item_id)
);
CREATE INDEX IF NOT EXISTS order_intake_state_idx ON order_intake (state, updated_at);
CREATE INDEX IF NOT EXISTS order_intake_run_idx ON order_intake (course_run_uuid);
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS calendar_result JSONB;
-- The last enrolment result emailed to Finance (lib/orderIntake/orderEnrolmentResultRule.ts, user rule 2026-12-17).
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS enrolment_result_key TEXT;
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS historical_calendar_only BOOLEAN NOT NULL DEFAULT FALSE;
-- When the storefront was told the order is enrolled, and what it answered (storefrontEnrolled.ts, user rule 2026-12-17).
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS storefront_enrolled_at TIMESTAMPTZ;
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS storefront_enrolled_result TEXT;

CREATE TABLE IF NOT EXISTS order_intake_company_submission (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_intake_id UUID NOT NULL REFERENCES order_intake(id),
  company_name TEXT NOT NULL,
  uen TEXT NOT NULL,
  contact_name TEXT,
  contact_designation TEXT,
  contact_phone TEXT,
  contact_email TEXT,
  consent_marketing BOOLEAN NOT NULL DEFAULT FALSE,
  learner_count INTEGER NOT NULL DEFAULT 0,
  application_ids UUID[] NOT NULL DEFAULT '{}',
  drive_folder_id TEXT,
  drive_folder_link TEXT,
  staff_email_sent_at TIMESTAMPTZ,
  staff_email_status TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS order_intake_company_submission_intake_idx ON order_intake_company_submission (order_intake_id);
-- The automatic supporting-document check (lib/orderIntake/supportingDocCheckRule.ts, user rule 2026-12-17).
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS document_check JSONB;
-- The IBF Company Form's IBF-STS answers (lib/forms/ibfFormRule.ts); NULL for a WSQ class.
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS ibf_info JSONB;
-- "Will the company use the Enhanced SFEC?" and when its how-to-claim email went (lib/finance/sfecApplyGuideRule.ts).
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS plans_sfec BOOLEAN;
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS sfec_guide_sent_at TIMESTAMPTZ;
-- Which supporting documents the company ticked (SUPPORTING_DOC_TYPES) and its "clearly visible" tick (user rule, 2026-12-21).
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS document_types JSONB;
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS declaration_visible BOOLEAN;
-- A company form sent before the class is in the TMS (lib/orderIntake/heldCompanyForm.ts, user request 2027-01-02):
-- the form as typed, kept until the class is there; NULL once its learners are saved.
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS held_form JSONB;
-- Will the company use the Enhanced SFEC: the Enhanced SFEC payment option at checkout (ai-mms facts.paymentMethod 'sfec',
-- or a mixed cart's facts.enhancedSfec tick; user rules 2026-12-19 and 2026-12-20); NULL when not given.
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS enhanced_sfec BOOLEAN;
-- The checkout's Funding Options choice ('wsq' WSQ/CASL, 'ibf' IBF-STS) and payment option for the nett fee
-- (storefront payment code: sfec, purchaseorder, invoicing, bankpayment, cash, hitpay …), user request 2026-12-20.
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS funding_option TEXT;
ALTER TABLE order_intake ADD COLUMN IF NOT EXISTS payment_method TEXT;
-- The company's Enhanced SFEC claim from the Enhanced SFEC Claim form (lib/orderIntake/sfecClaimSubmission.ts).
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS sfec_claim_id TEXT;
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS sfec_claim_at TIMESTAMPTZ;
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS sfec_screenshot_link TEXT;
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS sfec_claim_email_status TEXT;

CREATE TABLE IF NOT EXISTS order_intake_document (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES order_intake_company_submission(id),
  drive_file_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT,
  bytes BIGINT,
  web_view_link TEXT,
  learner_nric TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS order_intake_document_submission_idx ON order_intake_document (submission_id);
-- When the file went to the Finance team as an attachment, and which content (lib/orderIntake/companyFolderDocuments.ts,
-- user rule 2027-01-02). Files on record before the column existed went with their form's own email.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'order_intake_document'::regclass AND attname = 'emailed_at' AND NOT attisdropped) THEN
    ALTER TABLE order_intake_document ADD COLUMN emailed_at TIMESTAMPTZ;
    UPDATE order_intake_document SET emailed_at = created_at;
  END IF;
END $$;
ALTER TABLE order_intake_document ADD COLUMN IF NOT EXISTS emailed_md5 TEXT;
-- The company added the file to its Drive folder itself, after the form.
ALTER TABLE order_intake_document ADD COLUMN IF NOT EXISTS from_folder BOOLEAN NOT NULL DEFAULT FALSE;
-- Files of a type that is not accepted, already named to staff.
ALTER TABLE order_intake_company_submission ADD COLUMN IF NOT EXISTS folder_others_told TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS order_intake_email_template (
  key TEXT PRIMARY KEY CHECK (key IN ('swda_form_request', 'company_form_request', 'staff_form_data')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  to_list TEXT NOT NULL DEFAULT '',
  cc_list TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_intake_setting (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  auto_enrol BOOLEAN NOT NULL DEFAULT TRUE,
  auto_create_run BOOLEAN NOT NULL DEFAULT TRUE,
  drive_parent_folder_id TEXT,
  feed_cursor JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO order_intake_setting (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
-- Email the SWDA form to the learner of a Direct Application that has no NRIC / ID
-- (lib/directApplicationIdentityRule.ts). Tenant opt-in.
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS da_id_form_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Add the SkillsFuture Credit claim ID to a Direct Application's QuickBooks invoice when TPGateway
-- gives the claim after the invoice was issued (lib/directApplicationInvoiceIdsRule.ts). Tenant opt-in.
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS da_invoice_id_sync_enabled BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS da_invoice_id_sync (
  application_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  result TEXT NOT NULL,
  detail TEXT,
  attempts INT NOT NULL DEFAULT 1,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (application_id, claim_id, invoice_id)
);

-- Direct Application invoice emails (lib/directApplicationInvoiceEmailRule.ts): the learner gets their
-- invoice, Finance gets the grant and SkillsFuture Credit invoices in one email. Tenant opt-in.
-- da_invoice_email_from is the day the switch was first turned on: older applications are never emailed.
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS da_invoice_email_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS da_invoice_email_from DATE;
CREATE TABLE IF NOT EXISTS da_invoice_email_log (
  application_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  sent_to TEXT,
  cc TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (application_id, kind, invoice_id)
);

-- One row per Direct Application whose learner was asked for their NRIC / ID through the SWDA form.
CREATE TABLE IF NOT EXISTS da_identity_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  da_application_id UUID NOT NULL UNIQUE,
  application_id TEXT,
  course_run_uuid UUID NOT NULL,
  token TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  sent_count INTEGER NOT NULL DEFAULT 0,
  last_sent_at TIMESTAMPTZ,
  last_error TEXT,
  submitted_at TIMESTAMPTZ,
  enrolment_detail_request_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A learner's SWDA form that came from an order, and a company application that came from the
-- company form (it waits as 'awaiting_verification' until staff verify the documents).
DO $$ BEGIN
  IF to_regclass('public.enrolment_detail_request') IS NOT NULL THEN
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS order_intake_id UUID;
  END IF;
  IF to_regclass('public.company_application') IS NOT NULL THEN
    ALTER TABLE public.company_application ADD COLUMN IF NOT EXISTS order_intake_id UUID;
  END IF;
END $$;

-- Website orders follow the Direct Application workflow after enrolment (user request, 2026-12-17):
-- a self-sponsored learner's QuickBooks invoices (learner, SWDA grant, SkillsFuture Credit) and their
-- emails (lib/orderIntake/orderInvoiceRule.ts). Tenant opt-in; order_invoice_from is the day the switch
-- was first turned on: orders saved before it are never billed.
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS order_invoice_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS order_invoice_from DATE;
CREATE TABLE IF NOT EXISTS order_invoice_email_log (
  request_id UUID NOT NULL,
  kind TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  sent_to TEXT,
  cc TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (request_id, kind, invoice_id)
);
-- Receipt Agentic Flow (user request, 2026-12-29; lib/finance/paymentReceiptRule.ts): the day the scheduled
-- payment check first ran for real. Payments dated before it are never receipted by the check itself.
ALTER TABLE order_intake_setting ADD COLUMN IF NOT EXISTS payment_receipt_from DATE;
-- Templates beyond the first three are saved too (the invoice emails among them).
ALTER TABLE order_intake_email_template DROP CONSTRAINT IF EXISTS order_intake_email_template_key_check;
-- The invoices of each learner of a website order (one SWDA Personal form = one learner).
DO $$ BEGIN
  IF to_regclass('public.enrolment_detail_request') IS NOT NULL THEN
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS invoice_id TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS invoice_doc_number TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS grant_invoice_id TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS grant_invoice_doc_number TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_invoice_id TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_invoice_doc_number TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS sfc_claim_id TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS invoice_sfc_amount NUMERIC(10,2);
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS invoice_error TEXT;
    ALTER TABLE enrolment_detail_request ADD COLUMN IF NOT EXISTS invoiced_at TIMESTAMPTZ;
  END IF;
END $$;
`;

let ensured: Promise<void> | null = null;
export function ensureOrderIntakeSchema(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      // The two tables the last block adds a column to.
      await ensureEnrolmentDetailRequestTable();
      await ensureCompanyApplicationsTable();
      await pool.query(ORDER_INTAKE_SCHEMA_SQL);
      await pool.query(`DO $$ BEGIN IF to_regprocedure('public.install_admin_calendar_watchers()') IS NOT NULL
        THEN PERFORM public.install_admin_calendar_watchers(); END IF; END $$`);
    })().catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}
