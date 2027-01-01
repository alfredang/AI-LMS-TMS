import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureOrderIntakeSchema } from '../../../lib/orderIntake/orderIntakeSchema';
import {
  driveFolderIdFrom, loadOrderEmailTemplates, loadOrderIntakeSettings, saveOrderEmailTemplate, saveOrderIntakeSettings,
} from '../../../lib/orderIntake/orderIntakeSettings';
import { runOrderIntake } from '../../../lib/orderIntake/orderIntake';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_GROUP, ORDER_EMAIL_LABELS, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES,
  SUPPORTING_DOCS_FOLDER_NAME, splitAddresses,
  type OrderEmailKey,
} from '../../../lib/orderIntake/orderIntakeRule';

/**
 * Training Provider → Order Enrolment Emails: the three email templates of the storefront
 * order → SWDA enrolment flow (lib/orderIntake), their To and Cc lists, the flow's switches,
 * the Google Drive folder for supporting documents, and the recent orders.
 *
 * GET  → { settings, templates, labels, variables, defaults, warnings, orders }
 * PUT  { settings?: { enabled, autoEnrol, autoCreateRun, driveParentFolder },
 *        template?: { key, subject, body, to, cc },
 *        daInvoiceEmail?: { cc } }   the Cc list of the QuickBooks invoice email to Direct Application learners
 * POST { action: 'retry', intakeId }  → move one order forward now
 *      { action: 'preview' }          → what the next run would do (saves and sends nothing)
 */
/**
 * The Direct Application invoice email is sent by QuickBooks (its wording is QuickBooks' own
 * invoice email), To the learner. Its Cc list and on/off switch are training_provider columns,
 * shared with Admin → Direct Applications.
 */
async function daInvoiceEmail(): Promise<{ cc: string; autoSend: boolean; autoInvoice: boolean }> {
  await pool.query(`ALTER TABLE training_provider
    ADD COLUMN IF NOT EXISTS auto_send_invoice_email boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS da_invoice_email_cc text,
    ADD COLUMN IF NOT EXISTS da_invoice_email_bcc text`);
  const row = (await pool.query(
    `SELECT COALESCE(da_invoice_email_cc, '') AS cc, COALESCE(auto_send_invoice_email, false) AS auto_send,
            COALESCE(auto_generate_qb_invoice, false) AS auto_invoice FROM training_provider LIMIT 1`)).rows[0];
  return { cc: String(row?.cc || ''), autoSend: row?.auto_send === true, autoInvoice: row?.auto_invoice === true };
}

async function overview() {
  await ensureOrderIntakeSchema();
  const [settings, templates] = [await loadOrderIntakeSettings(), await loadOrderEmailTemplates()];
  const orders = (await pool.query(
    `SELECT o.id, o.order_number, o.course_code, o.course_title, o.start_date::text AS start_date, o.sponsorship, o.buyer_name, o.buyer_email,
            o.quantity, o.state, o.last_error, o.form_kind, o.form_email_sent_at, o.form_submitted_at, o.enrolled_at, o.created_at,
            cr.course_run_id
       FROM order_intake o LEFT JOIN course_run cr ON cr.id = o.course_run_uuid
      ORDER BY o.created_at DESC LIMIT 50`)).rows;
  const warnings: string[] = [];
  if (!splitAddresses(templates.staff_form_data.to).valid.length) warnings.push('The staff email has no To address: submitted forms are not emailed to anyone.');
  if (!settings.driveParentFolderId) warnings.push(`No Google Drive folder is set: the company form is not sent until the folder that holds "${SUPPORTING_DOCS_FOLDER_NAME}" is given.`);
  if (!(process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL)) warnings.push('The site address is not configured, so form links cannot be built.');
  return {
    settings, templates, labels: ORDER_EMAIL_LABELS, variables: ORDER_EMAIL_VARIABLES, defaults: DEFAULT_ORDER_EMAIL_TEMPLATES,
    groups: ORDER_EMAIL_GROUP, staffKeys: ORDER_EMAIL_STAFF_KEYS, daInvoiceEmail: await daInvoiceEmail(),
    supportingFolderName: SUPPORTING_DOCS_FOLDER_NAME, warnings, orders,
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') return res.status(200).json({ success: true, ...(await overview()) });

    if (req.method === 'PUT') {
      const { settings, template, daInvoiceEmail: invoiceEmail } = (req.body || {}) as {
        settings?: Record<string, unknown>; template?: Record<string, unknown>; daInvoiceEmail?: Record<string, unknown>;
      };
      if (invoiceEmail && typeof invoiceEmail.cc === 'string') {
        const cc = splitAddresses(invoiceEmail.cc);
        if (cc.invalid.length) return res.status(400).json({ success: false, error: `Not an email address: ${cc.invalid.join(', ')}` });
        await daInvoiceEmail();
        await pool.query(`UPDATE training_provider SET da_invoice_email_cc = $1`, [cc.valid.join(', ')]);
      }
      if (template) {
        const saved = await saveOrderEmailTemplate(String(template.key) as OrderEmailKey, {
          subject: String(template.subject ?? ''), body: String(template.body ?? ''), to: String(template.to ?? ''), cc: String(template.cc ?? ''),
        });
        if (!saved.ok) return res.status(400).json({ success: false, error: saved.error });
      }
      if (settings) {
        let folder: string | undefined;
        if (typeof settings.driveParentFolder === 'string') {
          folder = driveFolderIdFrom(settings.driveParentFolder);
          if (settings.driveParentFolder.trim() && !folder) {
            return res.status(400).json({ success: false, error: 'Paste the Google Drive folder link (…/folders/<id>) or its id.' });
          }
        }
        await saveOrderIntakeSettings({
          enabled: typeof settings.enabled === 'boolean' ? settings.enabled : undefined,
          autoEnrol: typeof settings.autoEnrol === 'boolean' ? settings.autoEnrol : undefined,
          autoCreateRun: typeof settings.autoCreateRun === 'boolean' ? settings.autoCreateRun : undefined,
          daIdFormEnabled: typeof settings.daIdFormEnabled === 'boolean' ? settings.daIdFormEnabled : undefined,
          daInvoiceIdSyncEnabled: typeof settings.daInvoiceIdSyncEnabled === 'boolean' ? settings.daInvoiceIdSyncEnabled : undefined,
          daInvoiceEmailEnabled: typeof settings.daInvoiceEmailEnabled === 'boolean' ? settings.daInvoiceEmailEnabled : undefined,
          orderInvoiceEnabled: typeof settings.orderInvoiceEnabled === 'boolean' ? settings.orderInvoiceEnabled : undefined,
          driveParentFolderId: folder,
        });
      }
      return res.status(200).json({ success: true, ...(await overview()) });
    }

    if (req.method === 'POST') {
      const action = String(req.body?.action || '');
      if (action === 'retry') {
        const intakeId = String(req.body?.intakeId || '').trim();
        if (!/^[0-9a-f-]{36}$/i.test(intakeId)) return res.status(400).json({ success: false, error: 'intakeId is required' });
        // A stopped order is looked at again from where it stopped.
        await pool.query(`UPDATE order_intake SET state = CASE WHEN form_submitted_at IS NOT NULL THEN 'form_submitted'
                                 WHEN form_email_sent_at IS NOT NULL THEN 'form_sent' ELSE 'received' END,
                                 last_error = NULL, updated_at = NOW() WHERE id = $1 AND state = 'review'`, [intakeId]);
        // A learner TPGateway or the TMS refused is enrolled again, once staff have fixed the cause: only on a
        // class that has not started and is not cancelled, and never one that already has an enrolment ID.
        await pool.query(`UPDATE enrolment_detail_request r SET status = 'submitted', updated_at = NOW()
          FROM course_run cr
         WHERE r.order_intake_id = $1 AND r.status = 'failed' AND r.sponsorship_type = 'Individual'
           AND NULLIF(TRIM(COALESCE(r.enrolment_ref, '')), '') IS NULL
           AND cr.id = r.course_run_uuid AND cr.is_deleted IS NOT TRUE AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
           AND cr.start_date::date > (NOW() AT TIME ZONE 'Asia/Singapore')::date
           AND EXISTS (SELECT 1 FROM order_intake oi WHERE oi.id = $1 AND oi.cancelled_at IS NULL)`, [intakeId]);
        const report = await runOrderIntake({ dryRun: false, intakeId, pull: false });
        return res.status(200).json({ success: true, report, ...(await overview()) });
      }
      if (action === 'preview') {
        return res.status(200).json({ success: true, report: await runOrderIntake({ dryRun: true }) });
      }
      return res.status(400).json({ success: false, error: 'Unknown action' });
    }
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('order-enrolment-settings error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
