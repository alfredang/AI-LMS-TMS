import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import pool from '@lib/db';
import { isUuid } from '@lib/calendar/myEventsQuery';
import { loadBasicLmsClass } from '@lib/calendar/basicCalendarRuntime';
import { ensureClassCalendarEvent, storeClassMeetIfMissing, syncClassAttendees, syncExistingCalendarCourseInfo } from '@lib/calendar/ensureClassCalendarEvent';
import { patchRunAttendee } from '@lib/calendar/runAttendees';
import { moveLearnerCalendar } from '@lib/calendar/moveLearnerCalendar';
import { MoveConflict, moveClassLearner } from '@lib/class/moveClassLearner';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';
import { guardAttendedLearner } from '@lib/enrolment/attendedCancelGuard';
import { repointEnrolmentReference } from '@lib/ssg/mutateEnrolmentForLearner';
import { inviteTrainerForClassSoon } from '@lib/trainers/trainerInvitationTrigger';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { from, to, moveKey } = req.body || {};
  if (typeof from !== 'string' || typeof to !== 'string' || !isUuid(from) || !isUuid(to) ||
      from === to || typeof moveKey !== 'string' || !moveKey || req.body.confirm !== true) {
    return res.status(400).json({ error: 'Choose a learner and a different run, then confirm the move.' });
  }
  try {
    await ensureClassMembershipTables();
    const move = await moveClassLearner(pool, from, to, moveKey, {
      attended: async (run, row) => (await guardAttendedLearner({ run, userId: row.user_id, email: row.email,
        nric: row.nric, enrolmentRef: row.enrolment_id }, { what: 'remove' })).blocked,
      repoint: repointEnrolmentReference,
    });
    inviteTrainerForClassSoon(to, 'learner moved by staff');
    const warnings = await moveLearnerCalendar(move, {
      load: loadBasicLmsClass, ensure: ensureClassCalendarEvent, store: storeClassMeetIfMissing,
      guests: syncClassAttendees, refresh: syncExistingCalendarCourseInfo, patch: patchRunAttendee,
    });
    return res.status(200).json({ success: true, warnings });
  } catch (error) {
    if (error instanceof MoveConflict) return res.status(409).json({ error: error.message });
    console.error('[move-class-learner]', error);
    return res.status(500).json({ error: 'Unable to confirm the move. Refresh both runs before retrying.' });
  }
}
export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
