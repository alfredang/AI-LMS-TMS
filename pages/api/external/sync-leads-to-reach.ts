import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { syncLeadsToReach } from '../../../lib/marketing/reachLeadSync';

/**
 * External API: send new Direct Application and enrolment leads to the Hostinger Reach list
 * (rule: lib/marketing/reachLeadRule.ts). The scheduler job `sync_leads_to_reach` runs it hourly.
 *
 * POST /api/external/sync-leads-to-reach
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun  default true: list the leads that would be sent, send nothing
 *                days    leads created in the last N days (default 30), never before
 *                        REACH_LEAD_START (2026-12-18 14:50 UTC) unless backfill
 *                backfill true: look before REACH_LEAD_START too
 *                limit   at most this many contacts (default and cap 200; paced 1.5 s each)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  try {
    const summary = await syncLeadsToReach({
      dryRun: !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0'),
      days: input.days,
      backfill: input.backfill === true || input.backfill === 'true',
      limit: input.limit,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ sync-leads-to-reach error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
