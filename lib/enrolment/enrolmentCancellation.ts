import pool from '../db';
import { readRunGuests } from '../calendar/runAttendees';
import { syncClassCalendarNow } from '../calendar/triggerClassCalendarSync';
import { formatClassVenue, getTenantDefaultClassVenue } from '../class/classVenue';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { baseVars } from '../orderIntake/orderIntakeEmail';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { cancelWithdrawnLearnerSfcClaims } from '../reschedule/withdrawalSfcClaim';
import { refreshGrantsForEnrolments } from '../services/billingSync';
import { safeDeleteInvoiceByDocNumber, safeDeleteInvoiceById } from '../services/cancelInvoiceSafety';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../staffTeams/staffTeamRule';
import { loadEnrolmentRecords } from './enrolmentTicks';
import { distinctInvoices, shownInvoices, type FoundInvoice } from './enrolmentTicksRule';
import {
  CANCEL_INVOICE_LABEL, ENROLMENT_CANCELLATION_SCHEMA_SQL, cancellationItemsHtml, cancellationSummary, cancellationWarnings,
  grantSteps, invoiceStep, noInvoiceStep, sfcSteps, type CancelStep,
} from './enrolmentCancellationRule';

/**
 * Enrollment Cancellation Agentic Flow (user request, 2026-12-25; rule: enrolmentCancellationRule.ts).
 *
 * The caller cancels the enrolment on TPGateway and takes the learner off the class, the Admin Calendar
 * and the Google Calendar event: Upcoming Enrolment (cancelUpcomingEnrolment.ts) and Company Applications
 * (/api/admin/ca-delete). It calls `prepareCancellation` BEFORE that, while the invoices are still on
 * record, and `finishCancellation` after it: SkillsFuture Credit claim, SSG grant, QuickBooks invoices, and
 * one email per learner To the Finance team, Cc the Operations team. Nothing here undoes a cancellation or
 * throws: what could not be done is said in the email, in the Cancel dialog and on the Execution tab.
 * The learner is sent nothing from here: the Learner Cancellation Agentic Flow (./learnerCancellation.ts) finds
 * the cancellation, emails them what these steps cancelled, and calls this itself for one made elsewhere. The chart ENROLMENT_CANCELLATION_PHASES draws these steps: change both.
 */
let ready: Promise<void> | null = null;
export function ensureEnrolmentCancellationTable(): Promise<void> {
  if (!ready) {
    ready = pool.query(ENROLMENT_CANCELLATION_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export type CancellationSource = 'Upcoming Enrolment' | 'Company Application' | 'Class cancelled' | 'Enrolment cancelled' | 'Withdrawal Form';
export interface CancellationContext {
  recordId: string | null;
  source: CancellationSource;
  cancelledBy: string;
  enrolmentRef: string | null;
  learnerName: string;
  learnerEmail: string;
  userId: string | null;
  nric: string | null;
  runUuid: string;
  runId: string;
  courseTitle: string;
  courseCode: string;
  startDate: string | null;
  endDate: string | null;
  mode: string;
  venue: string;
  trainers: string;
  sponsorship: string;
  invoices: FoundInvoice[];
  /** Found already cancelled and enrolled by their company: the Company Application settles the company's invoice. */
  leaveCompanyInvoice?: boolean;
}

const text = (v: unknown): string => String(v ?? '').trim();
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Who pressed Cancel, as Finance knows them. */
export async function cancelActor(user: { id?: string; email?: string } | null | undefined): Promise<string> {
  const row = user?.id
    ? (await pool.query(`SELECT full_name, email FROM app_user WHERE id::text = $1`, [String(user.id)]).catch(() => ({ rows: [] as any[] }))).rows[0] : null;
  return text(row?.full_name) || text(row?.email) || text(user?.email) || 'TMS staff';
}

/** Everything the flow needs, read while the enrolment is still live. Null when the class is not in the TMS. */
export async function prepareCancellation(input: {
  source: CancellationSource; cancelledBy: string; enrollmentId?: string | null; companyApplicationId?: string | null;
  /** A learner found already cancelled (learnerCancellation.ts), with the invoices last seen on the enrolment. */
  found?: { runUuid: string; ref: string; userId: string | null; name: string; email: string; nric: string | null; company: boolean; invoices: FoundInvoice[] };
}): Promise<CancellationContext | null> {
  const f = input.found;
  const from = f
    ? `SELECT $1::uuid AS run, $2::text AS ref, $3::text AS user_id, $4::text AS name, $5::text AS email, $6::text AS nric, $7::text AS sponsorship, NULL AS employer`
    : input.enrollmentId
    ? `SELECT e.course_run_id AS run, NULLIF(TRIM(e.enrolment_id), '') AS ref, e.user_id::text AS user_id, u.full_name AS name,
              COALESCE(u.email, e.email) AS email, COALESCE(NULLIF(TRIM(e.nric), ''), lp.nric) AS nric, e.course_sponsorship::text AS sponsorship, NULL AS employer
         FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
        WHERE e.id::text = $1`
    : `SELECT cr.id AS run, NULLIF(TRIM(a.enrolment_id), '') AS ref, NULL AS user_id, a.trainee_full_name AS name,
              a.trainee_email AS email, a.trainee_nric AS nric, 'Employer' AS sponsorship, a.employer_org_name AS employer
         FROM company_application a JOIN course_run cr ON cr.course_run_id::text = a.course_run_id::text AND NOT COALESCE(cr.is_deleted, FALSE)
        WHERE a.id::text = $1`;
  const { rows: [r] } = await pool.query(
    `SELECT l.*, cr.id::text AS run_uuid, cr.course_run_id::text AS run_id, c.title, ${currentCourseCodeSql('c')} AS code,
            TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd, TO_CHAR(cr.end_date, 'YYYY-MM-DD') AS end_ymd,
            COALESCE(NULLIF(BTRIM(cr.class_type), ''), 'Physical') AS mode,
            cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor, cr.venue_unit, cr.venue_postal_code, cr.venue_room,
            COALESCE((SELECT string_agg(DISTINCT t.trainer_name, ', ') FROM course_run_trainer t WHERE t.course_run_id = cr.id),
                     NULLIF(TRIM(cr.assigned_trainer_name), ''), NULLIF(TRIM(cr.tpg_assigned_trainer_name), '')) AS trainers
       FROM (${from}) l JOIN course_run cr ON cr.id = l.run JOIN course c ON c.id = cr.course_id LIMIT 1`,
    f ? [f.runUuid, f.ref, f.userId, f.name, f.email, f.nric, f.company ? 'Employer' : 'Individual'] : [input.enrollmentId || input.companyApplicationId]);
  if (!r) return null;
  const records = r.ref ? (await loadEnrolmentRecords([r.ref])).get(String(r.ref).toUpperCase()) : undefined;
  const ctx: CancellationContext = {
    recordId: null, source: input.source, cancelledBy: input.cancelledBy, enrolmentRef: r.ref || null,
    learnerName: text(r.name) || text(r.email) || 'Name not recorded', learnerEmail: text(r.email).toLowerCase(), userId: r.user_id || null,
    nric: text(r.nric) || null, runUuid: r.run_uuid, runId: text(r.run_id), courseTitle: text(r.title), courseCode: text(r.code),
    startDate: r.start_ymd, endDate: r.end_ymd, mode: r.mode,
    venue: /virtual/i.test(r.mode) ? 'Online' : formatClassVenue(r, await getTenantDefaultClassVenue()) || 'Not recorded',
    trainers: text(r.trainers) || 'No trainer assigned',
    sponsorship: records?.billedBy === 'company' || /employer/i.test(text(r.sponsorship)) ? `Company-sponsored${r.employer ? ` (${r.employer})` : ''}` : 'Self-sponsored',
    invoices: distinctInvoices([...(records?.invoices || []), ...(f?.invoices || [])]),
    ...(f?.company ? { leaveCompanyInvoice: true } : {}),
  };
  return ctx;
}

/** The Execution tab's record, made once the enrolment is really being cancelled. */
export async function startCancellation(ctx: CancellationContext, steps: CancelStep[]): Promise<void> {
  try {
    await ensureEnrolmentCancellationTable();
    ctx.recordId = String((await pool.query(
      `INSERT INTO enrolment_cancellation (course_run_uuid, course_run_id, enrolment_ref, learner_name, learner_email, course_title, source, cancelled_by, steps)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) RETURNING id`,
      [ctx.runUuid, ctx.runId, ctx.enrolmentRef, ctx.learnerName, ctx.learnerEmail, ctx.courseTitle, ctx.source, ctx.cancelledBy, JSON.stringify(steps)])).rows[0].id);
  } catch (e) {
    console.warn('[enrolment-cancellation] not recorded:', errorText(e));
  }
}

/** Another learner still billed on this invoice, so it is not this enrolment's to cancel. */
async function alsoBills(invoiceId: string, ref: string | null): Promise<string[]> {
  const others = async (sql: string): Promise<string[]> => {
    try {
      return (await pool.query<{ ref: string }>(sql, [invoiceId, ref || ''])).rows.map((x) => x.ref);
    } catch (e: any) {
      if (['42P01', '42703'].includes(e?.code)) return [];
      throw e;
    }
  };
  const other = (col: string) => `COALESCE(UPPER(TRIM(${col}::text)), '') <> UPPER($2)`;
  return Array.from(new Set((await Promise.all([
    others(`SELECT enrolment_id::text AS ref FROM invoice_jobs WHERE qbo_invoice_id::text = $1 AND status <> 'cancelled' AND ${other('enrolment_id')} LIMIT 3`),
    others(`SELECT COALESCE(enrolment_ref, trainee_name) AS ref FROM enrolment_detail_request
             WHERE $1 IN (invoice_id, grant_invoice_id, sfc_invoice_id) AND status <> 'dismissed' AND ${other('enrolment_ref')} LIMIT 3`),
    others(`SELECT COALESCE(enrolment_id, trainee_full_name) AS ref FROM company_application
             WHERE $1 IN (invoice_id, grant_invoice_id) AND ca_cancelled_at IS NULL AND ${other('enrolment_id')} LIMIT 3`),
    others(`SELECT COALESCE(enrolment_id, application_id) AS ref FROM da_application
             WHERE $1 IN (invoice_id, grant_invoice_id, sfc_invoice_id)
               AND LOWER(COALESCE(application_status, '')) NOT IN ('cancelled', 'rejected', 'failed') AND ${other('enrolment_id')} LIMIT 3`),
  ])).flat()));
}

/** One invoice cancelled in QuickBooks; one the TPGateway clean-up already removed answers "gone" and is done. */
async function settleInvoice(invoice: FoundInvoice, ctx: CancellationContext): Promise<CancelStep> {
  if (invoice.source === 'sfec') return invoiceStep(invoice, 'it is the company\'s Enhanced SFEC invoice, which can cover several learners. Finance adjusts it.');
  if (ctx.leaveCompanyInvoice) {
    return invoiceStep(invoice, 'the learner was enrolled by their company. Cancel them on Company Applications, which voids the invoice or reissues it for the other learners.');
  }
  if (invoice.id) {
    const others = await alsoBills(invoice.id, ctx.enrolmentRef);
    if (others.length) return invoiceStep(invoice, `it also bills ${others.join(', ')}.`);
  }
  const label = CANCEL_INVOICE_LABEL[invoice.kind];
  const expect = invoice.kind === 'net' ? { docNumber: invoice.docNumber, courseRunId: ctx.runId } : { docNumber: invoice.docNumber, wsgCustomer: true };
  const done = invoice.id ? await safeDeleteInvoiceById(invoice.id, label, expect) : await safeDeleteInvoiceByDocNumber(invoice.docNumber!, label, expect);
  if (done.status !== 'deleted' && done.status !== 'gone') return invoiceStep(invoice, (done.message || 'QuickBooks did not cancel it').replace(`${label}: `, ''));
  // The learner's form forgets the cancelled invoice, so registering again bills afresh.
  const col = { net: 'invoice', grant: 'grant_invoice', sfc: 'sfc_invoice' }[invoice.kind];
  if (ctx.enrolmentRef) {
    await pool.query(
      `UPDATE enrolment_detail_request SET ${col}_id = NULL, ${col}_doc_number = NULL${invoice.kind === 'net' ? ', invoiced_at = NULL' : ''}
        WHERE UPPER(TRIM(enrolment_ref)) = UPPER($1) AND ($2::text IS NULL OR ${col}_id = $2)`, [ctx.enrolmentRef, invoice.id],
    ).catch((e) => console.warn('[enrolment-cancellation] form invoice not cleared:', errorText(e)));
  }
  return invoiceStep(invoice, null);
}

async function readGrants(ref: string | null): Promise<CancelStep[]> {
  if (!ref) return grantSteps([], null);
  let problem: string | null = null;
  try {
    const [read] = await refreshGrantsForEnrolments([ref]);
    if (!read?.success) problem = read?.error || 'no answer';
  } catch (e) {
    problem = errorText(e);
  }
  const { rows } = await pool.query<{ id: string; status: string | null }>(
    `SELECT grant_id::text AS id, status::text AS status FROM ssg_grants
      WHERE UPPER(TRIM(enrollment_id::text)) = UPPER($1) AND NULLIF(TRIM(grant_id::text), '') IS NOT NULL ORDER BY grant_id`, [ref]);
  return grantSteps(rows, problem);
}

export interface CancellationEmail { sent: boolean; to: string[]; cc: string[]; error: string | null }

/** One email per learner: To the template's To list, else the Finance team; Cc its Cc list and the Operations team. */
async function emailFinance(ctx: CancellationContext, steps: CancelStep[]): Promise<CancellationEmail> {
  const KEY = 'enrolment_cancelled_finance';
  const out: CancellationEmail = { sent: false, to: [], cc: [], error: null };
  try {
    const template = (await loadOrderEmailTemplates())[KEY];
    const teams = await loadStaffTeams();
    const own = splitAddresses(template.to).valid;
    out.to = own.length ? own : teams[EMAIL_TEAM_TO_FALLBACK[KEY]].map((m) => m.email);
    out.cc = ccWithTeams(KEY, splitAddresses(template.cc).valid, teams, out.to);
    if (!out.to.length) return { ...out, error: 'there is no address in the template and nobody in the Finance team (Company Setting → Teams)' };
    const mail = renderOrderEmail(template, {
      ...(await baseVars({ orderNumber: '', courseTitle: ctx.courseTitle, courseCode: ctx.courseCode, startDate: ctx.startDate, endDate: ctx.endDate, courseRunId: ctx.runId })),
      LEARNER_NAME: ctx.learnerName, LEARNER_EMAIL: ctx.learnerEmail || '-', ENROLMENT_ID: ctx.enrolmentRef || 'None',
      CLASS_MODE: ctx.mode, CLASS_VENUE: ctx.venue, TRAINER_NAME: ctx.trainers, SPONSORSHIP: ctx.sponsorship,
      CANCELLED_BY: ctx.cancelledBy, SUMMARY: cancellationSummary(steps), ITEMS: cancellationItemsHtml(steps),
    });
    const sent = await sendViaGmailOAuth({ to: out.to.join(', '), cc: out.cc, subject: mail.subject, html: mail.html });
    return sent.ok ? { ...out, sent: true } : { ...out, error: sent.error || 'the email did not go' };
  } catch (e) {
    return { ...out, error: errorText(e) };
  }
}

/** Google Calendar follows the saved change; the event is read back to say what it shows. */
export async function googleGuestStep(runUuid: string, emails: string[], classCancelled = false): Promise<CancelStep> {
  const step = (result: CancelStep['result'], detail: string): CancelStep => ({ key: 'google', label: 'Google Calendar', ref: null, result, detail });
  try {
    await syncClassCalendarNow(runUuid);
    const live = await readRunGuests(runUuid);
    if (!live) return step('check', 'The class event could not be read');
    const on = live.events.some((ev) => ev.emails.some((e) => emails.includes(e)));
    if (on) return step('check', 'The learner is still a guest of the class event. It is updated from the Admin Calendar: check it there');
    return step('done', classCancelled && !live.events.length ? 'The class event is removed. Google sent no email' : 'Not a guest of the class event. Google sent no email');
  } catch (e) {
    return step('check', `The class event could not be read: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The learner is off the class: cancel what goes with the enrolment and tell Finance. `before` are the
 * steps already done (TPGateway, class, Google Calendar). `invoiceSteps` are given by the Company
 * Application route, which voids or reissues the company's invoice itself, by QuickBooks invoice id.
 */
export async function finishCancellation(ctx: CancellationContext, input: {
  before: CancelStep[]; invoiceSteps?: Map<string, (invoice: FoundInvoice) => CancelStep>; removedGrantInvoices?: string[]; invoiceWarnings?: string[];
}): Promise<{ steps: CancelStep[]; warnings: string[]; email: CancellationEmail; told: string | undefined }> {
  const steps = [...input.before];
  const guarded = async (work: () => Promise<CancelStep[]>, failed: Pick<CancelStep, 'key' | 'label'>) => {
    try {
      steps.push(...await work());
    } catch (e) {
      console.error(`[enrolment-cancellation] ${failed.label}:`, e);
      steps.push({ ...failed, ref: null, result: 'check', detail: `Could not be checked: ${errorText(e)}` });
    }
    await saveSteps(ctx, steps);
  };

  await guarded(async () => sfcSteps(await cancelWithdrawnLearnerSfcClaims({
    runUuid: ctx.runUuid, courseRunId: ctx.runId, email: ctx.learnerEmail, userId: ctx.userId, learnerName: ctx.learnerName,
    startDate: ctx.startDate, endDate: ctx.endDate, nric: ctx.nric,
  }, true, { notifyLearner: false })), { key: 'sfc', label: 'SkillsFuture Credit claim' });

  await guarded(async () => {
    const out: CancelStep[] = [];
    for (const { invoice, parts } of shownInvoices(ctx.invoices)) {
      const settled: CancelStep[] = [];
      for (const part of parts) {
        const given = part.id ? input.invoiceSteps?.get(part.id) : undefined;
        settled.push(given ? given(part) : await settleInvoice(part, ctx));
      }
      // The same invoice by its ID and by its number: one line, unless one of the two needs Finance.
      const one = parts.length > 1 && settled.every((s) => s.result === 'done');
      out.push(...(one ? [invoiceStep(invoice, null)] : settled));
    }
    const known = ctx.invoices.flatMap((i) => [i.id, i.docNumber]).filter((v): v is string => !!v);
    for (const doc of input.removedGrantInvoices || []) {
      if (!known.some((k) => k.toUpperCase() === doc.toUpperCase())) out.push(invoiceStep({ kind: 'grant', id: null, docNumber: doc }, null));
    }
    // A problem with an invoice that is not on record above still reaches Finance.
    for (const w of input.invoiceWarnings || []) {
      if (!known.some((k) => w.includes(k))) out.push({ key: 'invoice', label: 'QuickBooks', ref: null, result: 'check', detail: w });
    }
    return out.length ? out : [noInvoiceStep()];
  }, { key: 'invoice', label: 'QuickBooks invoices' });

  // Last, to give SSG time to close the grant it cancels with the enrolment.
  await guarded(() => readGrants(ctx.enrolmentRef), { key: 'grant', label: 'SSG grant' });

  const email = await emailFinance(ctx, steps);
  if (email.error) console.warn(`[enrolment-cancellation] ${ctx.enrolmentRef || ctx.runId}: Finance not emailed: ${email.error}`);
  if (ctx.recordId) {
    await pool.query(
      `UPDATE enrolment_cancellation SET email_to = $2, email_cc = $3, email_sent_at = CASE WHEN $4 THEN NOW() END, email_error = $5, finished_at = NOW() WHERE id = $1`,
      [ctx.recordId, email.to.join(', ') || null, email.cc.join(', ') || null, email.sent, email.error],
    ).catch((e) => console.warn('[enrolment-cancellation] result not recorded:', errorText(e)));
  }
  return {
    steps, email,
    told: email.sent ? `Emailed to ${email.to.join(', ')}${email.cc.length ? `, copied to ${email.cc.join(', ')}` : ''}.` : undefined,
    warnings: [...cancellationWarnings(steps), ...(email.sent ? [] : [`The Finance team was not emailed: ${email.error}.`])],
  };
}

async function saveSteps(ctx: CancellationContext, steps: CancelStep[]): Promise<void> {
  if (!ctx.recordId) return;
  await pool.query(`UPDATE enrolment_cancellation SET steps = $2::jsonb WHERE id = $1`, [ctx.recordId, JSON.stringify(steps)])
    .catch((e) => console.warn('[enrolment-cancellation] steps not recorded:', errorText(e)));
}
