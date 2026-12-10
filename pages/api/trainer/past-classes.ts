import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireSelfTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';
import { classMemberSql } from '@lib/enrolment/classMembership';
import { runHasEnrolmentsSql } from '@lib/class/confirmedClassRule';
import { RUN_COURSE_CODE_SQL } from '@lib/courseCode';

// GET /api/trainer/past-classes?email=
// The trainer's completed classes for Past Attendance, latest first: ended before
// today (SGT), not Cancelled or deleted, with at least one class member (the
// past-class half of trainerClassVisibleSql). `pax` counts the class members
// (classMemberSql); `course_code` is the code the class ran under.

async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'GET') {
        return res.status(405).json({ message: 'Method Not Allowed' });
    }

    const { email } = req.query;

    if (!email || typeof email !== 'string') {
        return res.status(400).json({ message: 'Trainer email is required' });
    }

    // A trainer may only list their own assigned classes.
    if (!(await requireSelfTrainer((req as AuthedApiRequest).authUser!, res, { email }))) return;

    try {
        await ensureClassMembershipTables();
        const query = `
            WITH me AS (
                SELECT au.id, au.email, au.secondary_email, au.additional_emails
                FROM app_user au
                WHERE LOWER(TRIM($2)) IN (
                    SELECT LOWER(TRIM(e))
                    FROM unnest(ARRAY[au.email, au.secondary_email] || COALESCE(au.additional_emails, '{}')) AS e
                    WHERE e IS NOT NULL
                )
            ),
            my_emails AS (
                SELECT LOWER(TRIM(e)) AS email
                FROM me, unnest(ARRAY[me.email, me.secondary_email] || COALESCE(me.additional_emails, '{}')) AS e
                WHERE e IS NOT NULL AND TRIM(e) <> ''
            )
            SELECT
                c.id as course_id,
                c.title as course_title,
                ${RUN_COURSE_CODE_SQL} as course_code,
                cr.id as run_id,
                cr.course_run_id as run_code,
                cr.start_date,
                cr.end_date,
                cr.class_status,
                cr.class_type,
                cr.assigned_trainer_name,
                (SELECT COUNT(DISTINCT COALESCE(pe.user_id::text, pe.id::text))::int
                   FROM enrollment pe
                  WHERE pe.course_run_id = cr.id AND ${classMemberSql('pe')}) AS pax
            FROM course_run cr
            JOIN course c ON cr.course_id = c.id
            WHERE (
                cr.assigned_trainer_email ILIKE $1
                OR cr.tpg_assigned_trainer_email ILIKE $1
                OR EXISTS (
                    SELECT 1 FROM course_run_trainer crt
                    WHERE crt.course_run_id = cr.id AND crt.trainer_email ILIKE $1
                )
                -- The run may be assigned by trainer id, or under the trainer's
                -- secondary/additional email rather than their login email.
                OR cr.assigned_trainer_id IN (SELECT id FROM me)
                OR cr.tpg_assigned_trainer_id IN (SELECT id FROM me)
                OR LOWER(TRIM(cr.assigned_trainer_email)) IN (SELECT email FROM my_emails)
                OR LOWER(TRIM(cr.tpg_assigned_trainer_email)) IN (SELECT email FROM my_emails)
                OR EXISTS (
                    SELECT 1 FROM course_run_trainer crt
                    WHERE crt.course_run_id = cr.id
                      AND (crt.trainer_id IN (SELECT id FROM me)
                           OR LOWER(TRIM(crt.trainer_email)) IN (SELECT email FROM my_emails))
                )
            )
              AND cr.end_date IS NOT NULL
              AND cr.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date
              AND COALESCE(cr.is_deleted, false) = false
              AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
              AND ${runHasEnrolmentsSql('cr')}
            ORDER BY cr.end_date DESC, cr.start_date DESC, cr.course_run_id DESC
        `;

        const values = [`%${email.trim()}%`, email];
        const result = await pool.query(query, values);

        return res.status(200).json(result.rows);
    } catch (error: any) {
        console.error('Error fetching past trainer classes:', error);
        return res.status(500).json({ message: 'Internal server error', error: error.message });
    }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
