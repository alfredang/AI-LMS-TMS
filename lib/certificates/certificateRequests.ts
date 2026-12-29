/**
 * Certificate Request Agentic Flow: the store and the steps (rule and why: ./certificateRequestRule.ts).
 *
 *   POST /api/external/certificate-request   saves the storefront's form and answers at once, then
 *   processCertificateRequest                finds the enrolment, checks it, makes the certificate and emails it;
 *   processOpenCertificateRequests           the daily certificate job tries every open request again (class ended
 *                                            since, attendance corrected, learner added to the class, sent by hand).
 *
 * The certificate itself is always made and sent by issueCertificate (lib/services/certificateDelivery.ts), never here.
 * The chart CERTIFICATE_REQUEST_PHASES and the Execution tab (certificateRequests in lib/sop/workflowExecutions.ts)
 * show these steps: change the three together.
 */
import pool from '../db';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { REGISTERED_LEARNER_JOIN_SQL } from '../learner/registeredLearner';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { CertificateIssueError, ensureCertificateDeliveryTable, issueCertificate } from '../services/certificateDelivery';
import { isStopped, notStoppedSql, runStopRequested } from '../sop/workflowStop';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../staffTeams/staffTeamRule';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import {
  CERTIFICATE_REQUEST_EMAIL, CERTIFICATE_REQUEST_RETRY_DAYS, CERTIFICATE_REQUEST_SCHEMA_SQL, CERTIFICATE_RESEND_HOURS,
  certificateRequestItemsHtml, matchCertificateRequest, outcomeOfRefusal,
  type CertificateRequestCandidate, type CertificateRequestInput, type CertificateRequestState, type CertificateRequestStep,
} from './certificateRequestRule';

const KEY = CERTIFICATE_REQUEST_EMAIL;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

let ready: Promise<void> | null = null;
/** Twin: database/migrations/certificate_request.sql. */
export function ensureCertificateRequestTable(): Promise<void> {
  ready ??= pool.query(CERTIFICATE_REQUEST_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

/** Save one form. The same storefront form sent again (its hourly retry) never makes a second request. */
export async function saveCertificateRequest(r: CertificateRequestInput): Promise<{ id: string; created: boolean }> {
  await ensureCertificateRequestTable();
  const { rows } = await pool.query(
    `INSERT INTO certificate_request (source_site, source_id, learner_name, email, course_title, course_code, start_date, end_date, submitted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, $9)
     ON CONFLICT (source, source_site, source_id) DO UPDATE SET updated_at = certificate_request.updated_at
     RETURNING id::text, (xmax = 0) AS created`,
    [r.sourceSite, r.sourceId, r.learnerName, r.email, r.courseTitle, r.courseCode, r.startDate, r.endDate, r.submittedAt]);
  return { id: rows[0].id, created: rows[0].created === true };
}

/**
 * Enrolments of the course on the form that could be the learner's: those on classes that overlap the dates,
 * and those carrying the email on the form, whatever the dates. The code decides the course (current or
 * retired); a code the TMS does not know falls back to the exact title.
 */
export async function loadCertificateRequestCandidates(r: CertificateRequestInput): Promise<CertificateRequestCandidate[]> {
  await ensureEnrolmentDetailRequestTable();
  const { rows } = await pool.query(
    `WITH by_code AS (
       SELECT id FROM course WHERE UPPER(BTRIM(course_code)) = $1 OR UPPER(BTRIM(COALESCE(new_course_code, ''))) = $1
     ), wanted AS (
       SELECT id FROM by_code
       UNION SELECT id FROM course WHERE NOT EXISTS (SELECT 1 FROM by_code) AND LOWER(BTRIM(title)) = LOWER($2)
     )
     SELECT e.id::text AS enrollment_id, cr.course_run_id::text AS course_run_id, e.enrolment_status::text AS enrolment_status,
            cr.start_date::text AS start_date, cr.end_date::text AS end_date,
            ARRAY[au.full_name, reg.ssg_name] AS names,
            ARRAY[au.email, au.secondary_email, e.email, reg.ssg_email] || COALESCE(au.additional_emails, '{}') AS emails
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       LEFT JOIN app_user au ON au.id = e.user_id
       ${REGISTERED_LEARNER_JOIN_SQL}
      WHERE e.course_id IN (SELECT id FROM wanted) AND cr.is_deleted IS NOT TRUE
        AND ((cr.start_date <= $4::date AND COALESCE(cr.end_date, cr.start_date) >= $3::date)
             OR $5 = ANY (ARRAY(SELECT LOWER(BTRIM(x)) FROM unnest(ARRAY[au.email, au.secondary_email, e.email] || COALESCE(au.additional_emails, '{}')) x)))
      LIMIT 500`,
    [r.courseCode, r.courseTitle, r.startDate, r.endDate, r.email]);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  return rows.map((x) => ({ enrollmentId: x.enrollment_id, courseRunId: x.course_run_id, startDate: x.start_date, endDate: x.end_date,
    names: list(x.names), emails: list(x.emails), enrolmentStatus: x.enrolment_status }));
}

export interface CertificateRequestOutcome {
  state: CertificateRequestState;
  step: CertificateRequestStep | null;
  reason: string | null;
  enrollmentId?: string | null;
  courseRunId?: string | null;
  matchedBy?: 'email' | 'name' | null;
  sentAt?: Date | null;
}

const toInput = (row: any): CertificateRequestInput => ({
  sourceSite: row.source_site, sourceId: Number(row.source_id), learnerName: row.learner_name, email: row.email,
  courseTitle: row.course_title, courseCode: row.course_code, startDate: row.start_day, endDate: row.end_day, submittedAt: null,
});

/** Find the class, check it, make and email the certificate. `dryRun` stops before anything is made or sent. */
async function carryOut(id: string | null, r: CertificateRequestInput, receivedAt: Date, dryRun: boolean): Promise<CertificateRequestOutcome> {
  await ensureCertificateDeliveryTable();
  const match = matchCertificateRequest(r, await loadCertificateRequestCandidates(r));
  if (match.kind !== 'match') {
    // Staff sent it by hand to the address on the form, for this course: nothing is left to do.
    const byHand = (await pool.query(
      `SELECT d.sent_at, d.enrollment_id::text AS enrollment_id, cr.course_run_id::text AS course_run_id
         FROM certificate_delivery_log d JOIN enrollment e ON e.id = d.enrollment_id JOIN course c ON c.id = e.course_id
         LEFT JOIN course_run cr ON cr.id = e.course_run_id
        WHERE d.status = 'sent' AND d.sent_at >= $1 AND LOWER(d.recipient_email) = $2
          AND $3 IN (UPPER(BTRIM(c.course_code)), UPPER(BTRIM(COALESCE(c.new_course_code, ''))))
        ORDER BY d.sent_at DESC LIMIT 1`, [receivedAt, r.email, r.courseCode])).rows[0];
    if (byHand) return { state: 'sent', step: null, reason: 'Sent by staff', enrollmentId: byHand.enrollment_id, courseRunId: byHand.course_run_id, sentAt: byHand.sent_at };
    return { state: 'review', step: 'match', reason: match.reason };
  }

  const found = { enrollmentId: match.candidate.enrollmentId, courseRunId: match.candidate.courseRunId, matchedBy: match.by };
  const before = (await pool.query(
    `SELECT EXISTS (SELECT 1 FROM certificate_delivery_log WHERE enrollment_id = $1::uuid) AS tried,
            EXISTS (SELECT 1 FROM certificate_delivery_log WHERE enrollment_id = $1::uuid AND status = 'uncertain' AND created_at >= $2) AS uncertain,
            (SELECT MAX(sent_at) FROM certificate_delivery_log WHERE enrollment_id = $1::uuid AND status = 'sent'
                AND (sent_at >= $2 OR sent_at > NOW() - ($3::int * INTERVAL '1 hour'))) AS sent_at,
            (SELECT certificate ~* '^https?://' FROM enrollment WHERE id = $1::uuid) AS has_certificate`,
    [found.enrollmentId, receivedAt, CERTIFICATE_RESEND_HOURS])).rows[0];
  if (before.sent_at) return { ...found, state: 'sent', step: null, reason: 'The certificate was already emailed, so it was not sent twice', sentAt: before.sent_at };
  // Gmail did not say whether this request's email went: never send it again without a person checking.
  if (before.uncertain) return { ...found, state: 'review', step: 'email', reason: 'Gmail did not confirm that the certificate email went. Check the Sent folder; if it is not there, send it again from the class page.' };
  try {
    const result = await issueCertificate({
      enrollmentId: found.enrollmentId, sendEmail: true, resend: before.tried === true, dryRun,
      // A certificate already issued (by the daily job or by staff) is only sent again; a new one must pass the full check.
      eligibilityMode: before.has_certificate ? 'manual' : 'standard',
      requestSource: 'certificate-request', requestReason: `Certificate Request form${id ? ` ${id}` : ''}`,
    });
    if (result.status === 'email_failed') return { ...found, state: 'review', step: 'email', reason: `The certificate is made, but the email did not go: ${result.error || 'no reason given'}` };
    return { ...found, state: dryRun ? 'received' : 'sent', step: null, reason: null, sentAt: dryRun ? null : new Date() };
  } catch (e) {
    if (e instanceof CertificateIssueError) return { ...found, ...outcomeOfRefusal(e.code), reason: e.message };
    return { ...found, state: 'review', step: 'certificate', reason: errorText(e) };
  }
}

/** What would happen to this request, changing nothing. */
export const previewCertificateRequest = (r: CertificateRequestInput) => carryOut(null, r, new Date(), true);

/** To the template's To list, else the Operations team; Cc its Cc list. Never to the person on the form. */
async function tellStaff(r: CertificateRequestInput, reason: string): Promise<string | null> {
  try {
    const template = (await loadOrderEmailTemplates())[KEY];
    const teams = await loadStaffTeams();
    const own = splitAddresses(template.to).valid;
    const to = own.length ? own : (teams[EMAIL_TEAM_TO_FALLBACK[KEY]] || []).map((m) => m.email);
    if (!to.length) return 'there is no address in the template and nobody in the Operations team (Company Setting → Teams)';
    const company = await getTrainingPartnerIdentifiers().catch(() => null);
    const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
    const mail = renderOrderEmail(template, {
      LEARNER_NAME: r.learnerName, LEARNER_EMAIL: r.email, COURSE_TITLE: r.courseTitle, COURSE_CODE: r.courseCode,
      COURSE_DATES: r.startDate === r.endDate ? r.startDate : `${r.startDate} to ${r.endDate}`, REASON: reason,
      ITEMS: certificateRequestItemsHtml(r, reason), SITE_LINK: site, COMPANY_NAME: company?.name || company?.companyShortname || '',
    });
    const sent = await sendViaGmailOAuth({ to: to.join(', '), cc: ccWithTeams(KEY, splitAddresses(template.cc).valid, teams, to), subject: mail.subject, html: mail.html });
    return sent.ok ? null : sent.error || 'the email did not go';
  } catch (e) { return errorText(e); }
}

/** Work on one saved request. One caller at a time per request; a finished or stopped one is left alone. */
export async function processCertificateRequest(id: string): Promise<CertificateRequestState | null> {
  await ensureCertificateRequestTable();
  if (await isStopped(`cert:${id}`)) return null;
  const row = (await pool.query(
    `UPDATE certificate_request SET claimed_at = NOW(), attempts = attempts + 1
      WHERE id = $1::uuid AND state <> 'sent' AND (claimed_at IS NULL OR claimed_at < NOW() - INTERVAL '15 minutes')
      RETURNING *, start_date::text AS start_day, end_date::text AS end_day`, [id])).rows[0];
  if (!row) return null;
  const r = toInput(row);
  const out = await carryOut(id, r, row.created_at, false)
    .catch((e): CertificateRequestOutcome => ({ state: 'received', step: 'match', reason: errorText(e) }));   // a database fault: tried again
  await pool.query(
    `UPDATE certificate_request SET state = $2, step = $3, reason = $4, enrollment_id = $5::uuid, course_run_id = $6, matched_by = $7,
            matched_at = CASE WHEN $5::uuid IS NULL THEN NULL ELSE COALESCE(matched_at, NOW()) END,
            certificate_sent_at = $8, claimed_at = NULL, updated_at = NOW()
      WHERE id = $1::uuid`,
    [id, out.state, out.step, out.reason, out.enrollmentId ?? null, out.courseRunId ?? null, out.matchedBy ?? null, out.sentAt ?? null]);
  // Staff hear about a stopped request once, and again only when the reason changes.
  if (out.state === 'review' && out.reason && row.alerted_reason !== out.reason) {
    const problem = await tellStaff(r, out.reason);
    if (problem) console.error(`[certificate-request] ${id}: staff not emailed: ${problem}`);
    else await pool.query(`UPDATE certificate_request SET alerted_reason = $2, alerted_at = NOW() WHERE id = $1::uuid`, [id, out.reason]);
  }
  console.log(`[certificate-request] ${id}: ${out.state}${out.step ? ` at ${out.step}` : ''}`);
  return out.state;
}

/** The storefront is answered first: making a certificate takes longer than a form post should wait. */
export function processCertificateRequestSoon(id: string): void {
  setImmediate(() => { processCertificateRequest(id).catch((e) => console.error(`[certificate-request] ${id}:`, errorText(e))); });
}

/** Every open request of the last 60 days, oldest first: called at the end of the daily certificate job. */
export async function processOpenCertificateRequests(): Promise<{ checked: number; sent: number; open: number }> {
  await ensureCertificateRequestTable();
  const { rows } = await pool.query(
    `SELECT id::text AS id FROM certificate_request
      WHERE state <> 'sent' AND created_at > NOW() - ($1::int * INTERVAL '1 day') AND ${await notStoppedSql(`'cert:' || certificate_request.id::text`)}
      ORDER BY created_at LIMIT 200`, [CERTIFICATE_REQUEST_RETRY_DAYS]);
  const out = { checked: 0, sent: 0, open: 0 };
  for (const { id } of rows) {
    if (await runStopRequested()) break;
    const state = await processCertificateRequest(id).catch((e) => { console.error(`[certificate-request] ${id}:`, errorText(e)); return null; });
    out.checked += 1;
    if (state === 'sent') out.sent += 1; else out.open += 1;
  }
  return out;
}
