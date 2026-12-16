import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { alertOrdersInReview } from '../../../lib/orderIntake/orderReviewAlert';

/**
 * External API: website orders that stopped at Needs attention.
 *
 * The alert runs on its own after every real run of the order flow. This route lets staff or an
 * agent preview it. Rule: lib/orderIntake/orderIntakeRule.ts.
 *
 * POST /api/external/order-review-alert
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun     default true: list every open order, send nothing
 *                previewTo  optional: send the full list to this address only (with dryRun false)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await alertOrdersInReview({
      dryRun,
      previewTo: typeof input.previewTo === 'string' && input.previewTo.trim() ? input.previewTo.trim() : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ order-review-alert error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
