import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { runFundingTagSync } from '@lib/ssg/myskillsfutureListing';

/**
 * POST /api/external/sync-myskillsfuture-listings  (x-api-key)
 * Body (all optional): { dryRun?: boolean, forceInitiatives?: boolean }
 *
 * Course funding tags for Browse Courses: reads SSG funding tags (SFC, SFEC,
 * MCES ...) from the SSG course API for courses the daily availability sync has
 * not covered, then refreshes the weekly MySkillsFuture initiative tags (PSEA,
 * Free AI Sub; through Firecrawl when MySkillsFuture refuses the server).
 * Daily job `sync_myskillsfuture_listings`.
 */
export async function runAutomation(options: Parameters<typeof runFundingTagSync>[0] = {}) {
  const result = await runFundingTagSync({ timeBudgetMs: 6 * 60_000, ...options });
  const failed = 'error' in result.ssg || 'error' in result.initiatives;
  return { status: failed ? 'partial' : 'completed', ...result };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const body = (req.body || {}) as { dryRun?: unknown; forceInitiatives?: unknown };
  try {
    const result = await runAutomation({
      dryRun: body.dryRun === true,
      forceInitiatives: body.forceInitiatives === true,
      // A request waits for its answer: keep the SSG part short; repeat to continue.
      timeBudgetMs: 60_000,
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('sync-myskillsfuture-listings error:', error);
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
