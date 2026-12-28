import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { BILLING_ENR_NORM_SQL } from '../../../lib/billing/canonicalEnrolmentRef';
import { ensureInvoiceJobsTable } from '../../../lib/services/invoiceJobs';
import { proformaLink, proformasForUser } from '../../../lib/proforma/proformaStore';
import { receiptLink, receiptsForUser } from '../../../lib/finance/paymentReceipts';

const STAFF_ROLES = ['admin', 'trainingProvider', 'finance', 'developer'];

/**
 * GET /api/billing/billing-history?userId=xxx
 * Returns all billing documents for a learner from their enrollments.
 * Each enrollment can have: pro_forma_url, company_invoice_url, personal_invoice_url.
 * Receipts (2026-12-29): one row per payment on the learner's invoice, QuickBooks' receipt PDF (lib/finance/paymentReceipts.ts).
 * Each document type has its own invoice number column.
 * Proforma History (user rule, 2026-12-18): every proforma made for the learner (lib/proforma), the
 * SWDA / IBF Personal form's included, matched by account or by any of the learner's emails.
 * A learner may read only their own (userId is their account); staff may read any learner's.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const auth = (req as AuthedApiRequest).authUser;
  const staff = !!auth?.isService || STAFF_ROLES.some((r) => auth?.roles.has(r));
  const userId = staff && typeof req.query.userId === 'string' && req.query.userId ? req.query.userId : auth?.id;
  if (!userId || typeof userId !== 'string') {
    return res.status(400).json({ success: false, error: 'userId is required' });
  }

  try {
    // Ensure proforma_invoice_number column exists
    await pool.query('ALTER TABLE enrollment ADD COLUMN IF NOT EXISTS proforma_invoice_number TEXT');
    await ensureInvoiceJobsTable();

    const result = await pool.query(
      `SELECT
        e.id                        AS enrollment_id,
        e.enrolment_id,
        e.enrolment_date,
        e.pro_forma_url,
        e.proforma_invoice_number,
        c.title                     AS course_title,
        c.course_code,
        cr.course_run_id,
        ij.qbo_invoice_id,
        ij.invoice_no,
        ij.qbo_doc_number,
        ij.drive_web_view_link,
        ij.drive_file_id
      FROM enrollment e
      JOIN app_user u   ON u.id = e.user_id
      JOIN course_run cr ON cr.id = e.course_run_id
      JOIN course c     ON c.id = e.course_id
      LEFT JOIN LATERAL (
        SELECT inv.qbo_invoice_id, inv.invoice_no, inv.qbo_doc_number, inv.drive_web_view_link, inv.drive_file_id
        FROM public.invoice_jobs inv
        WHERE inv.status = 'done'
          AND (
            inv.user_id = e.user_id
            OR LOWER(TRIM(COALESCE(inv.learner_email, ''))) = LOWER(TRIM(COALESCE(u.email::text, '')))
          )
          AND (
            LOWER(TRIM(COALESCE(inv.enrolment_id::text, ''))) = LOWER(TRIM(COALESCE(e.enrolment_id::text, '')))
            OR LOWER(TRIM(COALESCE(inv.enrolment_id::text, ''))) = (${BILLING_ENR_NORM_SQL})
          )
        ORDER BY inv.updated_at DESC
        LIMIT 1
      ) ij ON true
      WHERE u.id = $1
        AND (e.enrolment_status IS NULL OR e.enrolment_status NOT IN ('Admin Removed', 'Cancelled'))
      ORDER BY e.enrolment_date DESC NULLS LAST`,
      [userId]
    );

    // Expand each enrollment into individual document rows
    const rows: any[] = [];
    const seenInvoiceJobKeys = new Set<string>();
    for (const enr of result.rows) {
      const base = {
        enrollment_id: enr.enrollment_id,
        enrolment_id: enr.enrolment_id,
        course_title: enr.course_title,
        course_code: enr.course_code,
        course_run_id: enr.course_run_id,
        enrolment_date: enr.enrolment_date,
      };

      if (enr.pro_forma_url) {
        rows.push({
          ...base,
          type: 'Proforma Invoice',
          document_url: enr.pro_forma_url,
          invoice_number: enr.proforma_invoice_number || null,
          status: 'Issued',
        });
      }

      const invoiceNumber = (enr.invoice_no || enr.qbo_doc_number || enr.qbo_invoice_id || null) as string | null;
      const hasQbInvoice =
        !!enr.qbo_invoice_id || !!enr.drive_web_view_link || !!enr.drive_file_id;
      if (hasQbInvoice) {
        if (enr.enrolment_id || enr.qbo_invoice_id) {
          seenInvoiceJobKeys.add(`${enr.enrolment_id || ''}::${enr.qbo_invoice_id || ''}`);
        }
        rows.push({
          ...base,
          type: 'Personal Invoice',
          document_url: enr.drive_web_view_link || null,
          invoice_number: invoiceNumber,
          status: 'Issued',
          invoice_pdf_ready: true,
        });
      }

      // No documents yet — show pending row
      if (!enr.pro_forma_url && !hasQbInvoice) {
        rows.push({
          ...base,
          type: '—',
          document_url: null,
          invoice_number: null,
          status: 'Pending',
        });
      }
    }

    const standaloneInvoices = await pool.query(
      `SELECT
        ij.enrolment_id,
        ij.qbo_invoice_id,
        ij.invoice_no,
        ij.qbo_doc_number,
        ij.drive_web_view_link,
        ij.drive_file_id,
        ij.updated_at,
        da.id AS da_id,
        da.course_title,
        da.course_reference_number AS course_code,
        da.course_run_id
       FROM public.invoice_jobs ij
       LEFT JOIN public.da_application da
         ON LOWER(TRIM(COALESCE(da.enrolment_id::text, ''))) = LOWER(TRIM(COALESCE(ij.enrolment_id::text, '')))
       WHERE ij.status = 'done'
         AND ij.user_id = $1
         AND (
              ij.qbo_invoice_id IS NOT NULL
           OR ij.drive_web_view_link IS NOT NULL
           OR ij.drive_file_id IS NOT NULL
         )
       ORDER BY ij.updated_at DESC`,
      [userId]
    );

    for (const inv of standaloneInvoices.rows) {
      const key = `${inv.enrolment_id || ''}::${inv.qbo_invoice_id || ''}`;
      if (seenInvoiceJobKeys.has(key)) continue;

      rows.push({
        enrollment_id: inv.da_id || inv.enrolment_id || inv.qbo_invoice_id,
        enrolment_id: inv.enrolment_id || null,
        course_title: inv.course_title || inv.course_code || 'Direct Application',
        course_code: inv.course_code || null,
        course_run_id: inv.course_run_id || null,
        enrolment_date: inv.updated_at || null,
        type: 'Personal Invoice',
        document_url: inv.drive_web_view_link || null,
        invoice_number: inv.invoice_no || inv.qbo_doc_number || inv.qbo_invoice_id || null,
        status: 'Issued',
        invoice_pdf_ready: true,
      });
    }

    // Proforma History: the proformas of this learner not already shown on an enrolment row above.
    const listedLinks = new Set(rows.filter(r => r.type === 'Proforma Invoice').map(r => String(r.document_url || '')));
    for (const p of await proformasForUser(userId)) {
      const link = proformaLink(p.id);
      if (listedLinks.has(link)) continue;
      rows.push({
        enrollment_id: p.id,
        enrolment_id: null,
        course_title: p.course_title || p.course_code || 'Proforma invoice',
        course_code: p.course_code,
        course_run_id: p.course_run_id,
        enrolment_date: p.created_at,
        type: 'Proforma Invoice',
        document_url: link,
        invoice_number: p.proforma_no,
        status: 'Issued',
      });
    }

    // Receipts (Receipt Agentic Flow, lib/finance/paymentReceiptRule.ts): QuickBooks' receipt of each payment on
    // one of the learner's invoices. A receipt that cannot be read never hides the invoices.
    let receiptCount = 0;
    try {
      for (const r of await receiptsForUser(userId)) {
        receiptCount += 1;
        rows.push({
          enrollment_id: r.id,
          enrolment_id: r.enrolment_id,
          course_title: r.course_title || r.course_code || 'Payment receipt',
          course_code: r.course_code,
          course_run_id: r.course_run_id,
          enrolment_date: r.payment_date || r.created_at,
          type: 'Receipt',
          document_url: receiptLink(r.id),
          invoice_number: r.invoice_no || r.receipt_no,
          status: 'Paid',
        });
      }
    } catch (e) {
      console.error('[billing-history] receipts:', e instanceof Error ? e.message : e);
    }

    const proformaCount = rows.filter(r => r.type === 'Proforma Invoice').length;
    const invoiceCount = rows.filter(r => r.type === 'Personal Invoice' || r.type === 'Company Invoice').length;

    return res.status(200).json({
      success: true,
      data: rows,
      summary: { proformaCount, invoiceCount, receiptCount },
    });
  } catch (error: any) {
    console.error('[billing-history] Error:', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

export default withAuth(handler, { roles: [...STAFF_ROLES, 'learner'] });
