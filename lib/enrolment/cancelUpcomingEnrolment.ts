import pool from '../db';
import { patchRunAttendee } from '../calendar/runAttendees';
import { isStorefrontCourseCode } from '../calendar/myCalendarRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { cancelEnrolmentForLearnerOnRun } from '../ssg/mutateEnrolmentForLearner';
import { guardAttendedLearner } from './attendedCancelGuard';
import { cancelEnrolmentWithCleanup } from './cancelEnrolmentWithCleanup';
import { finishCancellation, prepareCancellation, startCancellation } from './enrolmentCancellation';
import type { CancelStep } from './enrolmentCancellationRule';
import { loadEnrolmentRecords } from './enrolmentTicks';
import { distinctInvoices } from './enrolmentTicksRule';
import { upcomingCancelBlocker, upcomingCancelVia } from './upcomingCancelRule';

/**
 * The Cancel button on Admin → Upcoming Enrolment (rule: upcomingCancelRule.ts). In order: the
 * enrolment is cancelled on TPGateway (nothing else happens when TPGateway refuses), the learner leaves
 * the class in the TMS (Admin Removed, so the class list, the Admin Calendar and the class emails drop
 * them), the class's Google Calendar event follows, and last the SkillsFuture Credit claim, the grant and
 * the invoices are settled and Finance is emailed, Cc Operations (enrolmentCancellation.ts).
 * A learner marked present is refused with LEARNER_ATTENDED unless staff confirm it separately.
 */
export interface CancelUpcomingResult {
  status: number;
  body: {
    success: boolean;
    code?: string;
    error?: string;
    applicationId?: string;
    presentSessions?: number | null;
    tpgateway?: string;
    calendar?: string;
    /** Who was told: one email per learner, To the Finance team, Cc the Operations team. */
    email?: string;
    warnings?: string[];
  };
}

const REMOVED_BOTH = 'Removed from the TMS Admin Calendar and the Google Calendar event.';
const REMOVED_GOOGLE = 'Removed from the class event. Google sent no email';

const text = (v: unknown): string => String(v ?? '').trim();
const errorText = (v: unknown): string => {
  if (typeof v === 'string') return v;
  const e = v as { message?: unknown; details?: Array<{ message?: unknown }> } | null;
  return text(e?.details?.[0]?.message) || text(e?.message) || 'no reason given';
};

const hasTable = async (name: string): Promise<boolean> =>
  (await pool.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${name}`])).rows[0]?.ok === true;

export async function cancelUpcomingEnrolment(input: { enrollmentId: string; allowAttended?: boolean; cancelledBy?: string }): Promise<CancelUpcomingResult> {
  const refuse = (status: number, error: string, extra: Partial<CancelUpcomingResult['body']> = {}): CancelUpcomingResult =>
    ({ status, body: { success: false, error, ...extra } });

  const { rows: [row] } = await pool.query(
    `SELECT e.id::text AS id, e.user_id::text AS user_id, NULLIF(TRIM(e.enrolment_id), '') AS enrolment_ref, e.enrolment_status::text AS status,
            LOWER(TRIM(COALESCE(u.email, e.email, ''))) AS email,
            ARRAY(SELECT DISTINCT LOWER(TRIM(x)) FROM unnest(ARRAY[u.email, u.secondary_email, e.email] || COALESCE(u.additional_emails, '{}')) x
                   WHERE NULLIF(TRIM(x), '') IS NOT NULL) AS emails,
            UPPER(TRIM(COALESCE(NULLIF(TRIM(e.nric), ''), lp.nric, ''))) AS nric, u.full_name,
            cr.id::text AS run_uuid, cr.course_run_id::text AS run_id, ${currentCourseCodeSql('c')} AS course_code,
            TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd,
            TO_CHAR((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYY-MM-DD') AS today_ymd
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN app_user u ON u.id = e.user_id
       LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
      WHERE e.id::text = $1
      LIMIT 1`, [input.enrollmentId]);
  if (!row) return refuse(404, 'The enrolment was not found.');

  const blocker = upcomingCancelBlocker({ startDate: row.start_ymd, today: row.today_ymd, status: row.status });
  if (blocker) return refuse(409, blocker, { code: 'NOT_UPCOMING' });

  const ref: string | null = /^ENR-/i.test(row.enrolment_ref || '') ? row.enrolment_ref : null;
  const emails: string[] = row.emails || [];
  // A masked NRIC (****567D) is not one person's, and an email can be shared by colleagues: an NRIC
  // decides when the TMS has it in full, the email only when it does not.
  const nric: string = String(row.nric || '').includes('*') ? '' : row.nric;
  const runKeys = [row.run_uuid, row.run_id].filter(Boolean);

  // An application still open would enrol the learner again: the application is what must be cancelled.
  const company = (await hasTable('company_application')) ? (await pool.query(
    `SELECT id::text AS id FROM company_application
      WHERE ca_cancelled_at IS NULL AND course_run_id::text = ANY($1::text[])
        AND (($2::text IS NOT NULL AND TRIM(enrolment_id) = $2)
          OR ($4 <> '' AND UPPER(TRIM(trainee_nric)) = $4)
          OR ($4 = '' AND LOWER(TRIM(trainee_email)) = ANY($3::text[])))
      ORDER BY (TRIM(COALESCE(enrolment_id, '')) = COALESCE($2::text, '')) DESC LIMIT 1`,
    [runKeys, ref, emails, nric])).rows[0] : null;
  const direct = !ref && (await hasTable('da_application')) ? (await pool.query(
    `SELECT application_id FROM da_application
      WHERE course_run_id::text = ANY($1::text[])
        AND (LOWER(TRIM(application_status)) = 'confirm application' OR LOWER(TRIM(application_status)) LIKE 'confirmed%')
        AND (LOWER(TRIM(trainee_email)) = ANY($2::text[]) OR ($3 <> '' AND UPPER(TRIM(trainee_id)) = $3)) LIMIT 1`,
    [runKeys, emails, nric])).rows[0] : null;
  const via = upcomingCancelVia({ hasEnrolmentRef: !!ref, companyApplicationId: company?.id || null, confirmedDirectApplication: !!direct });
  if (via === 'company_application') {
    return refuse(409, 'This learner was enrolled by their company. The Company Application is cancelled instead, because its invoice can cover other learners.',
      { code: 'COMPANY_APPLICATION', applicationId: company.id });
  }
  if (via === 'direct_application') {
    return refuse(409, `This learner has a confirmed Direct Application (${direct.application_id}) that is not enrolled yet, and it would enrol them again. Cancel the application on TPGateway or on Direct Applications.`,
      { code: 'DIRECT_APPLICATION' });
  }

  const allowAttended = input.allowAttended === true;
  const attended = await guardAttendedLearner(
    { run: row.run_uuid, userId: row.user_id, email: row.email, nric: row.nric, enrolmentRef: ref },
    { override: allowAttended, what: 'cancel', who: row.full_name || row.email });
  if (attended.blocked) {
    return refuse(409, attended.message || 'The learner attended the class.', { code: attended.code, presentSessions: attended.presentSessions });
  }

  // Read before anything changes: the clean-up below forgets the invoices.
  const flow = await prepareCancellation({ source: 'Upcoming Enrolment', cancelledBy: input.cancelledBy || 'TMS staff', enrollmentId: row.id });

  // 1. TPGateway first. A refusal stops here: the learner stays enrolled and nothing has changed.
  const warnings: string[] = [];
  let tpgateway: string;
  let cancelledRef = ref;
  let removedGrantInvoices: string[] = [];
  let invoiceWarnings: string[] = [];
  let tpgNone = false;
  let takenOffGoogle = false;
  if (ref) {
    const done = await cancelEnrolmentWithCleanup({ enrolmentId: ref, courseRunId: row.run_id, allowAttended, acceptAlreadyCancelled: true, alertFinance: false });
    if (!done.body.success) {
      return refuse(done.status >= 400 ? done.status : 502, `TPGateway did not cancel the enrolment (${errorText(done.body.error)}). Nothing was changed.`, { code: done.body.code });
    }
    removedGrantInvoices = (done.body.deletedGrantInvoices as string[]) || [];
    invoiceWarnings = (done.body.qbWarnings as string[]) || [];
    takenOffGoogle = Number((done.body.calendarAttendeeRemoved as { removed?: number } | undefined)?.removed) > 0;
    tpgateway = `Enrolment ${ref} is cancelled on TPGateway.`;
  } else if (isStorefrontCourseCode(row.course_code)) {
    tpgateway = 'This class is not on TPGateway.';
    tpgNone = true;
  } else {
    // No enrolment ID on the TMS: SSG is asked whether there is one to cancel.
    const done = await cancelEnrolmentForLearnerOnRun(row.run_uuid, { userId: row.user_id, email: row.email }, { allowAttended });
    if (done.status === 'blocked_attended') return refuse(409, done.message, { code: done.code });
    if (done.status === 'error') return refuse(502, `TPGateway did not cancel the enrolment (${done.message}). Nothing was changed.`);
    cancelledRef = done.status === 'synced' ? done.enrolmentRef || null : null;
    tpgateway = done.status === 'synced' ? done.message : 'The learner had no enrolment on TPGateway.';
    tpgNone = done.status !== 'synced';
  }

  const steps: CancelStep[] = [{ key: 'tpg', label: 'TPGateway enrolment', ref: cancelledRef, result: tpgNone ? 'none' : 'done', detail: tpgateway }];
  if (flow) {
    if (cancelledRef && !flow.enrolmentRef) {
      // SSG held an enrolment the TMS did not know: its invoices are looked up by it now.
      flow.enrolmentRef = cancelledRef;
      flow.invoices = distinctInvoices((await loadEnrolmentRecords([cancelledRef])).get(cancelledRef.toUpperCase())?.invoices || []);
    }
    await startCancellation(flow, steps);
  }

  // 2. The TMS: off the class list, and so off the Admin Calendar.
  await pool.query(`UPDATE enrollment SET enrolment_status = 'Admin Removed', updated_at = NOW() WHERE id::text = $1`, [row.id]);
  if (cancelledRef) {
    if (await hasTable('ssg_enrolment_record')) {
      await pool.query(`UPDATE ssg_enrolment_record SET status = 'Cancelled', updated_at = NOW() WHERE enrolment_reference = $1`, [cancelledRef]);
    }
    await pool.query(`UPDATE ssg_enrolments SET enrolment_status = 'Cancelled' WHERE enrolment_id = $1`, [cancelledRef]);
  }
  // The learner's registration form for the class: a form still open keeps them on it, bills and emails them.
  await ensureEnrolmentDetailRequestTable();
  await pool.query(
    `UPDATE enrolment_detail_request r SET status = 'dismissed', updated_at = NOW()
      WHERE r.course_run_uuid::text = $1 AND r.status <> 'dismissed'
        AND (r.enrollment_uuid::text = $2 OR r.user_id::text = $3 OR ($4 <> '' AND UPPER(r.nric) = $4)
          OR ($4 = '' AND LOWER(TRIM(r.email)) = ANY($5::text[])))`,
    [row.run_uuid, row.id, row.user_id, nric, emails]);
  if (row.user_id) {
    await pool.query(`UPDATE app_user SET courses_updated_at = NOW() WHERE id::text = $1`, [row.user_id]).catch(() => undefined);
  }

  steps.push({ key: 'class', label: 'Class and Admin Calendar', ref: row.run_id, result: 'done', detail: 'Learner removed from the class and the TMS Admin Calendar' });

  // 3. Google Calendar follows (no email from Google). A miss never undoes the cancellation.
  // The TPGateway clean-up above updates the event too, so the learner can already be off it here.
  let calendar = takenOffGoogle ? REMOVED_BOTH : 'Removed from the TMS Admin Calendar.';
  const google: CancelStep = { key: 'google', label: 'Google Calendar', ref: null, ...(takenOffGoogle
    ? { result: 'done' as const, detail: REMOVED_GOOGLE }
    : { result: 'none' as const, detail: 'The learner was not a guest of the class event' }) };
  for (const email of emails) {
    const guest = await patchRunAttendee(row.run_uuid, email, 'remove')
      .catch((e) => ({ status: 'skipped' as const, noEvents: false, changed: 0, reason: e instanceof Error ? e.message : String(e) }));
    if (guest.status === 'ok' && guest.changed) {
      calendar = REMOVED_BOTH;
      Object.assign(google, { result: 'done', detail: REMOVED_GOOGLE });
    } else if (guest.status !== 'ok' && !guest.noEvents) {
      warnings.push(`Google Calendar was not updated (${guest.reason || guest.status}).`);
      Object.assign(google, { result: 'check', detail: `Not updated: ${guest.reason || guest.status}` });
      break;
    }
  }
  steps.push(google);

  // 4. SkillsFuture Credit claim, invoices and grant, then the email to Finance.
  if (!flow) return { status: 200, body: { success: true, tpgateway, calendar, warnings } };
  const settled = await finishCancellation(flow, { before: steps, removedGrantInvoices, invoiceWarnings });
  return { status: 200, body: { success: true, tpgateway, calendar, email: settled.told, warnings: settled.warnings } };
}
