import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { sendDaInvoiceEmails } from '../../../lib/directApplicationInvoiceEmail';

/**
 * External API: Direct Application invoice emails (learner invoice To the learner, Cc Finance; grant
 * and SkillsFuture Credit invoices To Finance in one email).
 *
 * Runs on its own after every scheduled Fetch & Enrol Direct Applications run. This route lets staff
 * or an agent preview it or send one application. Rule: lib/directApplicationInvoiceEmailRule.ts.
 *
 * POST /api/external/da-invoice-emails
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun         default true: list what would be sent and what is waiting, send nothing
 *                applicationId  optional: this application only (also one saved before the switch date)
 *                previewTo      optional (with dryRun false): send both emails to this address only;
 *                               nothing is logged, nobody else is emailed, QuickBooks is not changed
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  try {
    const summary = await sendDaInvoiceEmails({
      dryRun: !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0'),
      applicationId: text(input.applicationId),
      previewTo: text(input.previewTo),
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ da-invoice-emails error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
