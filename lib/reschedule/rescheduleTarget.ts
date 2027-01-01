import pool from '../db';
import { resolveCourseIdByCode } from '../courseCode';
import { fetchMagentoSchedules, sgtToday } from '../wsqScheduleSync';
import { resolveOrderClass } from '../orderIntake/orderIntakeClass';
import { fetchAndSyncRunSessions } from '../ssg/syncRunSessions';
import { cancelledWithClassSql } from './rescheduleRequestRule';
import { parseAskedDate, pickSchedule, scheduleLabel, type StorefrontSchedule } from './rescheduleTargetRule';

/**
 * Class Reschedule, the classes of a request that names no course run ID
 * (lib/reschedule/rescheduleTargetRule.ts). The class the learner leaves is their own class of the
 * course that has not started; the class they join is the one the storefront sells for the date
 * they asked, found in the TMS, else imported from TPGateway, else created there with its sessions
 * (the New Course Run and Sessions step of the Class Creation Subflow, the same routine a website
 * order uses: lib/orderIntake/orderIntakeClass.ts).
 */

const ACTIVE = `LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`;

export type CurrentRun =
  | { status: 'found'; courseRunId: string; courseId: string; startDate: string; endDate: string | null }
  | { status: 'staff'; reason: string };

/**
 * The learner's class of this course that has not started. Two of them: the one starting on the date
 * given. With none, a class that was cancelled together with their enrolment: they join the new
 * class with a new enrolment (reEnrolOnNewRun.ts enrolAgainAfterClassCancelled).
 */
export async function resolveCurrentRun(email: string, courseCode: string, originalStartDate: string | null): Promise<CurrentRun> {
  const courseId = await resolveCourseIdByCode(courseCode);
  if (!courseId) return { status: 'staff', reason: `Course ${courseCode || '(no code)'} is not in the TMS.` };
  const classes = async (which: string) => (await pool.query<{ course_run_id: string; start_date: string; end_date: string | null }>(
    `SELECT DISTINCT cr.course_run_id,
            to_char(cr.start_date::date, 'YYYY-MM-DD') AS start_date,
            to_char(cr.end_date::date, 'YYYY-MM-DD') AS end_date
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       LEFT JOIN app_user u ON u.id = e.user_id
      WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
        AND ${which}
        AND cr.course_id = $2
        AND cr.course_run_id IS NOT NULL
        AND cr.start_date::date > (NOW() AT TIME ZONE 'Asia/Singapore')::date
        AND NOT COALESCE(cr.is_deleted, false)
      ORDER BY start_date`,
    [email, courseId]
  )).rows;
  let rows = await classes(`${ACTIVE} AND LOWER(COALESCE(cr.class_status::text, '')) <> 'cancelled'`);
  if (rows.length === 0) rows = await classes(cancelledWithClassSql());
  if (rows.length === 0) return { status: 'staff', reason: `${email} has no class of ${courseCode} that has not started in the TMS.` };
  const wanted = String(originalStartDate || '').slice(0, 10);
  const pick = rows.length === 1 ? rows[0] : rows.find((r) => r.start_date === wanted);
  if (!pick) {
    return { status: 'staff', reason: `${email} has ${rows.length} classes of ${courseCode} that have not started (runs ${rows.map((r) => r.course_run_id).join(', ')}), and none starts on ${wanted || 'the date given'}.` };
  }
  return { status: 'found', courseRunId: pick.course_run_id, courseId, startDate: pick.start_date, endDate: pick.end_date };
}

export type TargetRun =
  | { status: 'found'; courseRunId: string; note: string }
  | { status: 'planned'; note: string }                       // dry run: what a real run would do
  | { status: 'pending'; note: string }                       // the course run is being created on TPGateway
  | { status: 'staff'; reason: string };

/** The storefront's dates for the course, whichever of its codes the storefront lists it under. */
export async function storefrontSchedules(courseId: string, courseCode: string): Promise<{ code: string; schedules: StorefrontSchedule[] } | null> {
  const codes = (await pool.query<{ course_code: string | null; new_course_code: string | null }>(
    `SELECT course_code, new_course_code FROM course WHERE id = $1`, [courseId])).rows[0];
  const mine = new Set([courseCode, codes?.course_code, codes?.new_course_code].map((c) => String(c ?? '').trim().toUpperCase()).filter(Boolean));
  const magento = await fetchMagentoSchedules();
  // The newest code first: a renewed course is sold under its new code.
  const order = [codes?.new_course_code, courseCode, codes?.course_code].map((c) => String(c ?? '').trim().toUpperCase());
  const listed = (magento.courses || []).filter((c) => mine.has(String(c.course_code ?? '').trim().toUpperCase()))
    .sort((a, b) => order.indexOf(String(a.course_code).trim().toUpperCase()) - order.indexOf(String(b.course_code).trim().toUpperCase()));
  if (listed.length === 0) return null;
  return {
    code: String(listed[0].course_code).trim(),
    schedules: (listed[0].schedules || [])
      .map((s) => ({ raw: s.raw ?? null, start: String(s.course_start_date ?? '').slice(0, 10), end: String(s.course_end_date ?? '').slice(0, 10) })),
  };
}

/**
 * The class for the date the learner asked, from the storefront's schedule. A real run may import
 * the course run from TPGateway or ask for it to be created there (a real SSG write, with every
 * guard of /api/external/wsq-submit-runs); a dry run only says what would happen.
 */
export async function resolveTargetRun(input: {
  courseCode: string; current: { courseId: string; startDate: string; endDate: string | null };
  newStartDate: string | null; dryRun: boolean;
}): Promise<TargetRun> {
  const today = sgtToday();
  let listed: Awaited<ReturnType<typeof storefrontSchedules>>;
  try {
    listed = await storefrontSchedules(input.current.courseId, input.courseCode);
  } catch (e) {
    // Not read is never "no date": the website asks again.
    return { status: 'pending', note: `The website's schedule could not be read (${e instanceof Error ? e.message : String(e)}).` };
  }
  if (!listed) return { status: 'staff', reason: `Course ${input.courseCode} is not on the website's schedule.` };

  const pick = pickSchedule({
    schedules: listed.schedules, asked: parseAskedDate(input.newStartDate, today), today,
    current: { start: input.current.startDate, end: input.current.endDate },
  });
  if (pick.status === 'staff') return { status: 'staff', reason: `New date asked: "${input.newStartDate || ''}". ${pick.reason}` };
  const label = scheduleLabel(pick.schedule);
  const chosen = `New class ${label} (${pick.why})`;

  const cls = await resolveOrderClass(
    { courseCode: listed.code, startDate: pick.schedule.start, endDate: pick.schedule.end, externalRunId: null },
    { dryRun: input.dryRun, autoCreateRun: true },
  );
  switch (cls.status) {
    case 'found': return { status: 'found', courseRunId: cls.courseRunId, note: `${chosen}: course run ${cls.courseRunId}${cls.how === 'imported' ? ', imported from TPGateway' : ''}.` };
    case 'would_import': return { status: 'planned', note: `${chosen}: course run ${cls.ssgRunId} would be imported from TPGateway.` };
    case 'would_request_run': return { status: 'planned', note: `${chosen}: TPGateway has no course run, so one would be created with its sessions (${cls.detail}).` };
    case 'run_requested': return { status: 'pending', note: `${chosen}: TPGateway had no course run, so one is being created with its sessions (${cls.detail}). The learner is moved once it is published.` };
    case 'waiting': return { status: 'pending', note: `${chosen}: ${cls.detail}` };
    default: return { status: 'staff', reason: `${chosen}: ${cls.reason}` };
  }
}

/** A class with no sessions in the TMS gets them from TPGateway (they give the class its days). */
export async function ensureRunSessions(runUuid: string): Promise<{ sessions: number; error?: string }> {
  const count = async () => Number((await pool.query(
    `SELECT COUNT(*)::int AS n FROM course_session s WHERE s.course_run_id = $1 AND s.deleted = false AND s.start_date ~ '^[0-9]{8}$'`, [runUuid])).rows[0]?.n ?? 0);
  const have = await count();
  if (have > 0) return { sessions: have };
  const synced = await fetchAndSyncRunSessions(runUuid);
  return { sessions: await count(), error: synced.ok ? undefined : synced.error };
}
