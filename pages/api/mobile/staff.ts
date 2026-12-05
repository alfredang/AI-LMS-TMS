import type { NextApiResponse } from 'next';
import { withAuth, AuthedApiRequest } from '../../../lib/auth/withAuth';
import pool from '../../../lib/db';
import { VENUE_COLUMNS, providerAddress, withVenue } from '../../../lib/mobile/venue';
import { normalizeSgPhone } from '../../../lib/trainerWhatsapp';
import { labelSessions, sgtNow } from '../../../lib/attendance/sessionLabel';

// Staff views for the TIA TMS apps (read-only).
//   GET ?view=today                                   admin: confirmed classes with a session today
//                                                     (Singapore date), learners and a trainer
//   GET ?view=upcoming&days=14                        admin: confirmed or pending classes starting in
//                                                     the next days (1–31, default 14) with learners
//   GET ?view=past&q=&offset=                         admin: confirmed classes that have ended, with
//                                                     learners and a trainer, newest first, 30 a page;
//                                                     q searches course, code, run ID, trainer, learner
//   GET ?view=class&id=<course run uuid>              admin: one class with its learners, sessions
//                                                     and each learner's attendance
//   GET ?view=classes&from=YYYY-MM-DD&to=YYYY-MM-DD   admin: every class run overlapping the dates
//                                                     (the admin calendar)
//   GET ?view=courses                                 admin / developer: the course catalogue
//   GET ?view=runs&courseId=<id>                      admin: every run of one course (newest
//                                                     first) with its status and trainers
//   GET ?view=trainers                                admin: trainers with a WhatsApp number, so
//                                                     the admin can message one about a class
// Every class row carries sessionDays (YYYY-MM-DD), sessions and sessionsTaken (sessions with
// attendance recorded). Writes (class status, trainer assignment, attendance) stay on the
// website, where SSG is updated. NRICs never leave the server.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_ENROLMENT = `lower(coalesce(e.enrolment_status,'')) NOT IN ('admin removed','cancelled','canceled','withdrawn')`;
const PAGE = 30;

/** "20261205" or "2026-12-05" → "2026-12-05"; anything else → NULL. */
const SESSION_DAY = `CASE WHEN replace(cs.start_date,'-','') ~ '^\\d{8}$'
  THEN substr(replace(cs.start_date,'-',''),1,4)||'-'||substr(replace(cs.start_date,'-',''),5,2)||'-'||substr(replace(cs.start_date,'-',''),7,2) END`;

/**
 * Class rows for the app, one per course run matched by `where` (on course_run cr / course c).
 * `filter` applies to the finished row (alias r: r.learners, r.trainers, r."sessionDays", …).
 * Learners, trainers and sessions are aggregated once per query, not once per run.
 */
function classQuery(where: string, filter = 'true', tail = 'ORDER BY r."startDate", r.title LIMIT 1500') {
  return `
    WITH enr AS (
      SELECT e.course_run_id, count(*)::int AS n FROM enrollment e WHERE ${ACTIVE_ENROLMENT} GROUP BY 1
    ), crt AS (
      SELECT course_run_id, array_agg(DISTINCT trainer_name ORDER BY trainer_name) AS names
        FROM course_run_trainer WHERE nullif(btrim(trainer_name),'') IS NOT NULL GROUP BY 1
    ), ses AS (
      SELECT x.course_run_id,
             coalesce(array_agg(DISTINCT x.d ORDER BY x.d) FILTER (WHERE x.d IS NOT NULL), ARRAY[]::text[]) AS days,
             count(*)::int AS n, (count(*) FILTER (WHERE x.taken))::int AS taken
        FROM (SELECT cs.course_run_id, ${SESSION_DAY} AS d,
                     (coalesce(cs.attendance_taken,false) OR EXISTS (SELECT 1 FROM course_attendance ca WHERE ca.session_id = cs.id)) AS taken
                FROM course_session cs WHERE NOT coalesce(cs.deleted,false)) x
       GROUP BY 1
    ), r AS (
      SELECT cr.id::text, cr.course_run_id AS "runCode", c.title,
             coalesce(nullif(c.new_course_code,''), c.course_code) AS code,
             cr.start_date::text AS "startDate", cr.end_date::text AS "endDate",
             cr.class_type AS format, cr.class_status::text AS "classStatus",
             (cr.virtual_meeting_link IS NOT NULL AND cr.virtual_meeting_link <> '') AS "hasMeetingLink",
             coalesce(
               crt.names,
               CASE WHEN nullif(cr.assigned_trainer_name,'') IS NOT NULL THEN ARRAY[cr.assigned_trainer_name] END,
               CASE WHEN nullif(cr.tpg_assigned_trainer_name,'') IS NOT NULL THEN ARRAY[cr.tpg_assigned_trainer_name] END,
               ARRAY[]::text[]
             ) AS trainers,
             coalesce(enr.n, 0) AS learners,
             coalesce(ses.days, ARRAY[]::text[]) AS "sessionDays",
             coalesce(ses.n, 0) AS sessions, coalesce(ses.taken, 0) AS "sessionsTaken",
             ${VENUE_COLUMNS}
        FROM course_run cr JOIN course c ON c.id = cr.course_id
        LEFT JOIN enr ON enr.course_run_id = cr.id
        LEFT JOIN crt ON crt.course_run_id = cr.id
        LEFT JOIN ses ON ses.course_run_id = cr.id
       WHERE NOT coalesce(cr.is_deleted,false) AND (${where})
    )
    SELECT * FROM r WHERE ${filter} ${tail}`;
}

const CONFIRMED = `lower(coalesce(cr.class_status::text,'')) = 'confirmed'`;
const STAFFED = `r.learners > 0 AND cardinality(r.trainers) > 0`;

export default withAuth(async (req: AuthedApiRequest, res: NextApiResponse) => {
  const user = req.authUser!;
  if (req.method !== 'GET') return res.status(405).end();
  if (user.isService) return res.status(403).end();
  const isAdmin = user.roles.has('admin');
  const isDeveloper = user.roles.has('developer');
  const view = String(req.query.view || '');
  const today = sgtNow().date;
  const rows = async (sql: string, params: unknown[]) => withVenue((await pool.query(sql, params)).rows, await providerAddress());

  try {
    if (view === 'today') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      // A class is on today when it has a session today; a run with no sessions on record
      // falls back to its start and end dates.
      const classes = await rows(classQuery(
        `${CONFIRMED} AND cr.start_date <= $1::date AND coalesce(cr.end_date, cr.start_date) >= $1::date`,
        `${STAFFED} AND ($1::text = ANY(r."sessionDays") OR cardinality(r."sessionDays") = 0)`
      ), [today]);
      return res.json({ today, classes });
    }

    if (view === 'upcoming') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const days = Math.min(31, Math.max(1, parseInt(String(req.query.days || '14'), 10) || 14));
      const classes = await rows(classQuery(
        `cr.start_date > $1::date AND cr.start_date <= $1::date + $2::int
           AND lower(coalesce(cr.class_status::text,'')) NOT LIKE 'cancel%'`,
        `r.learners > 0`
      ), [today, days]);
      return res.json({ today, days, classes });
    }

    if (view === 'past') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const q = String(req.query.q || '').trim().slice(0, 80);
      const offset = Math.max(0, Math.min(5000, parseInt(String(req.query.offset || '0'), 10) || 0));
      const like = `%${q.replace(/[\\%_]/g, m => '\\' + m)}%`;
      const search = q
        ? `AND (r.title ILIKE $2 OR coalesce(r.code,'') ILIKE $2 OR coalesce(r."runCode",'') ILIKE $2
                OR array_to_string(r.trainers, ' ') ILIKE $2
                OR r.id IN (SELECT e.course_run_id::text FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
                             WHERE ${ACTIVE_ENROLMENT} AND (u.full_name ILIKE $2 OR coalesce(e.email, u.email) ILIKE $2)))`
        : `AND $2::text IS NOT NULL`;
      const found = await rows(classQuery(
        `${CONFIRMED} AND coalesce(cr.end_date, cr.start_date) < $1::date`,
        `${STAFFED} ${search}`,
        `ORDER BY coalesce(r."endDate", r."startDate") DESC, r."runCode" DESC LIMIT ${PAGE + 1} OFFSET ${offset}`
      ), [today, like]);
      return res.json({ classes: found.slice(0, PAGE), nextOffset: found.length > PAGE ? offset + PAGE : null });
    }

    if (view === 'class') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const id = String(req.query.id || '');
      if (!UUID.test(id)) return res.status(400).json({ error: 'Choose a class.' });
      const [run] = await rows(classQuery(`cr.id = $1::uuid`, 'true', 'LIMIT 1'), [id]);
      if (!run) return res.status(404).json({ error: 'Class not found' });

      const sessions = labelSessions((await pool.query(
        `SELECT cs.id::text, cs.start_date, cs.start_time, cs.end_time, cs.mode_of_training
           FROM course_session cs WHERE cs.course_run_id = $1::uuid AND NOT coalesce(cs.deleted,false)`, [id]
      )).rows);
      const learners = (await pool.query(
        `SELECT e.id::text AS "enrolmentId", e.user_id::text AS "userId",
                coalesce(nullif(btrim(u.full_name),''), 'Learner') AS name,
                nullif(btrim(coalesce(e.email, u.email)),'') AS email, nullif(btrim(lp.tel),'') AS phone,
                nullif(btrim(lp.company),'') AS company, e.course_sponsorship::text AS sponsorship,
                e.enrolment_status AS "enrolmentStatus", e.assessment_status AS "assessmentStatus",
                upper(coalesce(nullif(btrim(e.nric),''), nullif(btrim(lp.nric),''))) AS nric
           FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
          WHERE e.course_run_id = $1::uuid AND ${ACTIVE_ENROLMENT}
          ORDER BY 3`, [id]
      )).rows;
      const marks = (await pool.query(
        `SELECT ca.session_id::text AS "sessionId", upper(ca.nric) AS nric, ca.user_id::text AS "userId", ca.is_present AS present
           FROM course_attendance ca JOIN course_session cs ON cs.id = ca.session_id
          WHERE cs.course_run_id = $1::uuid AND NOT coalesce(cs.deleted,false)`, [id]
      )).rows;

      // Each learner's mark per session, matched as the trainer's attendance screen matches them.
      const roster = learners.map((l: any) => {
        const mine = marks.filter((m: any) => (l.nric && m.nric === l.nric) || (l.userId && m.userId === l.userId));
        const { nric, userId, ...rest } = l;
        return {
          ...rest,
          present: [...new Set(mine.filter((m: any) => m.present).map((m: any) => m.sessionId))],
          absent: [...new Set(mine.filter((m: any) => !m.present).map((m: any) => m.sessionId))],
        };
      });
      return res.json({
        class: run,
        sessions: sessions.map(s => ({
          id: s.id, label: s.label, date: s.isoDate || null, startTime: s.start_time || null, endTime: s.end_time || null,
          assessment: String((s as any).mode_of_training || '') === '8',
          present: roster.filter(l => l.present.includes(s.id)).length,
          absent: roster.filter(l => l.absent.includes(s.id) && !l.present.includes(s.id)).length,
        })),
        learners: roster,
      });
    }

    if (view === 'classes') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const from = String(req.query.from || ''), to = String(req.query.to || '');
      if (!DAY.test(from) || !DAY.test(to) || from > to) return res.status(400).json({ error: 'Choose a date range.' });
      // At most about three months at a time keeps the reply small on a phone.
      if ((Date.parse(to) - Date.parse(from)) / 86400000 > 100) return res.status(400).json({ error: 'Choose up to 3 months.' });
      const classes = await rows(classQuery(
        `cr.start_date <= $2::date AND coalesce(cr.end_date, cr.start_date) >= $1::date`
      ), [from, to]);
      return res.json({ classes });
    }


    if (view === 'courses') {
      if (!isAdmin && !isDeveloper) return res.status(403).json({ error: 'Admin or developer only' });
      const rows = (await pool.query(
        `SELECT c.id::text, c.title, coalesce(nullif(c.new_course_code,''), c.course_code) AS code,
                c.course_type AS "courseType", c.status, c.tsc_title AS "tscTitle", c.tsc_code AS "tscCode",
                c.training_hours::float AS "trainingHours", c.assessment_hours::float AS "assessmentHours",
                (SELECT left(h.valid_from::text, 10) FROM course_code_history h
                  WHERE h.course_id = c.id AND h.is_current LIMIT 1) AS "fundingValidityStart",
                left(c.funding_validity::text, 10) AS "fundingValidityEnd",
                (SELECT count(*)::int FROM course_run cr
                  WHERE cr.course_id = c.id AND NOT coalesce(cr.is_deleted,false)
                    AND cr.start_date >= current_date
                    AND lower(coalesce(cr.class_status::text,'')) NOT IN ('cancelled','canceled')) AS "upcomingRuns",
                (SELECT min(cr.start_date)::text FROM course_run cr
                  WHERE cr.course_id = c.id AND NOT coalesce(cr.is_deleted,false)
                    AND cr.start_date >= current_date
                    AND lower(coalesce(cr.class_status::text,'')) NOT IN ('cancelled','canceled')) AS "nextRun",
                coalesce(rc.total, 0) AS "totalRuns", coalesce(rc.confirmed, 0) AS "confirmedRuns",
                coalesce(rc.pending, 0) AS "pendingRuns", coalesce(rc.cancelled, 0) AS "cancelledRuns"
           FROM course c
           LEFT JOIN (
             SELECT cr.course_id,
                    count(*)::int AS total,
                    (count(*) FILTER (WHERE lower(cr.class_status::text) = 'confirmed'))::int AS confirmed,
                    (count(*) FILTER (WHERE lower(cr.class_status::text) LIKE 'cancel%'))::int AS cancelled,
                    (count(*) FILTER (WHERE lower(coalesce(cr.class_status::text,'')) <> 'confirmed'
                                        AND lower(coalesce(cr.class_status::text,'')) NOT LIKE 'cancel%'))::int AS pending
               FROM course_run cr WHERE NOT coalesce(cr.is_deleted,false) GROUP BY cr.course_id
           ) rc ON rc.course_id = c.id
          ORDER BY c.title
          LIMIT 3000`
      )).rows;
      return res.json({ courses: rows });
    }

    if (view === 'runs') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const courseId = String(req.query.courseId || '');
      if (!/^[0-9a-f-]{36}$/i.test(courseId)) return res.status(400).json({ error: 'Choose a course.' });
      const classes = await rows(classQuery(
        `cr.course_id = $1::uuid`, 'true', 'ORDER BY r."startDate" DESC NULLS LAST, r."runCode" DESC LIMIT 500'
      ), [courseId]);
      return res.json({ classes });
    }

    if (view === 'trainers') {
      if (!isAdmin) return res.status(403).json({ error: 'Admin only' });
      const rows = (await pool.query(
        `SELECT au.full_name AS name, au.email, tp.tel
           FROM trainer_profile tp JOIN app_user au ON au.id = tp.user_id
          WHERE nullif(btrim(au.full_name),'') IS NOT NULL
            AND (au.account_status IS NULL OR lower(au.account_status) = 'active')
          ORDER BY au.full_name`
      )).rows;
      return res.json({
        trainers: rows.map((r: any) => ({ name: r.name, email: r.email || null, phone: normalizeSgPhone(r.tel) })),
      });
    }

    return res.status(400).json({ error: 'Unknown view' });
  } catch {
    return res.status(500).json({ error: 'This list could not be loaded. Please try again.' });
  }
}, { roles: ['admin', 'developer'] });
