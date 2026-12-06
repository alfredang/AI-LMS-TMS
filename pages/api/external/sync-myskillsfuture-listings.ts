import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { refreshMsfListings } from '@lib/ssg/myskillsfutureListing';

/**
 * POST /api/external/sync-myskillsfuture-listings  (x-api-key)
 * Body (all optional): { dryRun?: boolean, courseCodes?: string[], maxAgeHours?: number }
 *
 * Refreshes the cached MySkillsFuture listing (funding tags, PSEA / Free AI Sub
 * tags, applicable runs) of every WSQ / CASL / IBF course for Browse Courses.
 * Daily job `sync_myskillsfuture_listings`; reads public pages only.
 */
export async function runAutomation(options: Parameters<typeof refreshMsfListings>[0] = {}) {
  const result = await refreshMsfListings({ timeBudgetMs: 8 * 60_000, ...options });
  return { status: result.remaining === 0 ? 'completed' : 'partial', ...result };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const body = (req.body || {}) as { dryRun?: unknown; courseCodes?: unknown; maxAgeHours?: unknown };
  const courseCodes = Array.isArray(body.courseCodes)
    ? body.courseCodes.filter((c): c is string => typeof c === 'string' && /^TGS-\d+$/.test(c)).slice(0, 50)
    : undefined;
  const maxAgeHours = typeof body.maxAgeHours === 'number' && body.maxAgeHours >= 0 ? body.maxAgeHours : undefined;
  try {
    const result = await runAutomation({
      dryRun: body.dryRun === true,
      courseCodes,
      maxAgeHours,
      // A request waits for its answer: keep it short; the daily job does the rest.
      timeBudgetMs: 60_000,
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('sync-myskillsfuture-listings error:', error);
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
