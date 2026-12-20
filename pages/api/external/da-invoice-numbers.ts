import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { syncDaInvoiceNumbers } from '../../../lib/directApplicationInvoiceNumbers';

/**
 * External API: save in the TMS the numbers of Direct Application grant and SkillsFuture Credit
 * invoices it holds only by their QuickBooks id (user rule, 2026-12-21). Reads QuickBooks, changes no
 * invoice. Runs on its own after every scheduled Fetch & Enrol Direct Applications run.
 * Rule: lib/directApplicationInvoiceNumbersRule.ts.
 *
 * POST /api/external/da-invoice-numbers
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun  default true: read QuickBooks and report, save nothing
 *                limit   invoices per call (default 400, at most 2000)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await syncDaInvoiceNumbers({ dryRun, limit: Number(input.limit) || undefined });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('da-invoice-numbers error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
