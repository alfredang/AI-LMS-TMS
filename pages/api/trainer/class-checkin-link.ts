import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getClassCheckinToken, loadCheckinContext } from '../../../lib/attendance/checkin';
import { CHECKIN_HOURS_TEXT } from '../../../lib/attendance/sessionLabel';
import { trainerTicketFor } from '../../../lib/attendance/trainerTicket';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET ?courseRunId=<course_run.id> → { path: '/checkin/<class token>', session, firstSession, hours }
 * The class-wide Manual Attendance QR (E-Attendance page, top card, beside the SSG QR): one QR
 * for the whole class; the clock picks the session a learner is checked into. `session` is the
 * session open right now (null outside the check-in hours). Only the class's assigned trainers
 * and staff may fetch it. The token stays the same, so a printed or projected QR keeps working.
 * ?as=trainer (Trainer Check In QR) adds `trainerTicket` when the caller is one of the class's
 * trainers: their phone's form then opens filled in with their name and email.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const courseRunId = String(req.query.courseRunId || '').trim();
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ success: false, error: 'courseRunId is required' });
  if (!(await requireCourseRunTrainer((req as AuthedApiRequest).authUser!, res, courseRunId))) return;
  try {
    const token = await getClassCheckinToken(courseRunId);
    if (!token) return res.status(404).json({ success: false, error: 'Class not found' });
    const ctx = await loadCheckinContext(token);
    return res.status(200).json({
      success: true,
      path: `/checkin/${token}`,
      session: ctx && ctx.status !== 'no_session' ? ctx.sessionLabel : null,
      firstSession: !!ctx?.firstSession,
      hours: CHECKIN_HOURS_TEXT,
      trainerTicket: req.query.as === 'trainer' ? await trainerTicketFor((req as AuthedApiRequest).authUser?.id, courseRunId) : undefined,
    });
  } catch (err: any) {
    console.error('[class-checkin-link] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not create the check-in link' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
