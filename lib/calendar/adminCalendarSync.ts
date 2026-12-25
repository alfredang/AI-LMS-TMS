import pool from '../db';
import { queryWithoutJit } from '../dbSchemaGuard';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { upsertSsgEnrolmentFromLocalEnrollment } from '../services/billingSync';
import { adminCalendarClassShownSql, classHasNoTrainerSql } from './myCalendarRule';
import { loadClassCalendarGuests } from './ensureClassCalendarEvent';
import { patchRunAttendee, type PatchAttendeeResult } from './runAttendees';
import { classLearnerEmailsSql, classTrainerEmailsSql } from '../email/fundedClassEmailRule';
import { classGuestRefusal } from './adminCalendarStateRule';
import { syncClassCalendarNow } from './triggerClassCalendarSync';

/**
 * The portal's one "sync the calendar" (rule: adminCalendarStateRule.ts). The class is put on the TMS
 * Admin Calendar first; its Google Calendar event then follows, written from the class. Nothing here
 * reads Google Calendar to decide anything (one way: oneWayCalendarRule.ts).
 */
export interface AdminCalendarRun {
  uuid: string;
  runId: string | null;
  courseCode: string | null;
  shown: boolean;
  hasTrainer: boolean;
}

/**
 * The Admin Calendar state of some classes, by course_run.id and by course run ID. Each class is
 * checked once. `notEnded` leaves out past classes, for a list that carries years of them.
 */
export async function adminCalendarRuns(runs: Array<string | null | undefined>, options: { notEnded?: boolean } = {}): Promise<Map<string, AdminCalendarRun>> {
  const out = new Map<string, AdminCalendarRun>();
  const ids = [...new Set(runs.map((r) => String(r || '').trim()).filter(Boolean))];
  if (!ids.length) return out;
  await ensureClassMembershipTables();
  const { rows } = await queryWithoutJit<{ id: string; run_id: string | null; code: string | null; shown: boolean; has_trainer: boolean }>(pool, `
    WITH wanted AS MATERIALIZED (
      SELECT cr.id FROM course_run cr
       WHERE cr.is_deleted IS NOT TRUE
         AND (cr.id::text = ANY($1::text[]) OR cr.course_run_id::text = ANY($1::text[]))
         AND ($2::boolean IS NOT TRUE OR COALESCE(cr.end_date, cr.start_date)::date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date)
    )
    SELECT cr.id::text AS id, cr.course_run_id::text AS run_id, ${currentCourseCodeSql('c')} AS code,
           ${adminCalendarClassShownSql('cr')} AS shown,
           NOT ${classHasNoTrainerSql('cr')} AS has_trainer
      FROM wanted w JOIN course_run cr ON cr.id = w.id
      JOIN course c ON c.id = cr.course_id`, [ids, options.notEnded === true]);
  for (const r of rows) {
    const run: AdminCalendarRun = { uuid: r.id, runId: r.run_id, courseCode: r.code, shown: r.shown === true, hasTrainer: r.has_trainer === true };
    out.set(r.id, run);
    if (r.run_id) out.set(r.run_id, run);
  }
  return out;
}

export interface AdminCalendarLearner {
  /** course_run.id or the course run ID. */
  run: string;
  /** TPGateway enrolment ID, when the learner has one. */
  enrolmentRef?: string | null;
}

/**
 * Put the learners' classes on the Admin Calendar: a TPGateway enrolment the TMS holds only on the
 * learner's row is recorded as the class's SSG enrolment, which is what shows a funded class there.
 * Returns the state afterwards. Google Calendar is not touched here (followOnGoogleSoon).
 */
export async function syncToAdminCalendar(learners: AdminCalendarLearner[]): Promise<Map<string, AdminCalendarRun>> {
  const before = await adminCalendarRuns(learners.map((l) => l.run));
  const refs = [...new Set(learners
    .filter((l) => before.get(l.run) && !before.get(l.run)!.shown)
    .map((l) => String(l.enrolmentRef || '').trim())
    .filter((ref) => /^ENR-/i.test(ref)))];
  if (!refs.length) return before;
  for (const ref of refs) {
    try {
      await upsertSsgEnrolmentFromLocalEnrollment(ref);
    } catch (error) {
      console.warn('[admin-calendar] SSG enrolment not recorded:', ref, error instanceof Error ? error.message : error);
    }
  }
  return adminCalendarRuns(learners.map((l) => l.run));
}

/**
 * Google Calendar follows the Admin Calendar, in the background and one class at a time (the database
 * pool is small, and Google limits writes). Only classes on the Admin Calendar are written.
 */
export function followOnGoogleSoon(runs: Iterable<AdminCalendarRun>): number {
  const ids = [...new Set([...runs].filter((r) => r.shown).map((r) => r.uuid))];
  void (async () => {
    for (const id of ids) await syncClassCalendarNow(id);
  })();
  return ids.length;
}

/**
 * Someone was taken off a class on the TMS, so they leave its Google Calendar event too. A person who
 * is still on the class another way (a trainer who was also a learner) stays. Never throws: Google
 * never undoes a change made on the TMS.
 */
export async function removeFromGoogleEvent(courseRunUuid: string, emails: Array<string | null | undefined>): Promise<void> {
  try {
    const leaving = [...new Set(emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
    if (!leaving.length) return;
    const { desired } = await loadClassCalendarGuests(courseRunUuid, false);
    for (const email of leaving) {
      if (!desired.has(email)) await patchRunAttendee(courseRunUuid, email, 'remove', { ownEventsOnly: true });
    }
  } catch (error) {
    console.warn('[admin-calendar] guest not removed from Google Calendar:', courseRunUuid, error instanceof Error ? error.message : error);
  }
}

/** Everyone the TMS has on the class, by any of their emails: learners, applicants and trainers. */
async function classPeopleEmails(runUuid: string, runId: string): Promise<Set<string>> {
  const { desired } = await loadClassCalendarGuests(runUuid, true);
  const [learners, trainers, applicants] = await Promise.all([
    pool.query<{ email: string }>(classLearnerEmailsSql(), [runUuid, runId]),
    pool.query<{ email: string }>(classTrainerEmailsSql(), [runUuid]),
    pool.query<{ email: string }>(
      `SELECT LOWER(TRIM(trainee_email)) AS email FROM da_application
        WHERE course_run_id::text = $1 AND $1 <> '' AND LOWER(application_status) LIKE 'confirm%'`, [runId]),
  ]);
  const people = new Set([...desired, ...[learners, trainers, applicants].flatMap((r) => r.rows.map((x) => x.email))].filter(Boolean));
  const others = await pool.query<{ email: string }>(
    `SELECT LOWER(TRIM(x)) AS email FROM app_user u, unnest(ARRAY[u.email, u.secondary_email] || COALESCE(u.additional_emails, '{}'::text[])) x
      WHERE LOWER(TRIM(u.email)) = ANY ($1::text[]) AND NULLIF(TRIM(x), '') IS NOT NULL`, [[...people]]);
  for (const row of others.rows) people.add(row.email);
  return people;
}

/**
 * One guest on the class's Google events, for the calendar-attendees APIs. The class on the TMS
 * decides: nobody is added to Google who is not on the class, and nobody still on it is taken off.
 */
export async function changeClassGuest(run: string, email: string, action: 'add' | 'remove'): Promise<
  { refused: string } | { refused: null; result: PatchAttendeeResult }> {
  const { rows } = await pool.query<{ id: string; course_run_id: string | null }>(
    `SELECT id, course_run_id::text AS course_run_id FROM course_run
      WHERE (id::text = $1 OR course_run_id::text = $1) AND NOT COALESCE(is_deleted, FALSE) LIMIT 1`, [run.trim()]);
  if (!rows[0]) return { refused: 'The class is not in the TMS. Create or import it first.' };
  const guest = email.trim().toLowerCase();
  const { desired } = await loadClassCalendarGuests(rows[0].id, false);
  const people = action === 'add' ? await classPeopleEmails(rows[0].id, rows[0].course_run_id || '') : desired;
  const refused = classGuestRefusal(action, people.has(guest));
  return refused ? { refused } : { refused: null, result: await patchRunAttendee(rows[0].id, guest, action) };
}
