import pool from '../db';
import { cancelClassIfEmpty } from '../class/autoCancelEmptyClasses';
import { googleGuestStep } from '../enrolment/enrolmentCancellation';
import { sfcSteps, type CancelStep } from '../enrolment/enrolmentCancellationRule';
import { cleanUpCancelledEnrolment } from '../enrolment/learnerCancellation';
import { findNewDates } from '../enrolment/learnerCancellationDates';
import { learnerItemsHtml, tpgAnswer, type FoundCancellation } from '../enrolment/learnerCancellationRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { displayPersonName } from '../learner/registeredLearner';
import { baseVars } from '../orderIntake/orderIntakeEmail';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { isStopped } from '../sop/workflowStop';
import { readRunEnrolments } from '../ssg/reconcileEnrolmentIds';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { ensureStorefrontClassChangeTable } from './storefrontClassChange';
import { FOLLOW_UP_EVERY_MS, FOLLOW_UP_MAX_TRIES, FOLLOW_UP_RETRY_MINUTES, claimNoteHtml, otherDatesHtml, refundHtml, type WithdrawalFollowUp } from './withdrawalFollowUpRule';
import { cancelWithdrawnLearnerSfcClaims } from './withdrawalSfcClaim';

/**
 * Withdrawal Subflow, the part after the website has its answer (user request, 2027-01-02; rule:
 * ./withdrawalFollowUpRule.ts): the website waits at most 45 seconds and the learner is on the page, so the
 * invoices, the grant, the email to Finance and the learner's one email are done here, in the background.
 *
 * The work is kept on the request's row (storefront_class_change.follow_up) and is started at once; the
 * watcher below finishes what a restart of the app, QuickBooks or Gmail held up. It is not a Scheduler job.
 * The learner is emailed once: the row is claimed before the send. The chart CLASS_WITHDRAWAL_PHASES draws it.
 */
const KEY = 'learner_withdrawal';
const text = (v: unknown): string => String(v ?? '').trim();
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

interface Row {
  id: string; learner_name: string | null; learner_email: string; current_run_id: string; order_ref: string | null; net_amount_paid: string | null;
  sfc_claimed: string | null; refund_amount: string | null; follow_up: WithdrawalFollowUp; follow_up_steps: CancelStep[] | null; follow_up_cleaned_at: Date | null;
}

/** Keep the work on the request, then start it. False: it could not be kept, so the website sends its own email. */
export async function queueWithdrawalFollowUp(changeId: string, followUp: WithdrawalFollowUp): Promise<boolean> {
  try {
    await pool.query(`UPDATE storefront_class_change SET follow_up = $2::jsonb, updated_at = NOW() WHERE id::text = $1 AND follow_up IS NULL`, [changeId, JSON.stringify(followUp)]);
  } catch (e) {
    console.error('[withdrawal-follow-up] not kept:', errorText(e));
    return false;
  }
  setImmediate(() => { void followUpWithdrawal(changeId).catch((e) => console.error('[withdrawal-follow-up]', errorText(e))); });
  return true;
}

/** A repeated request of the website: the TMS has this learner's email in hand (or has sent it). */
export async function tmsEmailsWithdrawal(changeId: string): Promise<boolean> {
  return !!(await pool.query(`SELECT 1 FROM storefront_class_change WHERE id::text = $1 AND follow_up IS NOT NULL`, [changeId])).rowCount;
}

/** The learner, read from the records: the NRIC is never kept on the request. */
async function loadFound(row: Row): Promise<FoundCancellation | null> {
  const f = row.follow_up;
  const r = (await pool.query(
    `SELECT cr.course_id::text AS course_id, TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd, x.user_id, x.name, x.nric, x.emails,
            (SELECT s.learner_nric FROM ssg_enrolment_record s WHERE UPPER(s.enrolment_reference) = UPPER($3) LIMIT 1) AS ssg_nric,
            (SELECT s.learner_name FROM ssg_enrolment_record s WHERE UPPER(s.enrolment_reference) = UPPER($3) LIMIT 1) AS ssg_name
       FROM course_run cr LEFT JOIN LATERAL (
         SELECT e.user_id::text AS user_id, u.full_name AS name, COALESCE(NULLIF(TRIM(e.nric), ''), lp.nric) AS nric,
                ARRAY[e.email, u.email, u.secondary_email] || COALESCE(u.additional_emails, '{}') AS emails
           FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
          WHERE e.id::text = ANY($2::text[]) ORDER BY (e.enrolment_id IS NOT NULL) DESC LIMIT 1) x ON TRUE
      WHERE cr.id::text = $1`, [f.runUuid, f.enrollmentIds, f.enrolmentRef || ''])).rows[0];
  if (!r) return null;
  const emails = [...new Set([row.learner_email, ...(r.emails || [])].map((e) => text(e).toLowerCase()).filter(Boolean))];
  return {
    runUuid: f.runUuid, runId: row.current_run_id, courseId: r.course_id, startDate: r.start_ymd, name: text(r.ssg_name) || text(r.name) || text(row.learner_name),
    emails, nric: text(r.nric) || text(r.ssg_nric) || null, userId: r.user_id || null, ref: f.enrolmentRef, enrollmentIds: f.enrollmentIds,
    changedAt: null, cause: 'enrolment', where: 'TMS',
  };
}

/** Everything that goes with the enrolment. A live enrolment on TPGateway keeps its invoices: staff cancel it first. */
async function settle(row: Row, found: FoundCancellation): Promise<CancelStep[]> {
  const f = row.follow_up;
  let state = f.tpgStatus === 'synced' && found.ref ? 'cancelled' : 'unknown';
  let ref = found.ref;
  if (state !== 'cancelled') {
    const answer = tpgAnswer(await readRunEnrolments(f.runUuid).catch(() => null), { nric: found.nric, ref });
    state = answer.state;
    ref = answer.ref || ref;
  }
  if (state === 'cancelled' && ref) {
    return cleanUpCancelledEnrolment(found, ref, { source: 'Withdrawal Form', cancelledBy: 'the learner, on the website\'s Withdrawal Form', classCancelled: f.classCancelled });
  }
  const none = state === 'none' || (!ref && ['skipped_no_enrolment_id', 'not_found'].includes(f.tpgStatus));
  const run = (await pool.query(`SELECT TO_CHAR(end_date, 'YYYY-MM-DD') AS d FROM course_run WHERE id::text = $1`, [f.runUuid])).rows[0];
  return [
    none ? { key: 'tpg', label: 'TPGateway enrolment', ref: null, result: 'none', detail: 'No enrolment on TPGateway' }
      : { key: 'tpg', label: 'TPGateway enrolment', ref, result: 'check', detail: 'TPGateway has not cancelled the enrolment: cancel it there, then cancel its invoices' },
    { key: 'class', label: 'Class and Admin Calendar', ref: found.runId, result: 'done', detail: 'Learner removed from the class and the TMS Admin Calendar' },
    await googleGuestStep(f.runUuid, found.emails, f.classCancelled),
    ...sfcSteps(await cancelWithdrawnLearnerSfcClaims({
      runUuid: f.runUuid, courseRunId: found.runId, email: row.learner_email, userId: found.userId, learnerName: found.name,
      startDate: found.startDate, endDate: run?.d || null, formSfcClaimed: row.sfc_claimed, nric: found.nric,
    }, true, { notifyLearner: false })),
  ];
}

async function emailLearner(row: Row, found: FoundCancellation, steps: CancelStep[]): Promise<void> {
  const templates = await loadOrderEmailTemplates();
  const own = splitAddresses(templates[KEY].cc).valid;
  const to = row.learner_email.toLowerCase();
  const cc = ccWithTeams(KEY, own.length ? own : splitAddresses(templates.learner_cancellation.cc).valid, await loadStaffTeams(), [to]);
  const c = (await pool.query(
    `SELECT c.title, ${currentCourseCodeSql('c')} AS code, TO_CHAR(cr.end_date, 'YYYY-MM-DD') AS end_ymd FROM course_run cr JOIN course c ON c.id = cr.course_id WHERE cr.id::text = $1`, [found.runUuid])).rows[0];
  // The website may be busy: the learner still gets the email, without other dates.
  const dates = await findNewDates({ courseId: found.courseId, start: found.startDate, end: c?.end_ymd || null })
    .catch((e) => { console.warn('[withdrawal-follow-up] other dates not read:', errorText(e)); return { dates: [], link: null }; });
  const mail = renderOrderEmail(templates[KEY], {
    ...(await baseVars({ orderNumber: row.order_ref || '', courseTitle: text(c?.title), courseCode: text(c?.code), startDate: found.startDate, endDate: c?.end_ymd || null, courseRunId: found.runId })),
    HOW_WITHDRAWN: 'As you asked on the Withdrawal Form',
    LEARNER_NAME: displayPersonName(found.name) || 'Learner', ENROLMENT_ID: found.ref || '-',
    CANCELLED_ITEMS: learnerItemsHtml(steps, { runId: found.runId, cause: 'enrolment' }), CLAIM_NOTE: claimNoteHtml(steps),
    REFUND_DETAILS: refundHtml({ orderRef: row.order_ref, netAmountPaid: row.net_amount_paid, sfcClaimed: row.sfc_claimed, refundAmount: row.refund_amount }),
    OTHER_DATES: otherDatesHtml(dates.dates, dates.link),
  });
  const claimed = await pool.query(
    `UPDATE storefront_class_change SET learner_emailed_at = NOW(), learner_email_to = $2, learner_email_cc = $3 WHERE id::text = $1 AND learner_emailed_at IS NULL`,
    [row.id, to, cc.join(', ')]);
  if (!claimed.rowCount) return;
  let sent: { ok: boolean; error?: string };
  try {
    sent = await sendViaGmailOAuth({ to, cc, subject: mail.subject, html: mail.html });
  } catch (e) {
    sent = { ok: false, error: errorText(e) };
  }
  if (!sent.ok) {
    await pool.query(`UPDATE storefront_class_change SET learner_emailed_at = NULL WHERE id::text = $1`, [row.id]);
    throw new Error(`The learner was not emailed: ${sent.error || 'no reason given'}`);
  }
  // The separate "claim cancelled" email is not needed any more.
  await pool.query(`UPDATE withdrawal_sfc_cancel SET learner_notified_at = NOW() WHERE learner_notified_at IS NULL AND cancelled_at IS NOT NULL AND claim_id = ANY($1::text[])`,
    [steps.filter((s) => s.key === 'sfc' && s.ref).map((s) => s.ref!.toUpperCase())]).catch(() => undefined);
}

/** One request, one try. Two callers never work on the same one: the row is claimed first. */
export async function followUpWithdrawal(changeId: string): Promise<'done' | 'busy' | 'stopped' | 'failed'> {
  if (await isStopped(`change:${changeId}`)) return 'stopped';
  const row = (await pool.query<Row>(
    `UPDATE storefront_class_change SET follow_up_started_at = NOW(), follow_up_tries = follow_up_tries + 1
      WHERE id::text = $1 AND follow_up IS NOT NULL AND learner_emailed_at IS NULL AND follow_up_tries < ${FOLLOW_UP_MAX_TRIES}
        AND (follow_up_started_at IS NULL OR follow_up_started_at < NOW() - INTERVAL '${FOLLOW_UP_RETRY_MINUTES} minutes')
      RETURNING *, id::text AS id`, [changeId])).rows[0];
  if (!row) return 'busy';
  try {
    const found = await loadFound(row);
    if (!found) throw new Error('The class is not in the TMS any more');
    let steps = row.follow_up_steps || [];
    if (!row.follow_up_cleaned_at) {
      steps = await settle(row, found);
      // Nobody left: the class and its calendar events go too (user rule, 2027-01-02).
      const emptied = await cancelClassIfEmpty(found.runUuid);
      if (emptied) steps = [...steps, emptied];
      await pool.query(`UPDATE storefront_class_change SET follow_up_steps = $2::jsonb, follow_up_cleaned_at = NOW() WHERE id::text = $1`, [row.id, JSON.stringify(steps)]);
    }
    await emailLearner(row, found, steps);
    await pool.query(`UPDATE storefront_class_change SET follow_up_error = NULL, updated_at = NOW() WHERE id::text = $1`, [row.id]);
    return 'done';
  } catch (e) {
    console.error(`[withdrawal-follow-up] ${row.id}:`, errorText(e));
    await pool.query(`UPDATE storefront_class_change SET follow_up_error = $2, updated_at = NOW() WHERE id::text = $1`, [row.id, errorText(e)]).catch(() => undefined);
    return 'failed';
  }
}

/** What is still open from the last 7 days. */
export async function finishOpenWithdrawals(): Promise<number> {
  await ensureStorefrontClassChangeTable();
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id::text AS id FROM storefront_class_change
      WHERE kind = 'withdrawal' AND follow_up IS NOT NULL AND learner_emailed_at IS NULL AND follow_up_tries < ${FOLLOW_UP_MAX_TRIES}
        AND received_at > NOW() - INTERVAL '7 days' AND (follow_up_started_at IS NULL OR follow_up_started_at < NOW() - INTERVAL '${FOLLOW_UP_RETRY_MINUTES} minutes')
      ORDER BY received_at LIMIT 10`);
  for (const r of rows) await followUpWithdrawal(r.id);
  return rows.length;
}

const g = globalThis as unknown as { __withdrawalFollowUps?: boolean };
/** Started once per process by instrumentation.ts, where the Scheduler runs (never on a developer's machine). */
export function startWithdrawalFollowUps(): void {
  if (g.__withdrawalFollowUps) return;
  g.__withdrawalFollowUps = true;
  const arm = () => { (setTimeout(() => { void tick(); }, FOLLOW_UP_EVERY_MS) as { unref?: () => void }).unref?.(); };
  const tick = async () => {
    await finishOpenWithdrawals().catch((e) => console.warn('[withdrawal-follow-up] watcher:', errorText(e)));
    arm();
  };
  arm();
}
