import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { trainingHoursClassSql } from '../../../lib/trainer/trainingHoursRule';

/**
 * GET /api/courses/trainer-hours?trainerId=xxx&startDate=2026-01-01&endDate=2026-12-31
 *
 * Returns the completed classes a trainer taught within a date range, with
 * training and assessment hours for cumulative tracking. Only classes that really
 * ran count: not cancelled, with enrolled learners and real e-attendance
 * (`trainingHoursClassSql`, lib/trainer/trainingHoursRule.ts).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { trainerId, startDate, endDate } = req.query;

  if (!trainerId) {
    return res.status(400).json({ success: false, error: 'trainerId is required' });
  }

  try {
    const fromDate = (startDate as string) || '2026-01-01';
    const toDate = (endDate as string) || new Date().toISOString().slice(0, 10);

    await ensureClassMembershipTables();
    const result = await pool.query(
      `SELECT
          c.id AS course_id,
          c.title AS course_title,
          -- current code in force (renewal issues a new code for the same course)
          COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
          c.course_code AS original_course_code,
          c.new_course_code,
          c.course_type,
          c.training_hours,
          c.assessment_hours,
          cr.id AS course_run_id,
          cr.course_run_id AS course_run_code,
          cr.start_date,
          cr.end_date,
          -- pax: distinct learners with real e-attendance (marked present in a live session)
          (SELECT COUNT(DISTINCT COALESCE(a.user_id::text, UPPER(a.nric)))
             FROM course_attendance a
             JOIN course_session s ON s.id = a.session_id
            WHERE s.course_run_id = cr.id AND NOT COALESCE(s.deleted, false) AND a.is_present
          ) AS pax,
          -- duration: class days on the session schedule, else the date span
          COALESCE(
            NULLIF((SELECT COUNT(DISTINCT s.start_date) FROM course_session s
                     WHERE s.course_run_id = cr.id AND NOT COALESCE(s.deleted, false)
                       AND s.start_date IS NOT NULL AND s.start_date <> ''), 0),
            (cr.end_date::date - cr.start_date::date) + 1
          ) AS duration_days
       FROM course_run cr
       JOIN course c ON cr.course_id = c.id
       WHERE (
         cr.assigned_trainer_id = $1
         OR EXISTS (
           SELECT 1 FROM course_run_trainer crt
           WHERE crt.course_run_id = cr.id AND crt.trainer_id = $1
         )
       )
       AND ${trainingHoursClassSql('cr')}
       AND cr.start_date >= $2::date
       AND cr.end_date <= $3::date
       ORDER BY cr.end_date DESC, cr.start_date DESC`,
      [trainerId, fromDate, toDate]
    );

    const courses = result.rows.map((row: any) => ({
      id: row.course_id,
      title: row.course_title,
      courseCode: row.course_code,
      originalCourseCode: row.original_course_code || '',
      newCourseCode: row.new_course_code || '',
      currentCourseCode: row.course_code || '',
      courseType: row.course_type,
      trainingHours: Number(row.training_hours) || 0,
      assessmentHours: Number(row.assessment_hours) || 0,
      courseRunId: row.course_run_id,
      courseRunCode: row.course_run_code,
      startDate: row.start_date,
      endDate: row.end_date,
      pax: Number(row.pax) || 0,
      durationDays: Number(row.duration_days) || 0,
    }));

    const totalTrainingHours = courses.reduce((sum: number, c: any) => sum + c.trainingHours, 0);
    const totalAssessmentHours = courses.reduce((sum: number, c: any) => sum + c.assessmentHours, 0);

    return res.status(200).json({
      success: true,
      data: courses,
      summary: {
        totalCourses: courses.length,
        totalTrainingHours,
        totalAssessmentHours,
        totalHours: totalTrainingHours + totalAssessmentHours,
        totalPax: courses.reduce((sum: number, c: any) => sum + c.pax, 0),
      },
    });
  } catch (error) {
    console.error('Error fetching trainer hours:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

export default withAuth(handler);
