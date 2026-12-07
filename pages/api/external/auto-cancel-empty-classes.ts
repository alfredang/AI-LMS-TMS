import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { autoCancelEmptyClasses, type AutoCancelSummary } from '../../../lib/class/autoCancelEmptyClasses';

/**
 * External API: Cancel Classes With No Learners
 *
 * SCHEDULE: hourly 7 AM – 9 PM SGT (Task Scheduler → "Cancel Classes With No Learners").
 *
 * On its start date, a class nobody is in (no enrolment, self-registration,
 * attendance or SSG enrolment) is set to Cancelled and its calendar events are
 * removed. A class the job cancelled goes back to its previous status when a
 * learner joins later. Rule: lib/class/emptyClassRule.ts.
 *
 * POST /api/external/auto-cancel-empty-classes
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query (optional): dryRun  true: report what would change, change nothing
 */

export async function runAutomation(): Promise<AutoCancelSummary> {
  const summary = await autoCancelEmptyClasses();
  if (summary.errors.length > 0) {
    throw new Error(`Cancel classes with no learners: ${summary.errors.length} class(es) failed (${summary.cancelled.length} cancelled, ${summary.reinstated.length} reinstated)`);
  }
  return summary;
}

const isTrue = (v: unknown) => v === true || v === 'true' || v === '1';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  try {
    const summary = await autoCancelEmptyClasses({ dryRun: isTrue(input.dryRun) });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ auto-cancel-empty-classes error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
