import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runLearnerCancellations, type LearnerCancellationSummary } from '../../../lib/enrolment/learnerCancellation';

/**
 * External API: Learner Cancellation Agentic Flow
 *
 * SCHEDULE: every 15 minutes, 7 AM to 9:45 PM SGT (Scheduler, tenant opt-in).
 *
 * A class or enrolment cancelled in the TMS or on TPGateway: calendars, SkillsFuture Credit claim and
 * invoices are cleaned up and the learner is emailed an apology, what was cancelled, other dates and the
 * course link. Rule: lib/enrolment/learnerCancellationRule.ts.
 *
 * POST /api/external/learner-cancellation
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body: dryRun  default TRUE: lists who is found and the dates that would be suggested; cancels and sends
 *               nothing. Only dryRun:false runs the flow.
 */
export async function runAutomation(): Promise<LearnerCancellationSummary> {
  const summary = await runLearnerCancellations({ dryRun: false });
  if (summary.errors.length) throw new Error(`Learner cancellation: ${summary.errors.length} problem(s), ${summary.sent} emailed. ${summary.errors.join('; ')}`);
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false');
  try {
    return res.status(200).json({ success: true, ...(await runLearnerCancellations({ dryRun })) });
  } catch (err) {
    console.error('learner-cancellation error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
