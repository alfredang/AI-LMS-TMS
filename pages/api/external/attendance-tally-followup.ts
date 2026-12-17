import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runAttendanceTallyFollowup, type AttendanceTallySummary } from '../../../lib/attendance/attendanceTallyFollowup';

/**
 * External API: Attendance tally follow-up (user rule, 2026-12-17).
 *
 * SCHEDULE: daily 11 AM SGT (Scheduler → "Attendance Tally Follow-up", tenant opt-in). For each funded
 * class with a session started today, compares SSG enrolment, SSG e-attendance and manual attendance;
 * when they differ, emails the class trainer(s), Cc the Operations team. Rule: lib/attendance/attendanceTallyRule.ts.
 *
 * POST /api/external/attendance-tally-followup
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun       default true: report the figures, send nothing
 *                courseRunId  optional: one class only
 *                previewTo    optional: send to this address only (with dryRun false)
 */

export async function runAutomation(): Promise<AttendanceTallySummary & { success: boolean }> {
  return { success: true, ...(await runAttendanceTallyFollowup({ dryRun: false })) };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  try {
    const summary = await runAttendanceTallyFollowup({ dryRun, courseRunId: text(input.courseRunId), previewTo: text(input.previewTo) });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ attendance-tally-followup error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
