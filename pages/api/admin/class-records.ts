import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { RUN_COURSE_CODE_SQL } from '@lib/courseCode';
import { classMemberSql } from '@lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '@lib/enrolment/classMembershipTables';
import { maskNricFirstDigits } from '@utils/index';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/admin/class-records?courseRunId=<class uuid>
 *
 * A class's records for back-office staff: the Completed Classes expanded row and
 * Class Detail → Class Records. Returns the trainers, every learner in the class
 * (rule: classMemberSql, lib/enrolment/classMembership.ts) with their attendance and
 * Assessment Summary Record state, and the counts behind the download buttons.
 *
 * The files themselves come from the existing endpoints:
 *   signed attendance sheet  GET /api/trainer/attendance-sheet?courseRunId=&format=pdf
 *   signed ASRs (one PDF)    GET /api/assessments/summary-record-download?courseRunId=
 *   ASR folder link          GET /api/assessments/summary-record?courseRunId=&folder=1
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const courseRunId = String(req.query.courseRunId || '').trim();
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ success: false, error: 'courseRunId must be the class UUID' });

  try {
    const runRes = await pool.query(
      `SELECT cr.id, cr.course_run_id, cr.start_date, cr.end_date, cr.class_type,
              cr.assigned_trainer_name, cr.assigned_trainer_email, cr.tpg_assigned_trainer_name,
              c.title AS course_title, c.course_code,
              ${RUN_COURSE_CODE_SQL} AS ssg_course_code
       FROM course_run cr
       LEFT JOIN course c ON c.id = cr.course_id
       WHERE cr.id = $1`,
      [courseRunId],
    );
    const run = runRes.rows[0];
    if (!run) return res.status(404).json({ success: false, error: 'Class not found' });

    await ensureClassMembershipTables();
    const [trainerRes, sessionRes, learnerRes, asrRes] = await Promise.all([
      pool.query(
        `SELECT trainer_name, trainer_email FROM course_run_trainer
         WHERE course_run_id = $1 ORDER BY assigned_at ASC`,
        [courseRunId],
      ).catch(() => ({ rows: [] as { trainer_name: string; trainer_email: string | null }[] })),
      pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE EXISTS (
                  SELECT 1 FROM course_attendance a WHERE a.session_id = s.id AND a.is_present
                ))::int AS with_attendance
         FROM course_session s WHERE s.course_run_id = $1`,
        [courseRunId],
      ),
      pool.query(
        `SELECT e.id AS enrollment_id, e.user_id,
                COALESCE(NULLIF(BTRIM(u.full_name), ''), e.nric, 'Unknown') AS name,
                COALESCE(u.email, e.email) AS email,
                e.nric, e.enrolment_id, e.enrolment_status, e.assessment_status, e.course_sponsorship,
                (SELECT COUNT(DISTINCT s.id)::int
                   FROM course_attendance a
                   JOIN course_session s ON s.id = a.session_id
                  WHERE s.course_run_id = e.course_run_id AND a.is_present
                    AND (a.user_id = e.user_id OR (e.nric IS NOT NULL AND upper(a.nric) = upper(e.nric)))
                ) AS sessions_present
         FROM enrollment e
         LEFT JOIN app_user u ON u.id = e.user_id
         WHERE e.course_run_id = $1 AND ${classMemberSql('e')}
         ORDER BY lower(COALESCE(NULLIF(BTRIM(u.full_name), ''), e.nric, ''))`,
        [courseRunId],
      ),
      pool.query(
        `SELECT learner_user_id, learner_signed_at IS NOT NULL AS learner_signed,
                trainer_signed_at IS NOT NULL AS trainer_signed, file_url
         FROM assessment_summary_record WHERE course_run_id = $1`,
        [courseRunId],
      ).catch(() => ({ rows: [] as { learner_user_id: string; learner_signed: boolean; trainer_signed: boolean; file_url: string | null }[] })),
    ]);

    // Trainers: the course_run_trainer junction is canonical; the legacy scalar and the
    // TPGateway trainer fill in when the junction is empty or names someone else.
    const trainers: { name: string; email: string | null; source: 'Local' | 'TPG' }[] = [];
    const seen = new Set<string>();
    const addTrainer = (name: string | null, email: string | null, source: 'Local' | 'TPG') => {
      const n = (name || '').trim();
      if (!n || seen.has(n.toLowerCase())) return;
      seen.add(n.toLowerCase());
      trainers.push({ name: n, email: email || null, source });
    };
    trainerRes.rows.forEach(t => addTrainer(t.trainer_name, t.trainer_email, 'Local'));
    if (!trainerRes.rows.length) addTrainer(run.assigned_trainer_name, run.assigned_trainer_email, 'Local');
    addTrainer(run.tpg_assigned_trainer_name, null, 'TPG');

    const asrByUser = new Map(asrRes.rows.map(r => [String(r.learner_user_id), r]));

    // One learner often has two enrolment rows in a run: a manual LMS signup (no NRIC)
    // and the SSG-synced one. Rows sharing a name whose NRICs don't disagree are one
    // learner, as on the grading roster (pages/api/trainer/class-students.ts).
    const normName = (v: string) => v.trim().toUpperCase().replace(/\s+/g, ' ');
    const normNric = (v: string | null) => (v ? v.trim().toUpperCase() : '');
    const groups = new Map<string, any[]>();
    for (const row of learnerRes.rows) {
      const key = row.user_id ? normName(row.name) : `enrolment:${row.enrollment_id}`;
      const nric = normNric(row.nric);
      const group = groups.get(key);
      const conflict = group?.some(g => nric && normNric(g.nric) && normNric(g.nric) !== nric);
      if (group && !conflict) group.push(row);
      else groups.set(conflict ? `${key}|${nric}` : key, [row]);
    }

    const learners = Array.from(groups.values()).map(group => {
      // The SSG row is primary: it carries the NRIC and the TPGateway status.
      const ordered = [...group].sort((a, b) => Number(!!b.enrolment_id) - Number(!!a.enrolment_id));
      const primary = ordered[0];
      const asrs = ordered.map(r => (r.user_id ? asrByUser.get(String(r.user_id)) : undefined)).filter(Boolean) as any[];
      const competent = ordered.find(r => ['competent', 'passed'].includes(String(r.assessment_status || '').toLowerCase()));
      return {
        enrollmentId: primary.enrollment_id,
        userId: primary.user_id,
        name: primary.name,
        email: primary.email || ordered.find(r => r.email)?.email || null,
        nric: maskNricFirstDigits(primary.nric || ordered.find(r => r.nric)?.nric || null),
        enrolmentStatus: primary.enrolment_status,
        assessmentStatus: (competent || primary).assessment_status,
        sponsorship: primary.course_sponsorship,
        sessionsPresent: Math.max(...ordered.map(r => r.sessions_present || 0)),
        asr: {
          learnerSigned: asrs.some(a => a.learner_signed === true),
          trainerSigned: asrs.some(a => a.trainer_signed === true),
          fileUrl: asrs.find(a => a.file_url)?.file_url || null,
        },
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        courseRun: {
          id: run.id,
          courseRunId: run.course_run_id,
          courseTitle: run.course_title,
          courseCode: run.course_code,
          // The code the run is published under on SSG (what the SSG attendance API takes)
          ssgCourseCode: run.ssg_course_code || run.course_code,
          startDate: run.start_date,
          endDate: run.end_date,
          classType: run.class_type,
        },
        trainers,
        sessions: { total: sessionRes.rows[0]?.total || 0, withAttendance: sessionRes.rows[0]?.with_attendance || 0 },
        learners,
        asr: {
          learnerSigned: learners.filter(l => l.asr.learnerSigned).length,
          trainerSigned: learners.filter(l => l.asr.trainerSigned).length,
          total: learners.length,
        },
      },
    });
  } catch (error: any) {
    console.error('[class-records] failed:', error?.message);
    return res.status(500).json({ success: false, error: 'Could not load the class records' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
