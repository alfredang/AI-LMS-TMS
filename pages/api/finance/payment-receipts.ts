import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { checkQuickBooksPayments, listInvoicesWithReceipts, markInvoicePaid, resendReceipt } from '../../../lib/finance/paymentReceipts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Finance → Invoices → Receipt and Admin → Receipt (Receipt Agentic Flow; rule lib/finance/paymentReceiptRule.ts).
 *
 * GET  ?search=            the learners' QuickBooks invoices, newest first, each with its receipts
 * POST { action: 'mark-paid', invoiceJobId, recordPayment?, paymentDate?, reference? }
 *        Paid on an invoice. QuickBooks already holds the payment: its receipt is emailed to the learner and
 *        added to their Billing History. It does not: the answer is { needsPayment, balance } and nothing is
 *        changed; the page asks, and with recordPayment: true the TMS records a payment for the open balance
 *        in QuickBooks first.
 * POST { action: 'resend', receiptId }   email a receipt again
 * POST { action: 'check', dryRun? }      read QuickBooks now (the scheduled check; dryRun default true)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      const invoices = await listInvoicesWithReceipts(typeof req.query.search === 'string' ? req.query.search : '');
      return res.status(200).json({ success: true, invoices });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const auth = (req as AuthedApiRequest).authUser;

    if (body.action === 'mark-paid') {
      const id = String(body.invoiceJobId || '');
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'invoiceJobId is required' });
      let markedBy: string | null = auth?.isService ? 'service' : null;
      if (!markedBy && auth?.id) {
        markedBy = (await pool.query(`SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS n FROM app_user WHERE id = $1::uuid`, [auth.id])).rows[0]?.n ?? null;
      }
      const result = await markInvoicePaid({
        invoiceJobId: id, recordPayment: body.recordPayment === true, markedBy,
        paymentDate: typeof body.paymentDate === 'string' ? body.paymentDate : undefined,
        reference: typeof body.reference === 'string' ? body.reference : undefined,
      });
      if (result.ok) return res.status(200).json({ success: true, ...result });
      if (result.needsPayment) return res.status(200).json({ success: false, ...result });
      return res.status(409).json({ success: false, error: result.error });
    }
    if (body.action === 'resend') {
      const id = String(body.receiptId || '');
      if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'receiptId is required' });
      const receipt = await resendReceipt(id);
      if (!receipt) return res.status(404).json({ success: false, error: 'Receipt not found' });
      return res.status(200).json({ success: receipt.email === 'sent', receipt, error: receipt.email === 'sent' ? undefined : receipt.detail || 'The receipt was not sent' });
    }
    if (body.action === 'check') {
      const summary = await checkQuickBooksPayments({ dryRun: body.dryRun !== false });
      return res.status(200).json({ success: true, ...summary });
    }
    return res.status(400).json({ success: false, error: 'Unknown action' });
  } catch (err) {
    console.error('❌ finance/payment-receipts error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
