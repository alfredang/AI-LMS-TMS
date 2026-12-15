import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runTrainerGapReminder, type TrainerGapReminderSummary } from '../../../lib/trainers/trainerGapReminder';

/**
 * External API: Daily Trainer Reminder (classes with no trainer + trainer clashes)
 *
 * SCHEDULE: Monday to Friday 9:30 AM SGT (Task Scheduler → "Daily Trainer Reminder", tenant
 * opt-in). Emails the job's Recipients (first = To, others = Cc) the classes with learners and
 * no trainer, and the trainers on two classes at the same time, in the coming days. Reports
 * only; changes nothing. Rule: lib/trainers/trainerGapReminderRule.ts.
 *
 * POST /api/external/trainer-gap-reminder
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun     default true: list what would be sent, send nothing
 *                days       optional: days ahead (default: the job's setting, 14)
 *                previewTo  optional: send to this address only (with dryRun false)
 */

export async function runAutomation(): Promise<TrainerGapReminderSummary> {
  return runTrainerGapReminder();
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  const days = Number(input.days);
  try {
    const summary = await runTrainerGapReminder({
      dryRun,
      days: Number.isInteger(days) && days > 0 ? days : undefined,
      previewTo: typeof input.previewTo === 'string' && input.previewTo.trim() ? input.previewTo.trim() : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ trainer-gap-reminder error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
