import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runClassTrainerSetup, type ClassTrainerSetupSummary } from '../../../lib/trainers/classTrainerSetup';

/**
 * External API: Set Up Trainers on Confirmed Classes
 *
 * SCHEDULE: hourly 7 AM – 10 PM SGT (Task Scheduler → "Set Up Trainers on Confirmed Classes",
 * tenant opt-in). Also run in the background right after a trainer is assigned.
 *
 * For every Confirmed class that has not ended, each trainer assigned on the TMS gets: their
 * TMS account on the class (created when missing; the class shows in My Classes and on My
 * Calendar), a guest place with an invitation on every Google Calendar event of the class, and
 * co-host of the class's Google Meet. A trainer who was replaced or taken off a class is
 * removed from its Google Meet co-hosts, after the new one is added. Rule: lib/trainers/classTrainerSetupRule.ts.
 *
 * POST /api/external/class-trainer-setup
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun       default true: report what would change, change nothing
 *                courseRunId  optional: one class (course_run_id or uuid)
 */

export async function runAutomation(): Promise<ClassTrainerSetupSummary> {
  const summary = await runClassTrainerSetup();
  if (summary.errors > 0) {
    throw new Error(`Set up trainers on confirmed classes: ${summary.errors} class(es) failed (${summary.calendarAdded} calendar, ${summary.cohostsAdded} co-host, ${summary.cohostsRemoved} former co-host removed, ${summary.accountsCreated} account(s) created)`);
  }
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await runClassTrainerSetup({
      dryRun,
      courseRunId: typeof input.courseRunId === 'string' && input.courseRunId.trim() ? input.courseRunId.trim() : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ class-trainer-setup error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
