import { BOOKING_TABLES_SQL, type BookingTables } from '@lib/class/upcomingClassLearners';
import { loadClassRoster } from '@lib/class/classRoster';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { classMemberSql } from '@lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';

// GET ?courseRunId=UUID
// Returns the learners in a class (rule: classMemberSql, lib/enrolment/classMembership.ts —
// a Cancelled TPGateway enrolment still counts when the learner attended or self-registered)
async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { courseRunId } = req.query;
  if (!courseRunId || typeof courseRunId !== 'string') {
    return res.status(400).json({ success: false, error: 'courseRunId is required' });
  }

  try {
    await ensureClassMembershipTables();
    const details = req.query.details === '1' && (req.authUser?.isService ||
      ['admin','trainingProvider','developer'].some(role => req.authUser?.roles.has(role)));
    const result = await pool.query(
      `SELECT
         ${details ? 'e.id AS enrollment_uuid, e.enrolment_status,' : ''}
         au.id AS user_id,
         au.full_name,
         au.email,
         au.secondary_email,
         lp.nric,
         lp.tel,
         e.course_sponsorship AS sponsorship_type,
         e.enrolment_id,
         COALESCE((SELECT sg.grant_id FROM ssg_grants sg WHERE sg.enrollment_id = e.enrolment_id ORDER BY sg.created_date DESC LIMIT 1), e.grant_id) AS grant_id,
         COALESCE((SELECT COALESCE(NULLIF(sg.approved_grant_amount, 0), sg.estimated_grant_amount) FROM ssg_grants sg WHERE sg.enrollment_id = e.enrolment_id ORDER BY sg.created_date DESC LIMIT 1), e.grant_amount::numeric) AS grant_amount,
         (SELECT sc.claim_amount FROM ssg_claims sc WHERE sc.enrollment_id = e.enrolment_id ORDER BY sc.created_date DESC LIMIT 1) AS sf_claim_amount
       FROM enrollment e
       JOIN app_user au ON au.id = e.user_id
       LEFT JOIN learner_profile lp ON lp.user_id = au.id
       WHERE e.course_run_id = $1
         AND ${classMemberSql('e')}
       ORDER BY au.full_name ASC`,
      [courseRunId]
    );
    if (details) {
      const { rows: [tables] } = await pool.query<BookingTables>(`SELECT ${BOOKING_TABLES_SQL}`);
      const roster = await loadClassRoster(pool, courseRunId, tables, result.rows);
      return res.status(200).json({ success: true, data: roster.enrolled, pending: roster.pending });
    }
    return res.status(200).json({ success: true, data: result.rows });
  } catch (error) {
    console.error('Error fetching enrollments:', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
