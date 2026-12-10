import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { autoMergeDuplicateLearners, type AutoMergeSummary } from '../../../lib/account/autoMergeDuplicateLearners';

/**
 * External API: Merge Duplicate Learner Accounts
 *
 * SCHEDULE: hourly (Task Scheduler → "Merge Duplicate Learner Accounts"), tenant opt-in.
 *
 * In every class running now (or starting tomorrow, or ended in the last 14 days), a learner's
 * second account (a check-in, Course Feedback or self-registration with another email) is merged
 * into the account to keep, normally the SSG-enrolled one. Rules: lib/account/samePersonRule.ts,
 * lib/account/mergeAccounts.ts.
 *
 * POST /api/external/auto-merge-duplicate-learners
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query (optional):
 *   dryRun       true: report what would be merged, change nothing
 *   courseRunId  one class only (course run UUID)
 */

export async function runAutomation(): Promise<AutoMergeSummary> {
  const summary = await autoMergeDuplicateLearners();
  if (summary.errors.length > 0) {
    throw new Error(`Merge duplicate learners: ${summary.errors.length} class(es) failed (${summary.merged.length} merged, ${summary.refused.length} left for a person)`);
  }
  return summary;
}

const isTrue = (v: unknown) => v === true || v === 'true' || v === '1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const courseRunUuid = typeof input.courseRunId === 'string' ? input.courseRunId : null;
  if (courseRunUuid && !UUID.test(courseRunUuid)) {
    return res.status(400).json({ success: false, error: 'courseRunId must be the class UUID' });
  }
  try {
    const summary = await autoMergeDuplicateLearners({ dryRun: isTrue(input.dryRun), courseRunUuid });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ auto-merge-duplicate-learners error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
