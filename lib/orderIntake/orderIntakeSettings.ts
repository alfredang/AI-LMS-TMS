import pool from '../db';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, splitAddresses, type OrderEmailKey, type OrderEmailTemplate,
} from './orderIntakeRule';

/**
 * Settings and email templates of the storefront order → enrolment flow, edited under
 * Training Provider → Order Enrolment Emails. Recipients are data, never code.
 */
export interface OrderIntakeSettings {
  /** Tenant opt-in: nothing is emailed, enrolled or created while this is off. */
  enabled: boolean;
  /** Enrol a self-sponsored learner on TPGateway as soon as their form is in. */
  autoEnrol: boolean;
  /** Create the class's course run on TPGateway when it has none. */
  autoCreateRun: boolean;
  /** Drive folder that holds "WSQ Supporting Document" (e.g. the WSQ projects folder). */
  driveParentFolderId: string;
  /** Email the SWDA form to the learner of a Direct Application that has no NRIC / ID. */
  daIdFormEnabled: boolean;
  /** Add the SkillsFuture claim ID to an issued Direct Application invoice in QuickBooks when it arrives later. */
  daInvoiceIdSyncEnabled: boolean;
  /** Email the learner their invoice and Finance the grant and SkillsFuture Credit invoices (lib/directApplicationInvoiceEmailRule.ts). */
  daInvoiceEmailEnabled: boolean;
  /** YYYY-MM-DD (SGT), set when the switch is first turned on: applications saved before it are never emailed. */
  daInvoiceEmailFrom: string | null;
  /**
   * Bill a self-sponsored website order after enrolment like a Direct Application: the three QuickBooks
   * invoices and their emails (lib/orderIntake/orderInvoiceRule.ts). Off: nothing billed, nothing emailed.
   */
  orderInvoiceEnabled: boolean;
  /** YYYY-MM-DD (SGT), set when the switch is first turned on: orders saved before it are never billed. */
  orderInvoiceFrom: string | null;
}

export const ORDER_EMAIL_KEYS: OrderEmailKey[] = ['swda_form_request', 'company_form_request', 'ibf_form_request', 'ibf_company_form_request', 'staff_form_data', 'company_docs_folder', 'order_enrolment_result', 'order_review_alert',
  'da_swda_form_request', 'da_escalation_alert', 'da_flow_stopped', 'da_cancellation_finance', 'da_invoice_learner', 'da_invoice_finance', 'da_enrolment_result', 'workflow_stopped', 'attendance_tally_followup', 'asr_signature_reminder', 'ca_sfec_apply_guide', 'ca_sfec_claim_staff',
  'ca_sfec_invoice_company', 'ca_sfec_invoice_finance', 'order_invoice_learner', 'order_invoice_finance', 'order_sfc_proforma',
  'withdrawal_sfc_cancelled', 'enrolment_cancelled_finance', 'payment_receipt_learner', 'certificate_request_review', 'learner_cancellation', 'learner_withdrawal', 'calendar_update_failed'];

export async function loadOrderIntakeSettings(): Promise<OrderIntakeSettings> {
  await ensureOrderIntakeSchema();
  const row = (await pool.query(
    `SELECT enabled, auto_enrol, auto_create_run, drive_parent_folder_id, da_id_form_enabled, da_invoice_id_sync_enabled,
            da_invoice_email_enabled, da_invoice_email_from::text AS da_invoice_email_from,
            order_invoice_enabled, order_invoice_from::text AS order_invoice_from FROM order_intake_setting WHERE id = 1`,
  )).rows[0];
  return {
    enabled: row?.enabled === true,
    autoEnrol: row?.auto_enrol !== false,
    autoCreateRun: row?.auto_create_run !== false,
    driveParentFolderId: String(row?.drive_parent_folder_id || process.env.WSQ_SUPPORTING_DOCS_PARENT_FOLDER_ID || '').trim(),
    daIdFormEnabled: row?.da_id_form_enabled === true,
    daInvoiceIdSyncEnabled: row?.da_invoice_id_sync_enabled === true,
    daInvoiceEmailEnabled: row?.da_invoice_email_enabled === true,
    daInvoiceEmailFrom: row?.da_invoice_email_from || null,
    orderInvoiceEnabled: row?.order_invoice_enabled === true,
    orderInvoiceFrom: row?.order_invoice_from || null,
  };
}

/** A Drive folder link or a bare id → the id; '' when it is neither. */
export function driveFolderIdFrom(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const fromUrl = raw.match(/\/folders\/([A-Za-z0-9_-]{10,})/)?.[1] ?? raw.match(/[?&]id=([A-Za-z0-9_-]{10,})/)?.[1];
  if (fromUrl) return fromUrl;
  return /^[A-Za-z0-9_-]{10,}$/.test(raw) ? raw : '';
}

export async function saveOrderIntakeSettings(input: Partial<OrderIntakeSettings>): Promise<OrderIntakeSettings> {
  await ensureOrderIntakeSchema();
  await pool.query(
    `UPDATE order_intake_setting
        SET enabled = COALESCE($1, enabled),
            auto_enrol = COALESCE($2, auto_enrol),
            auto_create_run = COALESCE($3, auto_create_run),
            drive_parent_folder_id = CASE WHEN $4::text IS NULL THEN drive_parent_folder_id ELSE NULLIF($4, '') END,
            da_id_form_enabled = COALESCE($5, da_id_form_enabled),
            da_invoice_id_sync_enabled = COALESCE($6, da_invoice_id_sync_enabled),
            da_invoice_email_enabled = COALESCE($7, da_invoice_email_enabled),
            -- The day the invoice emails were first switched on: older applications are never emailed.
            da_invoice_email_from = CASE WHEN $7::boolean IS TRUE AND da_invoice_email_from IS NULL
                                         THEN (NOW() AT TIME ZONE 'Asia/Singapore')::date ELSE da_invoice_email_from END,
            order_invoice_enabled = COALESCE($8, order_invoice_enabled),
            -- The day website-order invoices were first switched on: older orders are never billed.
            order_invoice_from = CASE WHEN $8::boolean IS TRUE AND order_invoice_from IS NULL
                                      THEN (NOW() AT TIME ZONE 'Asia/Singapore')::date ELSE order_invoice_from END,
            updated_at = NOW()
      WHERE id = 1`,
    [
      typeof input.enabled === 'boolean' ? input.enabled : null,
      typeof input.autoEnrol === 'boolean' ? input.autoEnrol : null,
      typeof input.autoCreateRun === 'boolean' ? input.autoCreateRun : null,
      typeof input.driveParentFolderId === 'string' ? input.driveParentFolderId : null,
      typeof input.daIdFormEnabled === 'boolean' ? input.daIdFormEnabled : null,
      typeof input.daInvoiceIdSyncEnabled === 'boolean' ? input.daInvoiceIdSyncEnabled : null,
      typeof input.daInvoiceEmailEnabled === 'boolean' ? input.daInvoiceEmailEnabled : null,
      typeof input.orderInvoiceEnabled === 'boolean' ? input.orderInvoiceEnabled : null,
    ],
  );
  return loadOrderIntakeSettings();
}

/** The saved template, or the shipped wording when none was saved (its To and Cc are then empty). */
export async function loadOrderEmailTemplates(): Promise<Record<OrderEmailKey, OrderEmailTemplate & { saved: boolean }>> {
  await ensureOrderIntakeSchema();
  const rows = (await pool.query(`SELECT key, subject, body, to_list, cc_list FROM order_intake_email_template`)).rows;
  const out = {} as Record<OrderEmailKey, OrderEmailTemplate & { saved: boolean }>;
  for (const key of ORDER_EMAIL_KEYS) {
    const row = rows.find((r) => r.key === key);
    out[key] = row
      ? { subject: row.subject, body: row.body, to: row.to_list || '', cc: row.cc_list || '', saved: true }
      : { ...DEFAULT_ORDER_EMAIL_TEMPLATES[key], saved: false };
  }
  return out;
}

export type SaveTemplateResult = { ok: true } | { ok: false; error: string };

export async function saveOrderEmailTemplate(key: OrderEmailKey, input: Partial<OrderEmailTemplate>): Promise<SaveTemplateResult> {
  if (!ORDER_EMAIL_KEYS.includes(key)) return { ok: false, error: 'Unknown email template' };
  const subject = String(input.subject ?? '').trim();
  const body = String(input.body ?? '').trim();
  if (!subject || !body) return { ok: false, error: 'Subject and body are required' };
  const to = splitAddresses(input.to);
  const cc = splitAddresses(input.cc);
  const bad = [...to.invalid, ...cc.invalid];
  if (bad.length) return { ok: false, error: `Not an email address: ${bad.join(', ')}` };
  const required = ORDER_EMAIL_REQUIRED_VARIABLE[key];
  if (required && !body.includes(`{${required.name}}`)) {
    return { ok: false, error: `The body must contain {${required.name}}, ${required.why}` };
  }
  await ensureOrderIntakeSchema();
  await pool.query(
    `INSERT INTO order_intake_email_template (key, subject, body, to_list, cc_list, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (key) DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body,
       to_list = EXCLUDED.to_list, cc_list = EXCLUDED.cc_list, updated_at = NOW()`,
    [key, subject, body, to.valid.join(', '), cc.valid.join(', ')],
  );
  return { ok: true };
}
