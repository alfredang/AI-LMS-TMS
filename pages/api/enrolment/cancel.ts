import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { cancelEnrolmentWithCleanup } from '../../../lib/enrolment/cancelEnrolmentWithCleanup';

/**
 * POST /api/enrolment/cancel
 * Cancel an enrolment on TPGateway and follow it through the TMS (enrolment, invoices, calendar).
 * Body: { enrolmentId, courseRunId?, allowAttended? }
 *
 * A learner marked present in the class is not cancelled (409, code LEARNER_ATTENDED) unless
 * `allowAttended: true` is sent: lib/enrolment/attendedCancelRule.ts. The work, and the guard
 * (guardAttendedLearner), are in lib/enrolment/cancelEnrolmentWithCleanup.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { enrolmentId, courseRunId, allowAttended } = req.body || {};
  if (!enrolmentId) {
    return res.status(400).json({ success: false, error: 'enrolmentId is required' });
  }

  const result = await cancelEnrolmentWithCleanup({
    enrolmentId: String(enrolmentId),
    courseRunId: courseRunId ? String(courseRunId) : null,
    allowAttended: allowAttended === true,
    ssgApp: (req.headers['x-ssg-app'] as string) || null,
  });
  return res.status(result.status).json(result.body);
}

// Staff only: it cancels a learner's enrolment on TPGateway and removes invoices.
export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'finance'] });
