import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { syncDaInvoiceClaimIds } from '../../../lib/directApplicationInvoiceIds';

/**
 * External API: add the SkillsFuture Credit claim ID to Direct Application invoices in QuickBooks
 * that were issued before TPGateway gave the claim.
 *
 * Runs on its own after every scheduled Fetch & Enrol Direct Applications run when the switch is on.
 * This route lets staff or an agent preview it. Rule: lib/directApplicationInvoiceIdsRule.ts.
 *
 * POST /api/external/da-invoice-ids
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun  default true: read the invoices and report, change nothing
 *                days    applications created in the last N days (default 30)
 *                limit   invoices per call (default 25, at most 100)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await syncDaInvoiceClaimIds({ dryRun, days: Number(input.days) || undefined, limit: Number(input.limit) || undefined });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ da-invoice-ids error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
