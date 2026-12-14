import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { isAssignedTrainer, isStaff } from '../../../lib/auth/courseRunAccess';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { formatClassVenue, getTenantDefaultClassVenue } from '../../../lib/class/classVenue';
import { getModeLabel } from '../../../lib/ssg/sessionEditHelpers';

/**
 * GET /api/calendar/class-info?courseRunUuid=<course_run.id>
 *
 * The Trainer and Learner Calendar popups (user requests, 2026-12-14): the course
 * and class facts, the class's trainers, its sessions, and (trainers and staff
 * only) its learners (name, enrolment ID, status, contact, email). Learners follow
 * classMemberSql, the one "who is in this class" rule; enrolment ID and phone fall
 * back to the learner's SSG enrolment record for the run, as on the Admin Calendar.
 *
 * Who may open a class:
 *   - staff: any class, everything;
 *   - a trainer assigned to it (course_run trainer columns, the course_run_trainer
 *     junction, or a per-session trainer, the same ways /api/calendar/my-events
 *     finds their classes): everything;
 *   - a learner who is a member of it (classMemberSql): the facts, the trainers'
 *     names and the sessions, never the other learners or the trainers' emails.
 * It returns no payment, grant, claim, NRIC or date-of-birth data (those stay on
 * the staff-only /api/admin/class-details).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function isSessionTrainer(userId: string, runUuid: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM course_session WHERE course_run_id::text = $2 AND deleted = false AND trainer_id::text = $1 LIMIT 1`,
    [userId, runUuid]
  );
  return (r.rowCount ?? 0) > 0;
}

async function isClassMember(userId: string, runUuid: string): Promise<boolean> {
  await ensureClassMembershipTables();
  const r = await pool.query(
    `SELECT 1 FROM enrollment e
      WHERE e.course_run_id::text = $2 AND e.user_id::text = $1 AND ${classMemberSql('e')}
      LIMIT 1`,
    [userId, runUuid]
  );
  return (r.rowCount ?? 0) > 0;
}

/** course_session.start_date is compact YYYYMMDD text. */
const compactToIso = (v: string | null): string =>
  v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : (v || '');

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const runUuid = typeof req.query.courseRunUuid === 'string' ? req.query.courseRunUuid.trim() : '';
  if (!UUID_RE.test(runUuid)) {
    return res.status(400).json({ success: false, error: 'courseRunUuid is required' });
  }

  const user = (req as AuthedApiRequest).authUser!;
  let view: 'full' | 'learner' = 'full';
  if (!isStaff(user)) {
    const asTrainer = user.roles.has('trainer')
      && ((await isAssignedTrainer(user.id, runUuid)) || (await isSessionTrainer(user.id, runUuid)));
    if (!asTrainer) {
      if (!(await isClassMember(user.id, runUuid))) {
        return res.status(403).json({ success: false, error: 'You are not a trainer or learner of this class' });
      }
      view = 'learner';
    }
  }

  try {
    const runRes = await pool.query(
      `SELECT cr.id AS course_run_uuid, cr.course_run_id, cr.class_status,
              to_char(cr.start_date, 'YYYY-MM-DD') AS start_date,
              to_char(cr.end_date, 'YYYY-MM-DD') AS end_date,
              COALESCE(NULLIF(BTRIM(cr.class_type), ''), 'Physical') AS class_type,
              cr.virtual_meeting_link, cr.assigned_trainer_name,
              cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor,
              cr.venue_unit, cr.venue_postal_code,
              c.id AS course_id, c.title AS course_title, c.course_code
         FROM course_run cr
         JOIN course c ON c.id = cr.course_id
        WHERE cr.id::text = $1`,
      [runUuid]
    );
    if (runRes.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Class not found' });
    }
    const run = runRes.rows[0];

    const trainersRes = await pool.query(
      `SELECT trainer_name, trainer_email FROM course_run_trainer
        WHERE course_run_id::text = $1 ORDER BY assigned_at ASC`,
      [runUuid]
    ).catch(() => ({ rows: [] as Array<{ trainer_name: string; trainer_email: string | null }> }));
    const trainers = trainersRes.rows.length > 0
      ? trainersRes.rows.map((t) => ({ name: t.trainer_name, email: t.trainer_email || null }))
      : (run.assigned_trainer_name ? [{ name: run.assigned_trainer_name, email: null }] : []);

    await ensureClassMembershipTables();
    const learnersRes = view === 'learner' ? { rows: [] as any[] } : await pool.query(
      `SELECT DISTINCT ON (au.id)
              au.id::text AS user_id,
              UPPER(BTRIM(COALESCE(NULLIF(e.nric, ''), lp.nric, ''))) AS nric,
              au.full_name AS learner_name,
              au.email AS learner_email,
              COALESCE(NULLIF(e.enrolment_id, ''), ser.enrolment_reference, se.enrolment_id) AS enrolment_id,
              e.enrolment_status,
              COALESCE(
                NULLIF(lp.tel, ''),
                NULLIF(CONCAT_WS(' ',
                  NULLIF(ser.raw_data #>> '{enrolment,trainee,contactNumber,countryCode}', ''),
                  NULLIF(ser.raw_data #>> '{enrolment,trainee,contactNumber,phoneNumber}', '')
                ), '')
              ) AS learner_tel
         FROM enrollment e
         JOIN app_user au ON au.id = e.user_id
         LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
         LEFT JOIN LATERAL (
           SELECT r.enrolment_reference, r.raw_data
             FROM ssg_enrolment_record r
            WHERE r.course_run_id::text = $2
              AND (
                (NULLIF(COALESCE(e.nric, lp.nric), '') IS NOT NULL AND UPPER(r.learner_nric) = UPPER(COALESCE(e.nric, lp.nric)))
                OR LOWER(r.learner_email) IN (LOWER(au.email), LOWER(COALESCE(e.email, '')))
              )
            ORDER BY (UPPER(r.learner_nric) = UPPER(COALESCE(e.nric, lp.nric, ''))) DESC, r.updated_at DESC NULLS LAST
            LIMIT 1
         ) ser ON TRUE
         LEFT JOIN LATERAL (
           SELECT x.enrolment_id
             FROM ssg_enrolments x
            WHERE x.course_run_id::text = $2
              AND NULLIF(COALESCE(e.nric, lp.nric), '') IS NOT NULL
              AND UPPER(x.trainee_nric) = UPPER(COALESCE(e.nric, lp.nric))
            ORDER BY (LOWER(x.enrolment_status) = 'confirmed') DESC, x.imported_at DESC NULLS LAST
            LIMIT 1
         ) se ON TRUE
        WHERE e.course_run_id::text = $1
          AND ${classMemberSql('e')}
        ORDER BY au.id, (NULLIF(e.enrolment_id, '') IS NOT NULL) DESC`,
      [runUuid, String(run.course_run_id)]
    );
    const learnerRows = learnersRes.rows
      .map((r) => ({
        userId: String(r.user_id || ''),
        nric: String(r.nric || ''),
        name: r.learner_name || '',
        email: r.learner_email || '',
        enrolmentId: r.enrolment_id || '',
        enrolmentStatus: r.enrolment_status || '',
        phone: r.learner_tel || '',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const learners = learnerRows.map(({ userId: _u, nric: _n, ...rest }) => rest);

    // Each session, and once it has started its attendance (user rule, 2026-12-14): per
    // learner, read-only ticks for Present, SSG e-attendance (the mark the SSG sync set,
    // marked_via 'ssg') and Manual Attendance (the learner's QR check-in or the trainer's
    // mark), and the session's Trainer check-in (the trainer signature on the check-in
    // form). A learner sees only their own row.
    const sessionsRes = await pool.query(
      `SELECT cs.id::text AS id, cs.start_date, cs.start_time, cs.end_time, cs.mode_of_training, cs.title,
              to_timestamp(cs.start_date || COALESCE(NULLIF(BTRIM(cs.start_time), ''), '00:00'), 'YYYYMMDDHH24:MI')
                <= (NOW() AT TIME ZONE 'Asia/Singapore') AS started
         FROM course_session cs
        WHERE cs.course_run_id::text = $1 AND cs.deleted = false
          AND cs.start_date IS NOT NULL AND cs.start_date <> ''
        ORDER BY cs.start_date, cs.start_time`,
      [runUuid]
    );
    const attRes = await pool.query(
      `SELECT a.session_id::text AS session_id, a.user_id::text AS user_id,
              UPPER(BTRIM(COALESCE(NULLIF(a.nric, ''), lp.nric, ''))) AS nric,
              a.is_present, a.marked_via, au.full_name
         FROM course_attendance a
         JOIN course_session s ON s.id = a.session_id
         LEFT JOIN learner_profile lp ON lp.user_id = a.user_id
         LEFT JOIN app_user au ON au.id = a.user_id
        WHERE s.course_run_id::text = $1 AND s.deleted = false`,
      [runUuid]
    );
    // Trainer check-in: the trainer signature per session (table made on first check-in).
    const trainerSigRes = await pool.query(
      `SELECT DISTINCT ON (session_id) session_id::text AS session_id, signer_name,
              to_char(signed_at AT TIME ZONE 'Asia/Singapore', 'HH24:MI') AS signed_time
         FROM course_attendance_signature
        WHERE course_run_id::text = $1 AND signer_role = 'trainer'
        ORDER BY session_id, signed_at DESC`,
      [runUuid]
    ).catch(() => ({ rows: [] as Array<{ session_id: string; signer_name: string | null; signed_time: string | null }> }));
    const trainerSig = new Map(trainerSigRes.rows.map((r) => [r.session_id, r]));

    // The people to tick: the class's learners (trainers and staff) or the caller (a learner).
    const meRes = view === 'learner' ? await pool.query(
      `SELECT au.full_name, UPPER(BTRIM(COALESCE(lp.nric, ''))) AS nric
         FROM app_user au LEFT JOIN learner_profile lp ON lp.user_id = au.id WHERE au.id::text = $1`,
      [user.id]
    ) : { rows: [] as any[] };
    const people: Array<{ userId: string; nric: string; name: string }> = view === 'learner'
      ? [{ userId: String(user.id), nric: String(meRes.rows[0]?.nric || ''), name: meRes.rows[0]?.full_name || 'You' }]
      : learnerRows.map((l) => ({ userId: l.userId, nric: l.nric, name: l.name }));
    const sameNric = (a: string, b: string) => !!a && !!b && a === b;
    const sessions = sessionsRes.rows.map((r) => {
      const sig = trainerSig.get(r.id);
      const rows = attRes.rows.filter((x) => x.session_id === r.id);
      const tick = (x: any) => ({
        present: x?.is_present === true,
        ssg: x?.is_present === true && x?.marked_via === 'ssg',
        manual: x?.is_present === true && (x?.marked_via === 'checkin' || x?.marked_via === 'trainer'),
      });
      const used = new Set<any>();
      const ticks = people.map((p) => {
        const mine = rows.filter((x) => (x.user_id && x.user_id === p.userId) || sameNric(x.nric, p.nric));
        mine.forEach((x) => used.add(x));
        const best = mine.find((x) => x.is_present) || mine[0];
        return { name: p.name, ...tick(best) };
      });
      // Present marks of people not on the learner list (walk-ins) are shown too, for staff and trainers.
      if (view !== 'learner') {
        for (const x of rows) {
          if (used.has(x) || !x.is_present) continue;
          ticks.push({ name: x.full_name || (x.nric ? `NRIC ****${String(x.nric).slice(-4)}` : 'Unknown learner'), ...tick(x) });
        }
      }
      return {
        date: compactToIso(r.start_date),
        startTime: r.start_time || '',
        endTime: r.end_time || '',
        modeOfTraining: r.mode_of_training ? getModeLabel(r.mode_of_training).replace(/^\d+\s*-\s*/, '') : '',
        title: r.title || '',
        attendance: r.started !== true ? null : {
          learners: ticks,
          trainerCheckIn: sig ? { name: sig.signer_name || '', time: sig.signed_time || '' } : null,
        },
      };
    });

    const isVirtual = /virtual/i.test(run.class_type);
    return res.status(200).json({
      success: true,
      data: {
        courseRunUuid: run.course_run_uuid,
        courseRunId: run.course_run_id,
        courseId: run.course_id,
        courseTitle: run.course_title,
        courseCode: run.course_code,
        classStatus: run.class_status,
        startDate: run.start_date,
        endDate: run.end_date,
        classType: run.class_type,
        venue: isVirtual ? 'Online' : (formatClassVenue(run, await getTenantDefaultClassVenue()) || null),
        virtualMeetingLink: run.virtual_meeting_link || null,
        // A learner sees the trainers' names only.
        trainers: view === 'learner' ? trainers.map((t) => ({ name: t.name, email: null })) : trainers,
        sessions,
        learners,
      },
    });
  } catch (error) {
    console.error('[calendar/class-info] Database error:', error);
    return res.status(500).json({ success: false, error: 'Failed to load the class' });
  }
}

export default withAuth(handler);
