import pool from '../db';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { flushCalendarStatus } from '../calendar/googleCalendarWriter';
import type { CancelStep } from '../enrolment/enrolmentCancellationRule';
import { decideEmptyClassAction, hasPeople, isCancelled, emptyClassCandidatesSql, pendingRegistrationSql, reinstateStatus } from './emptyClassRule';

/**
 * Job `auto_cancel_empty_classes`: cancels a class nobody is in on its start date,
 * and puts an auto-cancelled class back when a learner turns up. The rule and its
 * reasons are in ./emptyClassRule.
 */

export interface EmptyClassChange {
  courseRunUuid: string;
  courseRunId: string | null;
  course: string;
  startDate: string | null;
  from: string | null;
  to: string;
  learners?: number;
  calendar?: string;
}

export interface AutoCancelSummary {
  dryRun: boolean;
  checked: number;
  cancelled: EmptyClassChange[];
  reinstated: EmptyClassChange[];
  errors: Array<{ courseRunId: string | null; error: string }>;
}

export async function ensureClassAutoCancelTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS class_auto_cancel (
      course_run_id   uuid PRIMARY KEY REFERENCES course_run(id) ON DELETE CASCADE,
      previous_status text,
      cancelled_at    timestamptz NOT NULL DEFAULT NOW(),
      reinstated_at   timestamptz
    )`);
}

/**
 * A status set by hand overrides the job: forget its record so it never puts the
 * class back. Best-effort; never throws.
 */
export async function forgetAutoCancel(courseRunUuid: string): Promise<void> {
  try {
    const exists = (await pool.query(`SELECT to_regclass('public.class_auto_cancel') IS NOT NULL AS ok`)).rows[0]?.ok;
    if (exists) await pool.query(`DELETE FROM class_auto_cancel WHERE course_run_id::text = $1`, [courseRunUuid]);
  } catch { /* best-effort */ }
}

interface Row {
  id: string;
  course_run_id: string | null;
  course: string;
  class_status: string | null;
  start_date: string | null;
  starts_today: boolean;
  auto_cancelled: boolean;
  previous_status: string | null;
  members: number;
  present_marks: number;
  pending_requests: number;
  ssg_enrolments: number;
}

export async function autoCancelEmptyClasses(opts: { dryRun?: boolean } = {}): Promise<AutoCancelSummary> {
  const dryRun = !!opts.dryRun;
  await ensureClassMembershipTables();
  await ensureClassAutoCancelTable();

  const tables = (await pool.query(`SELECT to_regclass('public.ssg_enrolment_record') AS ssg,
    to_regclass('public.order_intake') AS orders, to_regclass('public.company_application') AS company`)).rows[0];
  const pending = pendingRegistrationSql(!!tables.orders, !!tables.company);
  const rows = (await pool.query<Row>(emptyClassCandidatesSql(!!tables.ssg, pending))).rows;

  const summary: AutoCancelSummary = { dryRun, checked: rows.length, cancelled: [], reinstated: [], errors: [] };

  for (const r of rows) {
    const action = decideEmptyClassAction({
      classStatus: r.class_status,
      startsToday: r.starts_today,
      autoCancelled: r.auto_cancelled,
      members: r.members,
      presentMarks: r.present_marks,
      pendingRequests: r.pending_requests,
      ssgEnrolments: r.ssg_enrolments,
    });
    if (!action) continue;
    const base = { courseRunUuid: r.id, courseRunId: r.course_run_id, course: r.course, startDate: r.start_date, from: r.class_status };
    try {
      if (action === 'cancel') {
        const change: EmptyClassChange = { ...base, to: 'Cancelled' };
        if (!dryRun) {
          // Only if nobody changed the status since it was read.
          const upd = await pool.query(
            `UPDATE course_run cr SET class_status = 'Cancelled', updated_at = NOW()
              WHERE id = $1 AND class_status IS NOT DISTINCT FROM $2 AND NOT ${pending}`,
            [r.id, r.class_status]
          );
          if (!upd.rowCount) continue;
          await pool.query(
            `INSERT INTO class_auto_cancel (course_run_id, previous_status, cancelled_at, reinstated_at)
             VALUES ($1, $2, NOW(), NULL)
             ON CONFLICT (course_run_id) DO UPDATE
               SET previous_status = EXCLUDED.previous_status, cancelled_at = NOW(), reinstated_at = NULL`,
            [r.id, r.class_status]
          );
          change.calendar = (await flushCalendarStatus(r.id)).status;
        }
        summary.cancelled.push(change);
      } else {
        const to = reinstateStatus(r.previous_status);
        const learners = r.members + r.present_marks + r.pending_requests + r.ssg_enrolments;
        const change: EmptyClassChange = { ...base, to, learners };
        if (!dryRun) {
          const upd = await pool.query(
            `UPDATE course_run SET class_status = $2, updated_at = NOW() WHERE id = $1 AND class_status = 'Cancelled'
              RETURNING class_status`,
            [r.id, to]
          );
          if (!upd.rowCount) continue;
          await pool.query(`UPDATE class_auto_cancel SET reinstated_at = NOW() WHERE course_run_id = $1`, [r.id]);
          change.to = upd.rows[0].class_status;
          const calendar = await flushCalendarStatus(r.id);
          change.calendar = calendar.reason ? `${calendar.status}: ${calendar.reason}` : calendar.status;
        }
        summary.reinstated.push(change);
      }
    } catch (e) {
      summary.errors.push({ courseRunId: r.course_run_id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return summary;
}

/**
 * A withdrawal or a cancelled enrolment took the last learner off a class (user rule, 2027-01-02): the class is
 * cancelled at once, whatever its date, and its Google Calendar events are removed without emails. Recorded like
 * the start-date cancel, so a learner who joins later puts it back. Null: the class still has somebody, has
 * ended, or is cancelled already.
 */
export async function cancelClassIfEmpty(courseRunUuid: string): Promise<CancelStep | null> {
  await ensureClassMembershipTables();
  await ensureClassAutoCancelTable();
  const tables = (await pool.query(`SELECT to_regclass('public.ssg_enrolment_record') AS ssg,
    to_regclass('public.order_intake') AS orders, to_regclass('public.company_application') AS company`)).rows[0];
  const pending = pendingRegistrationSql(!!tables.orders, !!tables.company);
  const r = (await pool.query<Row>(emptyClassCandidatesSql(!!tables.ssg, pending, true), [courseRunUuid])).rows[0];
  if (!r || isCancelled(r.class_status)) return null;
  const people = { classStatus: r.class_status, startsToday: true, autoCancelled: false, members: r.members, presentMarks: r.present_marks,
    pendingRequests: r.pending_requests, ssgEnrolments: r.ssg_enrolments };
  if (hasPeople(people)) return null;
  const upd = await pool.query(
    `UPDATE course_run cr SET class_status = 'Cancelled', updated_at = NOW()
      WHERE id = $1 AND class_status IS NOT DISTINCT FROM $2 AND NOT ${pending}`, [r.id, r.class_status]);
  if (!upd.rowCount) return null;
  await pool.query(
    `INSERT INTO class_auto_cancel (course_run_id, previous_status, cancelled_at, reinstated_at) VALUES ($1, $2, NOW(), NULL)
     ON CONFLICT (course_run_id) DO UPDATE SET previous_status = EXCLUDED.previous_status, cancelled_at = NOW(), reinstated_at = NULL`,
    [r.id, r.class_status]);
  const calendar = await flushCalendarStatus(r.id);
  const failed = !!calendar.reason;
  return { key: 'class', label: 'Empty class', ref: r.course_run_id, result: failed ? 'check' : 'done',
    detail: failed ? `No learners left: the class is Cancelled, but Google Calendar was not updated (${calendar.reason})`
      : 'No learners left: the class is cancelled on the TMS Admin Calendar and Google Calendar' };
}
