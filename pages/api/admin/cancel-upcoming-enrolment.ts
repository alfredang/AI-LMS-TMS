import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import type { AuthedApiRequest } from '@lib/auth/withAuth';
import { cancelActor } from '../../../lib/enrolment/enrolmentCancellation';
import { cancelUpcomingEnrolment } from '../../../lib/enrolment/cancelUpcomingEnrolment';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/admin/cancel-upcoming-enrolment { enrollmentId, allowAttended? }
 * The Cancel button on Admin → Upcoming Enrolment: lib/enrolment/cancelUpcomingEnrolment.ts.
 * 409 codes: NOT_UPCOMING (the class has started, or already cancelled), LEARNER_ATTENDED (send
 * allowAttended: true after a separate confirmation), COMPANY_APPLICATION (cancel `applicationId`
 * through /api/admin/ca-delete), DIRECT_APPLICATION. Finance is emailed once per learner, Cc Operations.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const { enrollmentId, allowAttended } = req.body || {};
  if (!UUID.test(String(enrollmentId || ''))) return res.status(400).json({ success: false, error: 'enrollmentId is required' });
  try {
    const result = await cancelUpcomingEnrolment({
      enrollmentId: String(enrollmentId), allowAttended: allowAttended === true, cancelledBy: await cancelActor((req as AuthedApiRequest).authUser),
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[cancel-upcoming-enrolment]', error);
    return res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
