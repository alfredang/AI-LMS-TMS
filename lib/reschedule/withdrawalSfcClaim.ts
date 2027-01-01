import pool from '../db';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { baseVars } from '../orderIntake/orderIntakeEmail';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { cancelSfcClaim } from '../ssg/sfcClaimCancel';
import { lookupSfcClaim } from '../ssg/sfcClaimLookup';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { maskNric } from './storefrontClassChangeRule';
import {
  formSaysSfcClaimed, learnerSfcClaims, sfcCancelPlan, sfcNoticeDue, withdrawalSfcCancelCode, withdrawalSfcCancelEnabled,
  WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL,
  type LearnerSfcClaim, type SfcClaimCandidate, type SfcClaimOutcome, type WithdrawalSfcResult,
} from './withdrawalSfcClaimRule';

/**
 * Withdrawal Subflow: cancel the withdrawn learner's SkillsFuture Credit claim and tell them
 * (user rule 2026-12-21; rule: ./withdrawalSfcClaimRule.ts). Called by withdrawLearner once the
 * learner is off the class. Never throws: the withdrawal is done whatever happens here, and what
 * could not be done is said in What happened for Finance.
 *
 * Table `withdrawal_sfc_cancel` (twin: database/migrations/withdrawal_sfc_cancel.sql, created on
 * first use) keeps one row per claim: it is what stops a repeated request cancelling or emailing twice.
 */

let ready: Promise<void> | null = null;
export function ensureWithdrawalSfcCancelTable(): Promise<void> {
  if (!ready) {
    ready = pool.query(WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export interface WithdrawnLearner {
  runUuid: string;
  /** SSG course run ID. */
  courseRunId: string;
  /** The email on the Withdrawal Form: the learner's email is sent to it. */
  email: string;
  userId?: string | null;
  learnerName?: string | null;
  startDate: string | null;
  endDate: string | null;
  /** The form's "SkillsFuture Credit claimed" answer. */
  formSfcClaimed?: string | null;
  /** The learner's full NRIC when it is known: a claim of someone else under the same email is then left alone. */
  nric?: string | null;
}

const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();
const upper = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

/**
 * A table or a claim column a tenant has not created yet (they are added on first use of the form
 * or the flow that fills them) holds no claim: not an error.
 */
async function rowsOrNone(sql: string, params: unknown[], what: string): Promise<any[]> {
  try {
    return (await pool.query(sql, params)).rows;
  } catch (e: any) {
    if (!['42P01', '42703'].includes(e?.code)) console.warn(`[withdrawal-sfc] ${what} could not be read: ${e?.message || e}`);
    return [];
  }
}

/**
 * Every SkillsFuture Credit claim ID the TMS holds for this learner on this class. The learner is
 * matched by every email of their account (the form's, the account's, secondary and additional) and
 * by their NRIC, because an application is often under another email than the one on the form.
 */
export async function findLearnerSfcClaims(l: WithdrawnLearner): Promise<{ claims: LearnerSfcClaim[]; sfec: string[] }> {
  const emails = new Set<string>([lower(l.email)].filter(Boolean));
  if (l.userId) {
    const acc = await rowsOrNone(
      `SELECT email, secondary_email, COALESCE(additional_emails, '{}') AS more FROM app_user WHERE id::text = $1`, [l.userId], 'the learner account');
    for (const a of acc) [a.email, a.secondary_email, ...(a.more || [])].forEach((e) => { if (lower(e)) emails.add(lower(e)); });
  }
  const emailList = [...emails];

  // The learner's NRIC, from their place on the class and their SSG enrolment for the run.
  const own = upper(l.nric).includes('*') ? '' : upper(l.nric);
  const nricRows = own ? [{ nric: own }] : [
    ...await rowsOrNone(
      `SELECT e.nric FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
        WHERE e.course_run_id::text = $1 AND (LOWER(e.email) = ANY($2::text[]) OR LOWER(u.email) = ANY($2::text[]) OR e.user_id::text = $3)`,
      [l.runUuid, emailList, l.userId || ''], 'the enrolment'),
    ...await rowsOrNone(
      `SELECT learner_nric AS nric FROM ssg_enrolment_record WHERE course_run_id = $1 AND LOWER(learner_email) = ANY($2::text[])`,
      [l.courseRunId, emailList], 'the SSG enrolment record'),
  ];
  const nrics = [...new Set(nricRows.map((r) => upper(r.nric)).filter((n) => n && !n.includes('*')))];

  const has = (col: string) => `NULLIF(TRIM(COALESCE(${col}, '')), '') IS NOT NULL`;
  const found: SfcClaimCandidate[] = [
    ...(await rowsOrNone(
      `SELECT sfc_claim_id AS claim_id, nric FROM enrolment_detail_request
        WHERE course_run_uuid::text = $1 AND ${has('sfc_claim_id')}
          AND (LOWER(email) = ANY($2::text[]) OR user_id::text = $3 OR UPPER(REPLACE(nric, ' ', '')) = ANY($4::text[]))`,
      [l.runUuid, emailList, l.userId || '', nrics], 'the Personal Form')).map((r) => ({ claimId: r.claim_id, nric: r.nric, source: 'personal_form' as const })),
    ...(await rowsOrNone(
      `SELECT skillsfuture_credit_claim_id AS claim_id, trainee_id AS nric FROM da_application
        WHERE course_run_id::text = $1 AND ${has('skillsfuture_credit_claim_id')}
          AND (LOWER(trainee_email) = ANY($2::text[]) OR UPPER(REPLACE(COALESCE(trainee_id, ''), ' ', '')) = ANY($3::text[]))`,
      [l.courseRunId, emailList, nrics], 'the Direct Application')).map((r) => ({ claimId: r.claim_id, nric: r.nric, source: 'direct_application' as const })),
    ...(await rowsOrNone(
      `SELECT skillsfuture_credit_claim_id AS claim_id, trainee_nric AS nric FROM company_application
        WHERE course_run_id::text = $1 AND ${has('skillsfuture_credit_claim_id')}
          AND (LOWER(trainee_email) = ANY($2::text[]) OR UPPER(REPLACE(COALESCE(trainee_nric, ''), ' ', '')) = ANY($3::text[]))`,
      [l.courseRunId, emailList, nrics], 'the Company Application')).map((r) => ({ claimId: r.claim_id, nric: r.nric, source: 'company_application' as const })),
  ];
  const candidates = own ? found.filter((c) => !c.nric || upper(c.nric).includes('*') || upper(c.nric) === own) : found;
  // A masked NRIC cannot be sent to SSG: it is not an NRIC.
  for (const c of candidates) if (String(c.nric ?? '').includes('*')) c.nric = null;
  return learnerSfcClaims(candidates, nrics.length === 1 ? nrics[0] : null);
}

async function saveAttempt(l: WithdrawnLearner, claim: LearnerSfcClaim, outcome: SfcClaimOutcome, code: string): Promise<void> {
  await pool.query(
    `INSERT INTO withdrawal_sfc_cancel (claim_id, course_run_id, learner_email, nric_masked, source, cancel_code, status, message, cancelled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $7 = 'cancelled' THEN NOW() END)
     ON CONFLICT (claim_id) DO UPDATE SET
       status = CASE WHEN withdrawal_sfc_cancel.cancelled_at IS NOT NULL THEN withdrawal_sfc_cancel.status ELSE EXCLUDED.status END,
       message = CASE WHEN withdrawal_sfc_cancel.cancelled_at IS NOT NULL THEN withdrawal_sfc_cancel.message ELSE EXCLUDED.message END,
       cancelled_at = COALESCE(withdrawal_sfc_cancel.cancelled_at, EXCLUDED.cancelled_at),
       attempts = withdrawal_sfc_cancel.attempts + 1, updated_at = NOW()`,
    [claim.claimId.toUpperCase(), l.courseRunId, lower(l.email), maskNric(claim.nric), claim.source, code, outcome.status, outcome.message.slice(0, 500)],
  ).catch((e) => console.warn(`[withdrawal-sfc] ${claim.claimId}: attempt not recorded: ${e?.message || e}`));
}

/** One claim: read it from SSG, cancel it when the rule says so. */
async function cancelOne(l: WithdrawnLearner, claim: LearnerSfcClaim, courseCodes: string[], enabled: boolean, code: string): Promise<SfcClaimOutcome> {
  const key = claim.claimId.toUpperCase();
  const earlier = (await rowsOrNone(`SELECT 1 FROM withdrawal_sfc_cancel WHERE claim_id = $1 AND cancelled_at IS NOT NULL`, [key], 'the cancel record'))[0];
  if (earlier) return { claimId: claim.claimId, status: 'cancelled', message: 'cancelled earlier by this flow' };

  const fact = enabled && claim.nric ? await lookupSfcClaim(claim.claimId, claim.nric) : null;
  const plan = sfcCancelPlan(claim, fact, courseCodes, enabled);
  let outcome: SfcClaimOutcome;
  if (!plan.cancel) {
    outcome = plan.outcome;
  } else {
    const done = await cancelSfcClaim(claim.claimId, claim.nric as string, code);
    outcome = done.ok
      ? { claimId: claim.claimId, status: 'cancelled', message: `cancelled on SSG (code ${code})` }
      : { claimId: claim.claimId, status: 'not_cancelled', message: done.reason };
  }
  await saveAttempt(l, claim, outcome, code);
  if (outcome.status === 'cancelled' || outcome.status === 'already_cancelled') {
    // The Personal Form keeps SSG's status of the claim beside its ID.
    await pool.query(
      `UPDATE enrolment_detail_request SET sfc_claim_status = 'Cancelled'
        WHERE course_run_uuid::text = $1 AND UPPER(TRIM(sfc_claim_id)) = $2`, [l.runUuid, key],
    ).catch(() => undefined);
  }
  console.log(`[withdrawal-sfc] run ${l.courseRunId} claim ${claim.claimId}: ${outcome.status} (${outcome.message})`);
  return outcome;
}

/** The learner's email, once per claim: the row is claimed before the send and released when it fails. */
async function notifyLearner(l: WithdrawnLearner, claimId: string, course: { title: string; code: string }): Promise<string> {
  const key = claimId.toUpperCase();
  const claimed = await pool.query(
    `UPDATE withdrawal_sfc_cancel SET learner_notified_at = NOW(), updated_at = NOW()
      WHERE claim_id = $1 AND cancelled_at IS NOT NULL AND learner_notified_at IS NULL RETURNING claim_id`, [key]);
  if (!claimed.rowCount) return 'already emailed';
  const release = () => pool.query(`UPDATE withdrawal_sfc_cancel SET learner_notified_at = NULL WHERE claim_id = $1`, [key]).catch(() => undefined);
  try {
    const template = (await loadOrderEmailTemplates()).withdrawal_sfc_cancelled;
    const teams = await loadStaffTeams().catch(() => ({}));
    const to = lower(l.email);
    const cc = ccWithTeams('withdrawal_sfc_cancelled', splitAddresses(template.cc).valid, teams, [to]);
    const mail = renderOrderEmail(template, {
      ...(await baseVars({ orderNumber: '', courseTitle: course.title, courseCode: course.code, startDate: l.startDate, endDate: l.endDate, courseRunId: l.courseRunId })),
      LEARNER_NAME: String(l.learnerName || '').trim() || 'Learner',
      SFC_CLAIM_ID: claimId,
    });
    const sent = await sendViaGmailOAuth({ to, cc, subject: mail.subject, html: mail.html });
    if (!sent.ok) { await release(); return `NOT emailed (${sent.error || 'the email did not go'})`; }
    return 'emailed';
  } catch (e: any) {
    await release();
    return `NOT emailed (${e?.message || e})`;
  }
}

/**
 * Check the withdrawn learner's SkillsFuture Credit claims, cancel them and tell the learner.
 *
 * `removedNow` false is a repeated request for a learner who was already off the class: only the
 * claims this flow already started on for this class are finished (a claim SSG refused is tried
 * again, an email that did not go is sent), and null is answered when there is none. Nothing new is
 * cancelled then, because a learner who left this class some other way (moved to another class of
 * the course, say) may still need their claim.
 *
 * `notifyLearner: false` (a cancellation by staff, lib/enrolment/enrolmentCancellation.ts) sends the learner nothing.
 */
export async function cancelWithdrawnLearnerSfcClaims(
  l: WithdrawnLearner, removedNow: boolean, options: { notifyLearner?: boolean } = {},
): Promise<WithdrawalSfcResult | null> {
  const result: WithdrawalSfcResult = { outcomes: [], sfec: [], notices: {}, formSaysClaimed: formSaysSfcClaimed(l.formSfcClaimed),
    ...(options.notifyLearner === false ? { toldByWithdrawalEmail: true } : {}) };
  try {
    await ensureWithdrawalSfcCancelTable();
    const found = await findLearnerSfcClaims(l);
    let claims = found.claims;
    if (!removedNow) {
      const started = new Set((await rowsOrNone(
        `SELECT claim_id FROM withdrawal_sfc_cancel WHERE course_run_id = $1`, [l.courseRunId], 'the cancel record')).map((r) => String(r.claim_id)));
      claims = claims.filter((c) => started.has(c.claimId.toUpperCase()));
      if (!claims.length) return null;
    } else {
      result.sfec = found.sfec;
    }
    if (!claims.length) return result;

    const course = (await rowsOrNone(
      `SELECT c.title, c.course_code, c.new_course_code FROM course_run cr JOIN course c ON c.id = cr.course_id WHERE cr.id::text = $1`,
      [l.runUuid], 'the course'))[0] || {};
    const courseCodes = [course.course_code, course.new_course_code].map((c: unknown) => String(c ?? '').trim()).filter(Boolean);
    const enabled = withdrawalSfcCancelEnabled(process.env.WITHDRAWAL_SFC_CANCEL);
    const code = withdrawalSfcCancelCode(process.env.SFC_WITHDRAWAL_CANCEL_CODE);

    for (const claim of claims) {
      const outcome = await cancelOne(l, claim, courseCodes, enabled, code);
      result.outcomes.push(outcome);
      if (options.notifyLearner !== false && sfcNoticeDue(outcome)) {
        result.notices[claim.claimId] = await notifyLearner(l, claim.claimId, {
          title: String(course.title || ''), code: String(course.new_course_code || '').trim() || String(course.course_code || ''),
        });
      }
    }
  } catch (e: any) {
    console.error('[withdrawal-sfc] failed', e);
    result.outcomes.push({ claimId: '(not read)', status: 'not_cancelled', message: `the claim check failed: ${e?.message || e}` });
  }
  return result;
}
