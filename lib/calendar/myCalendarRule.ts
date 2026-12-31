/**
 * The three calendars and which classes each shows (user rule, 2026-12-14):
 *
 *   - Learner Calendar (Learner role; was "My Calendar"): the learner's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Trainer Calendar (Trainer role; was "My Calendar"): the trainer's own classes,
 *     CONFIRMED only, past, current and upcoming.
 *   - Admin Calendar (Admin → Admin Calendar): every class that has a learner,
 *     past, current and upcoming, with learner details, enrolment IDs and the
 *     assigned trainer. Its colour comes from adminCalendarStatus (user rule,
 *     2026-12-14): Cancelled (red) when the class is Cancelled, Confirmed (green)
 *     with an assigned trainer, otherwise Pending (orange); a class with no learner
 *     is not shown at all.
 *
 * Every calendar shows the class's venue, Google Meet link, mode of training,
 * course run ID, course title and course code.
 *
 * History: 2026-12-10 the personal calendars hid Cancelled classes and showed a
 * Pending class on its future days; 2026-12-14 they show Confirmed classes only,
 * because a Pending class has no learners and may never run.
 *
 * Only WSQ courses, CASL and IBF included, show on the calendars (calendarWsqCourseSql).
 * No class with zero learners shows on any calendar, past, present or upcoming (user
 * rule, 2026-12-14; calendarHasLearnersSql: for a TGS course, a learner enrolled on SSG). Past classes (ended, SGT) show only when real:
 *   - Learner and Trainer Calendars: a learner was marked present in one of its sessions
 *     (SSG e-attendance, QR check-in or the trainer's mark): calendarClassRanSql;
 *   - Admin Calendar: green Confirmed (a trainer assigned and attendance taken) or red
 *     Cancelled (stored Cancelled, or no trainer on record: most likely it did not run;
 *     display only, the stored status is not changed), each with learners; a past class
 *     with a trainer but no attendance is not shown, and none is orange Pending:
 *     adminCalendarClassShownSql + adminCalendarStatus({ ended }).
 *
 * Pure module (no DB import): safe for API routes and client components.
 */
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { classMemberSql } from '../enrolment/classMembership';

/** SGT "today" as compact YYYYMMDD text, the format of course_session.start_date. */
export const SGT_TODAY_COMPACT_SQL = `to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYYMMDD')`;

/** The statuses the Admin Calendar shows (and selects by default). */
export const ADMIN_CALENDAR_STATUSES = ['Confirmed', 'Pending', 'Cancelled', 'Unconfirmed'] as const;

export type AdminCalendarStatus = typeof ADMIN_CALENDAR_STATUSES[number];

/**
 * The Admin Calendar's status for a class (user rule, 2026-12-14), which sets its colour:
 *   - no learner                      → null: the class is not shown;
 *   - learner + class Cancelled       → 'Cancelled' (red);
 *   - learner + an assigned trainer   → 'Confirmed' (green);
 *   - learner + no trainer            → 'Pending' (orange).
 * `hasLearners` is the class's learner rule (`runHasLearnersSql` in
 * lib/class/confirmedClassRule.ts: an enrolment that is not Admin Removed / Withdrawn /
 * Cancelled, a present mark, an SSG enrolment that is not Cancelled / Withdrawn, or a
 * self-registration request). `hasTrainer` is a trainer assigned on the TMS, else the
 * trainer on TPGateway. The stored class status is used only for Cancelled.
 */
export function adminCalendarStatus(input: {
  classStatus: string | null | undefined;
  hasLearners: boolean;
  hasTrainer: boolean;
  /** The class has ended (SGT): Confirmed (trainer assigned) or Cancelled (stored, or no trainer), never Pending. */
  ended?: boolean;
}): Exclude<AdminCalendarStatus, 'Unconfirmed'> | null {
  if (!input.hasLearners) return null;
  if ((input.classStatus || '').trim() === 'Cancelled') return 'Cancelled';
  if (input.hasTrainer) return 'Confirmed';
  // A past class with learners but no trainer most likely did not run (user rule,
  // 2026-12-14): it shows red Cancelled, kept on the calendar. Display only: the stored
  // status is never changed (a stored Cancelled blocks certificates and SOAs).
  return input.ended ? 'Cancelled' : 'Pending';
}

/**
 * SQL boolean for the Learner and Trainer calendars: show a class day only when
 * the class (status `statusExpr`) is Confirmed, whatever the day. `statusExpr` is
 * a server-defined SQL expression, never user input.
 */
export function myCalendarClassVisibleSql(statusExpr: string): string {
  return `(COALESCE(${statusExpr}::text, '') = 'Confirmed')`;
}

/** TS form of myCalendarClassVisibleSql. */
export function myCalendarClassVisible(status: string | null | undefined): boolean {
  return (status || '').trim() === 'Confirmed';
}

function checkAlias(alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
}

/** SQL boolean: the class (course_run `alias`) has ended, SGT. */
export function classEndedSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.end_date IS NOT NULL AND ${alias}.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date)`;
}

/** SQL boolean: a learner was marked present in one of the class's (not deleted) sessions. */
export function classAttendanceTakenSql(alias = 'cr'): string {
  checkAlias(alias);
  return `EXISTS (
        SELECT 1 FROM course_attendance cal_a
        JOIN course_session cal_s ON cal_s.id = cal_a.session_id
        WHERE cal_s.course_run_id = ${alias}.id
          AND NOT COALESCE(cal_s.deleted, false)
          AND cal_a.is_present
      )`;
}

/**
 * SQL boolean: the class belongs to a WSQ course, CASL and IBF included (user rule,
 * 2026-12-14: "keep only the WSQ courses, including CASL and IBF in the Learner, Trainer
 * and Admin calendar"). course_type WSQ / CASL / IBF, or a current course code (the renewed
 * code when there is one) that is a TGS code, since some TGS courses are tagged Non-WSQ.
 * A calendar filter only: Non-WSQ courses stay everywhere else.
 *
 * Never a non-WSQ storefront class (user rule, 2026-12-15): a course whose current code is
 * a C-code (C + digit, e.g. C209) is formed by the storefront, so a course_run of it never
 * shows, whatever its course type says; the Admin Calendar gets those classes from
 * storefront_class (lib/storefrontClass, 2026-12-28). isStorefrontCourseCode is
 * the same test in code.
 */
export function calendarWsqCourseSql(alias = 'cr'): string {
  checkAlias(alias);
  return `EXISTS (
      SELECT 1 FROM course cal_w
       WHERE cal_w.id = ${alias}.course_id
         AND (COALESCE(cal_w.course_type::text, '') IN ('WSQ', 'CASL', 'IBF')
              OR ${currentCourseCodeSql('cal_w')} ILIKE 'TGS-%')
         AND btrim(COALESCE(${currentCourseCodeSql('cal_w')}, '')) !~* '${STOREFRONT_COURSE_CODE_PATTERN}'
    )`;
}

/** A non-WSQ storefront course code: C followed by a digit (C209, C1063). */
export const STOREFRONT_COURSE_CODE_PATTERN = '^C[0-9]';

/** True for a non-WSQ storefront (C-code) course: its classes belong to the ai-mms calendar. */
export function isStorefrontCourseCode(code: string | null | undefined): boolean {
  return new RegExp(STOREFRONT_COURSE_CODE_PATTERN, 'i').test((code || '').trim());
}

/**
 * SQL boolean: the class has learners, as the calendars count them (user rule, 2026-12-14:
 * "remove all the classes with ZERO learners enrolled to SSG"). For a course with a TGS code
 * (current code) it needs an SSG enrolment for the run (ssg_enrolments or
 * ssg_enrolment_record) that is not Cancelled / Withdrawn / Admin Removed; for a class stored
 * Cancelled any SSG enrolment counts, so a cancelled class with learners stays on record. A
 * course without a TGS code (IBF) uses the class learner rule, runHasLearnersSql.
 *
 * One more learner counts for a TGS class (user rule, 2026-12-15: "when there is a new order
 * … auto add the registered learners to the admin calendar"): a learner who registered through
 * a website order (lib/orderIntake) is on the class from the order, before their SWDA form
 * comes back and TPGateway holds the enrolment.
 */
/** `enrollment.raw_data->>'source'` of a learner placed by a website order (STOREFRONT_ORDER_SOURCE in lib/orderIntake/orderIntakeRule.ts; a test keeps the two equal). */
export const STOREFRONT_ORDER_ENROLMENT_SOURCE = 'storefront-order';

/**
 * `enrollment.raw_data->>'source'` of a rescheduled learner who is on the new class while TPGateway
 * does not take the new enrolment yet (user request, 2026-12-21: "add the learner to a new class in
 * admin calendar and also in the google calendar"). Counts like a website order's learner, so the
 * class is on the Admin Calendar at once; cleared when the enrolment is made (lib/reschedule/reEnrolOnNewRun.ts).
 */
export const RESCHEDULE_WAITING_SOURCE = 'reschedule-waiting';

export function calendarHasLearnersSql(alias = 'cr'): string {
  checkAlias(alias);
  const r = alias;
  const active = (col: string) => `(${r}.class_status::text = 'Cancelled' OR COALESCE(${col}, '') NOT IN ('Cancelled', 'Withdrawn', 'Admin Removed'))`;
  return `(CASE WHEN EXISTS (
      SELECT 1 FROM course cal_c
       WHERE cal_c.id = ${r}.course_id
         AND ${currentCourseCodeSql('cal_c')} ILIKE 'TGS-%'
    ) THEN (
      EXISTS (SELECT 1 FROM ssg_enrolments cal_se
               WHERE cal_se.course_run_id = ${r}.course_run_id::text AND ${active('cal_se.enrolment_status')})
      OR EXISTS (SELECT 1 FROM ssg_enrolment_record cal_sr
                  WHERE cal_sr.course_run_id = ${r}.course_run_id::text AND ${active('cal_sr.status')})
      OR EXISTS (SELECT 1 FROM da_application cal_da
                  WHERE cal_da.course_run_id = ${r}.course_run_id::text
                    AND NULLIF(TRIM(cal_da.trainee_email),'') IS NOT NULL
                    AND (LOWER(TRIM(cal_da.application_status)) = 'confirm application'
                         OR LOWER(TRIM(cal_da.application_status)) LIKE 'confirmed%'))
      OR EXISTS (SELECT 1 FROM enrollment cal_oe
                  WHERE cal_oe.course_run_id = ${r}.id
                    AND (cal_oe.raw_data->>'source' = '${STOREFRONT_ORDER_ENROLMENT_SOURCE}'
                         OR cal_oe.raw_data->>'source' = '${RESCHEDULE_WAITING_SOURCE}'
                         OR cal_oe.raw_data->>'movedToRun' = ${r}.id::text)
                    AND COALESCE(cal_oe.enrolment_status::text, '') NOT IN ('Cancelled', 'Withdrawn', 'Admin Removed'))
    ) ELSE ${runHasLearnersSql(r)} END)`;
}

/**
 * SQL integer: the number of learners shown on a calendar chip ("No of Learners", user request
 * 2026-12-14). The largest of the class members on the TMS (`classMemberSql`; call
 * `ensureClassMembershipTables()` first) and the active SSG enrolments for the run, since a
 * class can hold SSG learners who have no TMS enrolment yet, and the two lists overlap. A confirmed
 * Direct Application still waiting for its enrolment (details missing, or refused by SSG) is on the
 * class too (user rule, 2026-12-21) and is on neither list, so those applicants are added.
 */
export function calendarLearnerCountSql(alias = 'cr'): string {
  checkAlias(alias);
  const r = alias;
  const active = (col: string) => `COALESCE(${col}, '') NOT IN ('Cancelled', 'Withdrawn', 'Admin Removed')`;
  return `(GREATEST(
      (SELECT COUNT(*) FROM enrollment cal_e WHERE cal_e.course_run_id = ${r}.id AND ${classMemberSql('cal_e')}),
      (SELECT COUNT(*) FROM ssg_enrolments cal_n1 WHERE cal_n1.course_run_id = ${r}.course_run_id::text AND ${active('cal_n1.enrolment_status')}),
      (SELECT COUNT(*) FROM ssg_enrolment_record cal_n2 WHERE cal_n2.course_run_id = ${r}.course_run_id::text AND ${active('cal_n2.status')})
    ) + (SELECT COUNT(DISTINCT LOWER(TRIM(cal_da2.trainee_email))) FROM da_application cal_da2
          WHERE cal_da2.course_run_id = ${r}.course_run_id::text
            AND NULLIF(TRIM(cal_da2.trainee_email), '') IS NOT NULL AND NULLIF(TRIM(cal_da2.enrolment_id), '') IS NULL
            AND (LOWER(TRIM(cal_da2.application_status)) = 'confirm application' OR LOWER(TRIM(cal_da2.application_status)) LIKE 'confirmed%')
            AND NOT EXISTS (SELECT 1 FROM enrollment cal_e2 LEFT JOIN app_user cal_u2 ON cal_u2.id = cal_e2.user_id
                             WHERE cal_e2.course_run_id = ${r}.id
                               AND LOWER(TRIM(cal_da2.trainee_email)) IN (LOWER(TRIM(cal_e2.email)), LOWER(TRIM(cal_u2.email)))))
    )::int`;
}

/**
 * SQL text: the class's trainer names for a calendar chip, each once: the trainers assigned on
 * the TMS (junction + assigned trainer), else the TPGateway trainer, else NULL.
 */
export function calendarTrainerNamesSql(alias = 'cr'): string {
  checkAlias(alias);
  const r = alias;
  return `COALESCE(
      (SELECT string_agg(DISTINCT cal_tn.n, ', ') FROM (
         SELECT NULLIF(BTRIM(cal_j.trainer_name), '') AS n FROM course_run_trainer cal_j WHERE cal_j.course_run_id = ${r}.id
         UNION SELECT NULLIF(BTRIM(${r}.assigned_trainer_name), '')
       ) cal_tn WHERE cal_tn.n IS NOT NULL),
      NULLIF(BTRIM(${r}.tpg_assigned_trainer_name), ''))`;
}

/**
 * SQL boolean for the Learner and Trainer calendars (user rule, 2026-12-14): the class has
 * learners (`calendarHasLearnersSql`: an SSG enrolment for a TGS course), and once it has ended, a learner was marked present in
 * one of its sessions (it really ran). `alias` is a course_run alias, server-defined only.
 */
export function calendarClassRanSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${calendarWsqCourseSql(alias)} AND ${calendarHasLearnersSql(alias)} AND (NOT ${classEndedSql(alias)} OR ${classAttendanceTakenSql(alias)}))`;
}

/** SQL boolean: no trainer on record for the class (TMS junction, assigned or TPGateway trainer). */
export function classHasNoTrainerSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${alias}.assigned_trainer_id IS NULL AND NULLIF(BTRIM(COALESCE(${alias}.assigned_trainer_email, '')), '') IS NULL
      AND NULLIF(BTRIM(COALESCE(${alias}.assigned_trainer_name, '')), '') IS NULL
      AND ${alias}.tpg_assigned_trainer_id IS NULL AND NULLIF(BTRIM(COALESCE(${alias}.tpg_assigned_trainer_email, '')), '') IS NULL
      AND NULLIF(BTRIM(COALESCE(${alias}.tpg_assigned_trainer_name, '')), '') IS NULL
      AND NOT EXISTS (SELECT 1 FROM course_run_trainer cal_t WHERE cal_t.course_run_id = ${alias}.id))`;
}

/**
 * SQL boolean for the Admin Calendar (user rule, 2026-12-14): the class has a learner, and
 * once it has ended it is Cancelled, or has no trainer on record (both shown red Cancelled
 * by adminCalendarStatus({ ended: true })), or really ran (attendance taken; green).
 */
export function adminCalendarClassShownSql(alias = 'cr'): string {
  checkAlias(alias);
  return `(${calendarWsqCourseSql(alias)} AND ${calendarHasLearnersSql(alias)} AND (NOT ${classEndedSql(alias)}
      OR COALESCE(${alias}.class_status::text, '') = 'Cancelled'
      OR ${classHasNoTrainerSql(alias)}
      OR ${classAttendanceTakenSql(alias)}))`;
}
