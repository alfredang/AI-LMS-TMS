import { withAuth } from '../../../lib/auth/withAuth';
import { loadBasicLmsClass } from '../../../lib/calendar/basicCalendarRuntime';
import { ensureClassCalendarEvent, syncExistingCalendarCourseInfo } from '../../../lib/calendar/ensureClassCalendarEvent';
import type { CourseInfoRefreshResult } from '../../../lib/calendar/courseInfoRefresh';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { createSSGEnrolmentAPI } from '../../../lib/ssg/api/enrolment-api';
import { getSSGCredentialsService } from '../../../lib/ssg/services/credentials-service';
import { getTrainingPartnerIdentifiers } from '../../../lib/trainingPartnerIdentifiers';
import { getLocalYMD } from '../../../lib/dateHelpers';
import { calendarWritesAllowed } from '../../../lib/calendar/calendarGuard';
import { ensureEventsForEnrolledRuns, EnsureEnrolledRunsResult } from '../../../lib/calendar/ensureEventsForEnrolledRuns';
import { learnerMovedAwayFromRun } from '../../../lib/calendar/learnerRunGuard';

/**
 * Scheduler endpoint (every 3 hours):
 *   0. Creates (or adopts) the Google Calendar event for any upcoming class that
 *      has Confirmed learners but no event yet — classes filled by the SSG fetch
 *      with no trainer used to get none, so admins made events by hand without a
 *      Course Run ID (see lib/calendar/ensureEventsForEnrolledRuns.ts).
 *   1–4. Pulls today's (SGT) SSG enrolments, then for each Confirmed enrolment
 *      whose class has a Google Calendar event but whose learner email is not yet
 *      an attendee, adds the email to the event.
 */

function normDate(v: any): string | null {
  if (!v) return null;
  const s = String(v);
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return null;
}

// ── Global in-flight lock ─────────────────────────────────────────────────────
const gCal = globalThis as unknown as { __addTodayCalRunning?: boolean };
if (gCal.__addTodayCalRunning === undefined) gCal.__addTodayCalRunning = false;

export async function runAutomation(): Promise<{
  success: boolean;
  pulled: number;
  confirmedToday: number;
  added: number;
  alreadyAttendee: number;
  noEvent: number;
  errors: number;
  eventSweep?: EnsureEnrolledRunsResult | { error: string };
  courseInfo?: CourseInfoRefreshResult | { error: string };
  mmsCalendar?: import('../../../lib/calendar/mmsCalendarService').MmsCalendarReport | { error: string };
}> {
  if (gCal.__addTodayCalRunning) {
    console.warn('[auto-add-today-enrolments-to-calendar] Another run is already in progress — skipping');
    return { success: false, pulled: 0, confirmedToday: 0, added: 0, alreadyAttendee: 0, noEvent: 0, errors: 0 };
  }
  gCal.__addTodayCalRunning = true;
  try {
    let mmsCalendar: import('../../../lib/calendar/mmsCalendarService').MmsCalendarReport | { error: string };
    // Same MMS pipeline as the 30-minute job, also providing the existing recovery cadence.
    // Its independent default-off/ownership gates leave legacy operation unchanged until cutover.
    try {
      const { runMmsRegistrationCalendar } = await import('../../../lib/calendar/mmsCalendarService');
      mmsCalendar = await runMmsRegistrationCalendar({ dryRun: false });
    } catch { mmsCalendar = {error:'MMS registration recovery needs review'}; }
    // Step 0 runs first so today's learners (step 4) can land on events it just made.
    // Isolated: a failure here never blocks the learner-add steps below.
    let eventSweep: EnsureEnrolledRunsResult | { error: string };
    try {
      eventSweep = await ensureEventsForEnrolledRuns({ limit: 25 });
      console.log(
        `📅 [auto-add-today-cal] class-event sweep: candidates=${eventSweep.candidates} created=${eventSweep.created} adopted=${eventSweep.adopted} attendees+${eventSweep.learnersAdded} errors=${eventSweep.errors}`
      );
    } catch (err) {
      eventSweep = { error: err instanceof Error ? err.message : String(err) };
      console.error('❌ [auto-add-today-cal] class-event sweep failed:', err);
    }
    // Enrich existing descriptions in this job, independently of enrolment eligibility.
    let courseInfo: CourseInfoRefreshResult | { error: string };
    try {
      courseInfo = await syncExistingCalendarCourseInfo();
      console.log('[auto-add-today-cal] course info:', JSON.stringify(courseInfo));
    } catch {
      courseInfo = { error: 'Calendar course information refresh failed' };
      console.error('[auto-add-today-cal] course information refresh failed');
    }
    return { ...(await _runAutomationInner()), eventSweep, courseInfo, mmsCalendar };
  } finally {
    gCal.__addTodayCalRunning = false;
  }
}

async function _runAutomationInner(): Promise<{
  success: boolean;
  pulled: number;
  confirmedToday: number;
  added: number;
  alreadyAttendee: number;
  noEvent: number;
  errors: number;
}> {
  // 1) Pull today's (SGT) enrolments from SSG and upsert into ssg_enrolment_record
  const credentials = await getSSGCredentialsService().getSSGCredentials();
  if (!credentials) throw new Error('SSG credentials not found');

  const tp = await getTrainingPartnerIdentifiers();
  const api = createSSGEnrolmentAPI(process.env.SSG_API_URL || 'https://api.ssg-wsg.sg', credentials);
  const todaySgt = getLocalYMD(new Date());
  const dateCompact = todaySgt.replace(/-/g, '');

  const result = await api.searchEnrolment({
    meta: { enrolmentDate: dateCompact },
    parameters: { page: 0, pageSize: 100 },
    enrolment: {
      trainingPartner: { uen: tp.uen || credentials.uen, code: tp.code },
    },
  } as any);

  if (result.error) {
    throw new Error(`SSG error: ${result.error.message}`);
  }
  const rawItems: any[] = Array.isArray(result.data) ? result.data : [];

  for (const item of rawItems) {
    const enr = item?.enrolment ?? item;
    const ref = enr?.referenceNumber;
    if (!ref) continue;
    try {
      await pool.query(
        `INSERT INTO ssg_enrolment_record
          (enrolment_reference, enrolment_date, learner_name, learner_nric, learner_email,
           course_title, course_ref_code, course_run_id, start_date, status, raw_data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (enrolment_reference) DO UPDATE SET
           status = EXCLUDED.status,
           raw_data = EXCLUDED.raw_data,
           -- Follow SSG when an enrolment is moved to another run; keeping the old
           -- run here made this job re-add the learner to the OLD class's event.
           course_title = COALESCE(EXCLUDED.course_title, ssg_enrolment_record.course_title),
           course_ref_code = COALESCE(EXCLUDED.course_ref_code, ssg_enrolment_record.course_ref_code),
           course_run_id = COALESCE(EXCLUDED.course_run_id, ssg_enrolment_record.course_run_id),
           start_date = COALESCE(EXCLUDED.start_date, ssg_enrolment_record.start_date)`,
        [
          ref,
          normDate(enr?.trainee?.enrolmentDate) || normDate(item?.meta?.createdOn),
          enr?.trainee?.fullName || enr?.trainee?.name || null,
          enr?.trainee?.id || null,
          enr?.trainee?.email?.full || enr?.trainee?.email || null,
          enr?.course?.title || null,
          enr?.course?.referenceNumber || null,
          enr?.course?.run?.id || null,
          normDate(enr?.course?.run?.startDate),
          enr?.status || null,
          JSON.stringify(item),
        ]
      );
    } catch (e: any) {
      console.warn(`[auto-add-today-cal] upsert failed for ${ref}: ${e.message}`);
    }
  }

  // 2) Pull Confirmed today records from local staging table
  const rows = (await pool.query(
    `SELECT enrolment_reference, learner_name, learner_email, learner_nric, course_title,
            course_ref_code, course_run_id, start_date, status
     FROM ssg_enrolment_record
     WHERE enrolment_date = $1::date
       AND status = 'Confirmed'`,
    [todaySgt]
  )).rows;

  if (rows.length === 0) {
    console.log(`📅 [auto-add-today-cal] No confirmed enrolments today (SGT ${todaySgt})`);
    return { success: true, pulled: rawItems.length, confirmedToday: 0, added: 0, alreadyAttendee: 0, noEvent: 0, errors: 0 };
  }

  // Shared exact-run event engine replaces the former fuzzy-title attendee writer.
  if (!calendarWritesAllowed()) throw new Error('Google Calendar writes disabled');
  let added = 0, alreadyAttendee = 0, noEvent = 0, errors = 0;
  for (const row of rows) {
    const email = String(row.learner_email || '').trim().toLowerCase();
    if (!email || !row.course_run_id) { noEvent++; continue; }
    if (await learnerMovedAwayFromRun(String(row.course_run_id), email, row.learner_nric)) continue;
    try {
      const run = await loadBasicLmsClass(String(row.course_run_id));
      if (!run || run.courseCode !== row.course_ref_code) { noEvent++; continue; }
      const result = await ensureClassCalendarEvent({ ...run, attendees: [email] });
      if (result.errors || result.reviews) { errors++; continue; }
      if (result.status === 'skipped' || !result.eventIds?.length) { noEvent++; continue; }
      if (result.attendeesAdded) added++; else alreadyAttendee++;
      await syncExistingCalendarCourseInfo({ courseRunId: run.lmsRunId });
    } catch { errors++; }
  }
  return { success: errors === 0, pulled: rawItems.length, confirmedToday: rows.length, added, alreadyAttendee, noEvent, errors };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'POST required' });
  try {
    const result = await runAutomation();
    return res.status(200).json(result);
  } catch (err) {
    console.error('❌ auto-add-today-enrolments-to-calendar error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
