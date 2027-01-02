import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { runInvoiceDueDateCheck } from '@lib/quickbooks/invoiceDueDateCheck';

/**
 * POST /api/external/invoice-due-date-check   (x-api-key: the TMS service key)
 * Body: { dryRun?: boolean, previewTo?: string }
 *   dryRun     defaults to true: checks every open QuickBooks invoice and lists the wrong due dates; no email
 *              and nothing saved.
 *   previewTo  sends the email to this address only, and does not count it as Finance having been told.
 * The same run as Scheduler job check_invoice_due_dates. It never changes an invoice.
 * See lib/quickbooks/invoiceDueDateCheck.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const body = req.body || {};
  try {
    const data = await runInvoiceDueDateCheck({
      dryRun: body.dryRun !== false,
      previewTo: typeof body.previewTo === 'string' && body.previewTo.trim() ? body.previewTo.trim() : undefined,
    });
    return res.status(200).json({ success: true, data });
  } catch (err: any) {
    console.error('external/invoice-due-date-check failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'invoice due date check failed' });
  }
}

export default withServiceAuth(handler);
