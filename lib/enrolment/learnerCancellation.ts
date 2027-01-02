import pool from '../db';
import { cancelClassIfEmpty } from '../class/autoCancelEmptyClasses';
import { claimNoteHtml, otherDatesHtml, paymentNoteHtml } from '../reschedule/withdrawalFollowUpRule';
import { isStorefrontCourseCode } from '../calendar/myCalendarRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { ensureEnrolmentDetailRequestTable } from '../learner/enrolmentDetailRequest';
import { displayPersonName } from '../learner/registeredLearner';
import { baseVars } from '../orderIntake/orderIntakeEmail';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { ensureStorefrontClassChangeTable } from '../reschedule/storefrontClassChange';
import { notStoppedSql, runStopRequested } from '../sop/workflowStop';
import { createSSGCourseAPI } from '../ssg/api/course-api';
import { extractCourseRun } from '../ssg/course-run-response';
import { OptionalSelector } from '../ssg/models/course-runs';
import { readRunEnrolments } from '../ssg/reconcileEnrolmentIds';
import { getSSGCredentialsService } from '../ssg/services/credentials-service';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { sgtToday } from '../wsqScheduleSync';
import { presentSessionsOnRun } from './attendedCancelGuard';
import { followCancelledEnrolment } from './cancelEnrolmentWithCleanup';
import { ensureEnrolmentCancellationTable, finishCancellation, googleGuestStep, prepareCancellation, startCancellation, type CancellationSource } from './enrolmentCancellation';
import type { CancelStep } from './enrolmentCancellationRule';
import { loadEnrolmentRecords } from './enrolmentTicks';
import type { FoundInvoice } from './enrolmentTicksRule';
import { findNewDates, type NewDates } from './learnerCancellationDates';
import {
  CANCELLATION_WAIT_MINUTES, LEARNER_CANCELLATION_SCHEMA_SQL, TPG_CLASSES_PER_SCAN, TPG_GIVE_UP_HOURS, courseLinkHtml, dateLabel, datesHtml,
  findCancellations, isOffStatus, isOldNews, learnerItemsHtml, tpgAnswer, usableEmails,
  type CancellationCause, type ClassPerson, type FoundCancellation, type TpgEnrolment,
} from './learnerCancellationRule';

/**
 * Learner Cancellation Agentic Flow (user requests, 2027-01-02; rule: ./learnerCancellationRule.ts). One run:
 *
 *   1. Reads TPGateway for the classes read longest ago: a cancelled course run or enrolment.
 *   2. Finds every learner whose class or enrolment is cancelled, in the TMS or on TPGateway, and records each
 *      once. It waits 15 minutes, because staff cancel an enrolment to move the learner or enrol them again.
 *   3. Cleans up what the cancellation left: off the Admin Calendar (and so off Google Calendar), SkillsFuture
 *      Credit claim, net fee, grant and SkillsFuture Credit invoices. Only once TPGateway says the enrolment is
 *      cancelled: a claim cannot be restored. A cancellation made on Upcoming Enrolment or Company Applications
 *      has done this already, and its steps are read back.
 *   4. Emails the learner: sorry, what was cancelled with its number, other dates and the course link. Cc the
 *      template's list and the Operations team. Never without other dates, never without a Cc list, never twice.
 *
 * It never cancels an enrolment on TPGateway. A class the cancellation leaves with nobody in it is cancelled
 * (cancelClassIfEmpty); no other class status is changed.
 * The chart LEARNER_CANCELLATION_PHASES draws these steps: change both.
 */
const KEY = 'learner_cancellation';
const MAX_PER_RUN = 25;
const TPG_PAUSE_MS = 1200;

let ready: Promise<void> | null = null;
export function ensureLearnerCancellationTables(): Promise<void> {
  ready ??= pool.query(LEARNER_CANCELLATION_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

const text = (v: unknown): string => String(v ?? '').trim();
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hasTable = async (name: string): Promise<boolean> =>
  (await pool.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${name}`])).rows[0]?.ok === true;

/* ---------- Who is on which class ---------- */

/** Learners of every funded class that has not ended, and of the same courses' classes of the last year. */
export async function loadClassPeople(today: string): Promise<ClassPerson[]> {
  const run = `cr.id::text AS run_uuid, cr.course_run_id::text AS run_id, cr.course_id::text AS course_id, TO_CHAR(cr.start_date, 'YYYY-MM-DD') AS start_ymd,
    TO_CHAR(COALESCE(cr.end_date, cr.start_date), 'YYYY-MM-DD') AS end_ymd,
    COALESCE(cr.class_status::text, '') AS class_status, COALESCE(s.run_cancelled_seen, 0) >= 2 AS tpg_cancelled, ${currentCourseCodeSql('c')} AS code`;
  const classes = `JOIN course c ON c.id = cr.course_id LEFT JOIN learner_cancellation_scan s ON s.scope = cr.id::text
    WHERE NOT COALESCE(cr.is_deleted, FALSE) AND cr.start_date::date >= $1::date - 365`;
  const changed = (col: string) => `GREATEST(${col}, CASE WHEN cr.class_status::text = 'Cancelled' THEN cr.updated_at END) AS changed_at`;
  const queries: Array<[ClassPerson['source'], string]> = [
    ['enrollment', `SELECT e.id::text AS row_id, e.user_id::text AS user_id, COALESCE(u.full_name, '') AS name, ARRAY[e.email, u.email, u.secondary_email] || COALESCE(u.additional_emails, '{}') AS emails,
        COALESCE(NULLIF(TRIM(e.nric), ''), lp.nric) AS nric, e.enrolment_id AS ref, COALESCE(e.enrolment_status, '') AS status, ${changed('e.updated_at')}, ${run}
      FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id LEFT JOIN learner_profile lp ON lp.user_id = e.user_id JOIN course_run cr ON cr.id = e.course_run_id ${classes}`],
    ['ssg', `SELECT r.id::text AS row_id, NULL AS user_id, COALESCE(r.learner_name, '') AS name, ARRAY[r.learner_email] AS emails, r.learner_nric AS nric,
        r.enrolment_reference AS ref, COALESCE(r.status, '') AS status, ${changed('r.updated_at')}, ${run}
      FROM ssg_enrolment_record r JOIN course_run cr ON cr.course_run_id::text = r.course_run_id ${classes}`],
  ];
  if (await hasTable('da_application')) {
    queries.push(['application', `SELECT d.id::text AS row_id, NULL AS user_id, COALESCE(d.trainee_name, '') AS name, ARRAY[d.trainee_email] AS emails, d.trainee_id AS nric,
        d.enrolment_id AS ref, 'Confirmed' AS status, ${changed('d.updated_at')}, ${run}
      FROM da_application d JOIN course_run cr ON cr.course_run_id::text = d.course_run_id::text ${classes}
        AND (LOWER(TRIM(d.application_status)) = 'confirm application' OR LOWER(TRIM(d.application_status)) LIKE 'confirmed%')`]);
  }
  const out: ClassPerson[] = [];
  for (const [source, sql] of queries) {
    for (const r of (await pool.query(sql, [today])).rows) {
      if (isStorefrontCourseCode(r.code)) continue; // A non-WSQ class is the website's (ai-mms).
      out.push({
        source, rowId: r.row_id, userId: r.user_id, runUuid: r.run_uuid, runId: text(r.run_id), courseId: r.course_id, startDate: r.start_ymd, endDate: r.end_ymd,
        classStatus: r.class_status, tpgRunCancelled: r.tpg_cancelled === true, name: text(r.name), emails: usableEmails(r.emails || []),
        nric: text(r.nric) || null, ref: text(r.ref) || null, status: r.status, changedAt: r.changed_at ? new Date(r.changed_at).toISOString() : null,
      });
    }
  }
  return trimStatuses(out);
}

/**
 * The TMS and TPGateway rows of one learner can disagree for a few hours. The TMS row is what staff changed
 * last, so a learner taken off the class is off it although the SSG copy still says Confirmed, and an
 * enrolment cancelled on TPGateway is cancelled although the application still says confirmed.
 */
function trimStatuses(people: ClassPerson[]): ClassPerson[] {
  const offRefs = new Set(people.filter((p) => p.source !== 'application' && p.ref && isOffStatus(p.status)).map((p) => p.ref!.toUpperCase()));
  return people.map((p) => (p.ref && p.source !== 'enrollment' && offRefs.has(p.ref.toUpperCase()) && !isOffStatus(p.status)
    ? { ...p, status: 'Cancelled', staleCopy: p.source === 'ssg' } : p));
}

/* ---------- TPGateway ---------- */

/** True or false as TPGateway says; null when it could not be read, which never counts as cancelled. */
async function runCancelledOnTpg(runId: string): Promise<boolean | null> {
  try {
    const credentials = await getSSGCredentialsService().getSSGCredentials();
    if (!credentials) return null;
    const api = createSSGCourseAPI((credentials as any).ssgApiBaseUrl || process.env.SSG_API_URL || process.env.SSG_API_BASE_URL || 'https://api.ssg-wsg.sg', credentials as any);
    const result: any = await api.viewCourseRun(runId, OptionalSelector.YES);
    const run: any = extractCourseRun(result);
    if (result.status !== 200 || result.error?.code || result.error?.message || !run) return null;
    const status = text(run.status?.description ?? run.status ?? run.courseRunStatus?.description ?? run.courseRunStatus);
    return run.deleted === true || /cancel|delet/i.test(status);
  } catch {
    return null;
  }
}

/** The classes read longest ago: what TPGateway cancelled is written to the TMS records, as the 5 AM check does. */
async function readTpgateway(today: string): Promise<{ classes: number; enrolments: number; unread: number }> {
  const out = { classes: 0, enrolments: 0, unread: 0 };
  const { rows } = await pool.query<{ id: string; run_id: string }>(
    `SELECT cr.id::text AS id, cr.course_run_id::text AS run_id FROM course_run cr JOIN course c ON c.id = cr.course_id
       LEFT JOIN learner_cancellation_scan s ON s.scope = cr.id::text
      WHERE NOT COALESCE(cr.is_deleted, FALSE) AND cr.course_run_id IS NOT NULL AND COALESCE(cr.end_date, cr.start_date)::date >= $1::date AND ${currentCourseCodeSql('c')} ILIKE 'TGS-%'
        AND EXISTS (SELECT 1 FROM enrollment e WHERE e.course_run_id = cr.id AND NULLIF(TRIM(e.enrolment_id), '') IS NOT NULL
                      AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('cancelled', 'withdrawn', 'admin removed'))
      ORDER BY s.last_scan_at ASC NULLS FIRST, cr.start_date LIMIT ${TPG_CLASSES_PER_SCAN}`, [today]);
  for (const r of rows) {
    if (await runStopRequested()) break;
    const cancelled = await runCancelledOnTpg(r.run_id);
    await pause(TPG_PAUSE_MS);
    const list = await readRunEnrolments(r.id).catch(() => null);
    await pause(TPG_PAUSE_MS);
    if (cancelled === null || !list) out.unread++;
    const off = (list || []).filter((e) => isOffStatus(e.status));
    if (off.length) {
      const refs = off.map((e) => e.ref);
      const changed = await pool.query(
        `UPDATE enrollment SET enrolment_status = 'Cancelled', updated_at = NOW()
          WHERE enrolment_id = ANY($1::text[]) AND LOWER(COALESCE(enrolment_status, '')) NOT IN ('cancelled', 'withdrawn', 'admin removed')`, [refs]);
      await pool.query(`UPDATE ssg_enrolment_record SET status = 'Cancelled', updated_at = NOW()
          WHERE enrolment_reference = ANY($1::text[]) AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'withdrawn')`, [refs]);
      out.enrolments += changed.rowCount || 0;
    }
    // Twice in a row before a course run counts as cancelled; not read keeps what was seen before.
    await pool.query(
      `INSERT INTO learner_cancellation_scan (scope, last_scan_at, run_cancelled_seen) VALUES ($1, NOW(), $2)
       ON CONFLICT (scope) DO UPDATE SET last_scan_at = NOW(),
         run_cancelled_seen = CASE WHEN $3::boolean IS NULL THEN learner_cancellation_scan.run_cancelled_seen WHEN $3 THEN learner_cancellation_scan.run_cancelled_seen + 1 ELSE 0 END`,
      [r.id, cancelled ? 1 : 0, cancelled]);
    out.classes++;
  }
  return out;
}

/* ---------- The invoices, kept while the enrolment is live ---------- */

/** Every cancel path forgets the invoice numbers as it removes them, so they are noted here while they exist. */
async function noteInvoices(people: ClassPerson[], today: string): Promise<void> {
  const refs = [...new Set(people.filter((p) => (p.endDate || p.startDate) >= today && p.ref && !isOffStatus(p.status)).map((p) => p.ref!.toUpperCase()))];
  const records = await loadEnrolmentRecords(refs);
  const rows = [...records].filter(([, r]) => r.invoices.some((i) => i.id || i.docNumber)).map(([ref, r]) => ({ ref, invoices: r.invoices }));
  if (!rows.length) return;
  await pool.query(
    `INSERT INTO enrolment_invoice_snapshot (enrolment_ref, invoices)
     SELECT x.ref, x.invoices FROM jsonb_to_recordset($1::jsonb) AS x(ref text, invoices jsonb)
     ON CONFLICT (enrolment_ref) DO UPDATE SET invoices = EXCLUDED.invoices, updated_at = NOW()
       WHERE enrolment_invoice_snapshot.invoices IS DISTINCT FROM EXCLUDED.invoices`, [JSON.stringify(rows)]);
}

/* ---------- One learner ---------- */

interface NoticeRow {
  id: string; course_run_uuid: string; course_run_id: string; course_title: string; learner_name: string; learner_emails: string[];
  enrolment_ref: string | null; status: string; cause: CancellationCause; start_ymd: string; end_ymd?: string; reason: string | null; steps: CancelStep[]; cleaned_at: Date | null; email_sent_at: Date | null; created_at: Date;
}
type Finish = { status: 'sent' | 'skipped' | 'held' | 'waiting' | 'failed'; reason: string | null };

const save = (id: string, set: Record<string, unknown>) => {
  const keys = Object.keys(set);
  return pool.query(`UPDATE learner_cancellation SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`, [id, ...Object.values(set)]);
};

/** The website's own forms tell the learner themselves, so this flow stays out of them. */
async function websiteRequest(found: FoundCancellation, runId: string): Promise<Finish | null> {
  await ensureStorefrontClassChangeTable();
  const r = (await pool.query<{ kind: string; status: string }>(
    `SELECT kind, status FROM storefront_class_change
      WHERE current_run_id = $1 AND LOWER(TRIM(learner_email)) = ANY($2::text[]) AND (kind = 'withdrawal' OR status <> 'failed')
      ORDER BY received_at DESC LIMIT 1`, [runId, found.emails])).rows[0];
  if (!r) return null;
  if (r.kind === 'withdrawal') return { status: 'skipped', reason: 'The learner asked to withdraw on the website: the Withdrawal Subflow cancels the enrolment, the claim and the invoices, and emails them.' };
  // A move that fails later leaves the learner without a class, so a request still open is waited for.
  return r.status === 'completed' ? { status: 'skipped', reason: 'The learner asked for another date on the website: the Reschedule Subflow moved and emailed them.' }
    : { status: 'waiting', reason: 'The learner asked for another date on the website: waiting for the Reschedule Subflow.' };
}

/** The steps of a cancellation staff made on Upcoming Enrolment or Company Applications. `running`: it has not finished. */
async function staffCancellation(found: FoundCancellation): Promise<{ steps: CancelStep[] | null; running: boolean }> {
  await ensureEnrolmentCancellationTable();
  const r = (await pool.query(
    `SELECT steps, finished_at, started_at > NOW() - INTERVAL '60 minutes' AS recent FROM enrolment_cancellation
      WHERE course_run_uuid = $1 AND started_at > NOW() - INTERVAL '14 days'
        AND (($2::text IS NOT NULL AND UPPER(enrolment_ref) = UPPER($2)) OR ($2::text IS NULL AND learner_email = ANY($3::text[])))
      ORDER BY started_at DESC LIMIT 1`, [found.runUuid, found.ref, found.emails])).rows[0];
  if (!r) return { steps: null, running: false };
  if (!r.finished_at && r.recent) return { steps: null, running: true };
  const steps: CancelStep[] = Array.isArray(r.steps) ? r.steps : [];
  // Cut off half-way: what it did not reach is staff's to check, never called cancelled.
  return { running: false, steps: r.finished_at ? steps : [...steps,
    { key: 'invoice', label: 'Claim, invoices and grant', ref: null, result: 'check', detail: 'The cancellation stopped before it finished: check the claim, the invoices and the grant by hand' }] };
}

/** The enrolment is cancelled on TPGateway: the TMS records, calendars, claim, invoices and the email to Finance. */
export async function cleanUpCancelledEnrolment(
  found: FoundCancellation, ref: string, by?: { source: CancellationSource; cancelledBy: string; classCancelled: boolean },
): Promise<CancelStep[]> {
  const nric = found.nric || '';
  const company = (await hasTable('company_application'))
    && !!(await pool.query(`SELECT 1 FROM company_application WHERE UPPER(TRIM(enrolment_id)) = UPPER($1) AND ca_cancelled_at IS NULL LIMIT 1`, [ref])).rowCount;
  const noted = (await pool.query<{ invoices: FoundInvoice[] }>(`SELECT invoices FROM enrolment_invoice_snapshot WHERE enrolment_ref = UPPER($1)`, [ref])).rows[0]?.invoices || [];
  // Read before the clean-up forgets the invoices.
  const ctx = await prepareCancellation({
    source: by?.source ?? (found.cause === 'class' ? 'Class cancelled' : 'Enrolment cancelled'),
    cancelledBy: by?.cancelledBy ?? `the Learner Cancellation flow, after a cancellation ${found.where === 'TMS' ? 'in the TMS' : 'on TPGateway'}`,
    found: { runUuid: found.runUuid, ref, userId: found.userId, name: found.name, email: found.emails[0] || '', nric: found.nric, company, invoices: noted },
  });
  if (!ctx) return [{ key: 'tpg', label: 'TPGateway enrolment', ref, result: 'check', detail: 'The class is not in the TMS: check the invoices and the claim by hand' }];

  const steps: CancelStep[] = [{ key: 'tpg', label: 'TPGateway enrolment', ref, result: 'done', detail: `Enrolment ${ref} is cancelled on TPGateway` }];
  await startCancellation(ctx, steps);

  let removedGrantInvoices: string[] = [];
  let invoiceWarnings: string[] = [];
  if (!company) {
    const followed = await followCancelledEnrolment(ref, found.runId, { alertFinance: false });
    removedGrantInvoices = followed.deletedGrantInvoices;
    invoiceWarnings = followed.qbWarnings;
  }
  // A cancelled class keeps its learners as Cancelled (they can still be rescheduled); a cancelled enrolment takes the learner off the class.
  await pool.query(`UPDATE enrollment SET enrolment_status = $2, updated_at = NOW() WHERE id::text = ANY($1::text[]) AND LOWER(COALESCE(enrolment_status, '')) NOT IN ('admin removed', 'withdrawn')`,
    [found.enrollmentIds, found.cause === 'class' ? 'Cancelled' : 'Admin Removed']);
  await pool.query(`UPDATE ssg_enrolment_record SET status = 'Cancelled', updated_at = NOW() WHERE enrolment_reference = $1`, [ref]);
  await pool.query(`UPDATE ssg_enrolments SET enrolment_status = 'Cancelled' WHERE enrolment_id = $1`, [ref]);
  await ensureEnrolmentDetailRequestTable();
  // A form still open keeps the learner on the class, bills and emails them.
  await pool.query(
    `UPDATE enrolment_detail_request r SET status = 'dismissed', updated_at = NOW()
      WHERE r.course_run_uuid::text = $1 AND r.status <> 'dismissed'
        AND (UPPER(TRIM(r.enrolment_ref)) = UPPER($2) OR r.enrollment_uuid::text = ANY($3::text[]) OR ($4 <> '' AND UPPER(r.nric) = $4))`,
    [found.runUuid, ref, found.enrollmentIds, nric]);
  steps.push({ key: 'class', label: 'Class and Admin Calendar', ref: found.runId, result: 'done',
    detail: found.cause === 'class' ? 'The class is cancelled on the TMS Admin Calendar' : 'Learner removed from the class and the TMS Admin Calendar' });
  steps.push(await googleGuestStep(found.runUuid, found.emails, found.cause === 'class' || by?.classCancelled));
  return (await finishCancellation(ctx, { before: steps, removedGrantInvoices, invoiceWarnings })).steps;
}

interface Mail { to: string[]; cc: string[]; subject: string; html: string }
async function buildEmail(found: FoundCancellation, steps: CancelStep[], dates: NewDates): Promise<Mail> {
  const c = (await pool.query(
    `SELECT c.title, ${currentCourseCodeSql('c')} AS code, TO_CHAR(cr.end_date, 'YYYY-MM-DD') AS end_ymd FROM course_run cr JOIN course c ON c.id = cr.course_id WHERE cr.id::text = $1`, [found.runUuid])).rows[0];
  // The class was called off: our apology. Only this learner's enrolment: the standard withdrawal email.
  const templates = await loadOrderEmailTemplates();
  const key = found.cause === 'class' ? KEY : 'learner_withdrawal';
  const template = templates[key];
  const own = splitAddresses(template.cc).valid;
  const to = found.emails.slice(0, 1);
  const cc = ccWithTeams(key, own.length ? own : splitAddresses(templates[KEY].cc).valid, await loadStaffTeams(), to);
  const mail = renderOrderEmail(template, {
    ...(await baseVars({ orderNumber: '', courseTitle: text(c?.title), courseCode: text(c?.code), startDate: found.startDate, endDate: c?.end_ymd || null, courseRunId: found.runId })),
    LEARNER_NAME: displayPersonName(found.name) || 'Learner', ENROLMENT_ID: found.ref || '-',
    WHAT_CANCELLED: found.cause === 'class' ? 'your class, and with it your enrolment,' : 'your enrolment',
    CANCELLED_ITEMS: learnerItemsHtml(steps, { runId: found.runId, cause: found.cause }),
    NEW_DATES: datesHtml(dates.dates), COURSE_LINK: courseLinkHtml(dates.link!),
    HOW_WITHDRAWN: 'As requested', CLAIM_NOTE: claimNoteHtml(steps), REFUND_DETAILS: paymentNoteHtml(steps),
    OTHER_DATES: otherDatesHtml(dates.dates, dates.link),
  });
  return { to, cc, ...mail };
}

async function processOne(row: NoticeRow, found: FoundCancellation, readClass: (runUuid: string) => Promise<TpgEnrolment[] | null>): Promise<Finish> {
  const website = await websiteRequest(found, found.runId);
  if (website) return website;
  const present = await presentSessionsOnRun({ run: found.runUuid, userId: found.userId, email: found.emails[0], nric: found.nric, enrolmentRef: found.ref });
  if (present) return { status: 'skipped', reason: `The learner is marked present in ${present} session(s) of this class, so nothing is cancelled and no email is sent.` };

  // What the cancellation left behind.
  let steps: CancelStep[] = row.cleaned_at && Array.isArray(row.steps) ? row.steps : [];
  if (!row.cleaned_at) {
    const staff = await staffCancellation(found);
    if (staff.running) return { status: 'waiting', reason: 'The cancellation staff started is still running.' };
    if (staff.steps) {
      steps = staff.steps;
      await save(row.id, { steps: JSON.stringify(steps), cleaned_at: new Date() });
    } else {
      const answer = tpgAnswer(await readClass(found.runUuid), { nric: found.nric, ref: found.ref });
      if (answer.state === 'again') return { status: 'skipped', reason: `The learner is enrolled again on TPGateway with ${answer.ref}.` };
      const waited = Date.now() - new Date(row.created_at).getTime();
      if (answer.state === 'unknown' && waited < TPG_GIVE_UP_HOURS * 3_600_000) {
        return { status: 'waiting', reason: 'TPGateway could not confirm the enrolment yet: read again on the next run.' };
      }
      // Found from a cancelled copy of TPGateway's record, and TPGateway itself says enrolled: nothing is cancelled.
      if (answer.state === 'live' && found.cause === 'enrolment' && found.where === 'TPGateway') {
        return { status: 'waiting', reason: `TPGateway shows enrolment ${answer.ref} as still enrolled: read again on the next run.` };
      }
      if (answer.state === 'cancelled') {
        steps = await cleanUpCancelledEnrolment(found, answer.ref!);
        await save(row.id, { enrolment_ref: answer.ref, steps: JSON.stringify(steps), cleaned_at: new Date() });
      } else {
        // Cancelling on TPGateway, and a claim or invoice behind a live enrolment, are staff's to decide.
        const detail = { live: 'Still enrolled on TPGateway. Cancel the enrolment there: the claim and the invoices are then cancelled by themselves',
          unknown: 'TPGateway could not be read: check the enrolment, the claim and the invoices by hand', none: 'No enrolment on TPGateway' }[answer.state];
        steps = [
          { key: 'tpg', label: 'TPGateway enrolment', ref: answer.ref, result: answer.state === 'none' ? 'none' : 'check', detail },
          { key: 'class', label: 'Class and Admin Calendar', ref: found.runId, ...(found.cause === 'class' && found.where === 'TPGateway'
            ? { result: 'check' as const, detail: 'The course run is cancelled on TPGateway and the class is still live in the TMS: change its status on the Admin Calendar' }
            : { result: 'done' as const, detail: found.cause === 'class' ? 'The class is cancelled on the TMS Admin Calendar' : 'The learner is off the class and the TMS Admin Calendar' }) },
          await googleGuestStep(found.runUuid, found.emails, found.cause === 'class'),
        ];
        await save(row.id, { steps: JSON.stringify(steps), ...(answer.state === 'none' ? { cleaned_at: new Date() } : {}) });
      }
    }
  }
  // Nobody left: the class is cancelled and its Google Calendar events removed (user rule, 2027-01-02).
  if (found.cause === 'enrolment') {
    const emptied = await cancelClassIfEmpty(found.runUuid);
    if (emptied) {
      steps = [...steps, emptied];
      await save(row.id, { steps: JSON.stringify(steps) });
    }
  }
  if (row.email_sent_at) return { status: 'sent', reason: null };

  if (!found.emails.length) return { status: 'held', reason: 'The learner has no email address on record: add one, or call them.' };
  const end = (await pool.query(`SELECT TO_CHAR(end_date, 'YYYY-MM-DD') AS d FROM course_run WHERE id::text = $1`, [found.runUuid])).rows[0]?.d || null;
  const dates = await findNewDates({ courseId: found.courseId, start: found.startDate, end });
  await save(row.id, { new_dates: JSON.stringify(dates.dates.map(dateLabel)), course_link: dates.link });
  if (!dates.dates.length) return { status: 'held', reason: `No other date for this course on the website or in the TMS, so the email waits: add a date. ${dates.problem || ''}`.trim() };
  if (!dates.link) return { status: 'held', reason: `The course page was not found on the website, so the email waits. ${dates.problem || ''}`.trim() };

  const mail = await buildEmail(found, steps, dates);
  // From here the row says "sending": if the app stops now it is left for staff and never sent a second time.
  await save(row.id, { status: 'sending', email_to: mail.to.join(', '), email_cc: mail.cc.join(', ') });
  const sent = await sendViaGmailOAuth({ to: mail.to.join(', '), cc: mail.cc, subject: mail.subject, html: mail.html });
  if (!sent.ok) return { status: 'held', reason: `The email did not go: ${sent.error || 'no reason given'}. Tried again on the next run.` };
  await save(row.id, { email_sent_at: new Date() });
  return { status: 'sent', reason: null };
}

/* ---------- One run ---------- */

export interface LearnerCancellationSummary {
  dryRun: boolean; baseline: number; found: number; recorded: number; sent: number; skipped: number; waiting: number; held: number; errors: string[];
  tpgateway: { classes: number; enrolments: number; unread: number } | null;
  preview?: Array<Record<string, unknown>>;
}

const sameEpisode = (row: Pick<NoticeRow, 'course_run_uuid' | 'enrolment_ref' | 'learner_emails' | 'learner_name'>, f: FoundCancellation): boolean =>
  row.course_run_uuid === f.runUuid && ((!!row.enrolment_ref && row.enrolment_ref === f.ref)
    || (row.learner_name.toLowerCase() === f.name.toLowerCase())
    || (!row.learner_name && (row.learner_emails || []).some((e) => f.emails.includes(e))));

let running = false;
export async function runLearnerCancellations(options: { dryRun?: boolean; readTpg?: boolean } = {}): Promise<LearnerCancellationSummary> {
  const dryRun = options.dryRun !== false;
  const out: LearnerCancellationSummary = { dryRun, baseline: 0, found: 0, recorded: 0, sent: 0, skipped: 0, waiting: 0, held: 0, errors: [], tpgateway: null };
  if (running) return { ...out, errors: ['Another run is still going.'] };
  running = true;
  try {
    await ensureLearnerCancellationTables();
    const template = (await loadOrderEmailTemplates())[KEY];
    const today = sgtToday();
    const now = new Date();
    const last = (await pool.query(`SELECT last_scan_at FROM learner_cancellation_scan WHERE scope = '*'`)).rows[0]?.last_scan_at || null;
    if (dryRun) {
      const list = findCancellations(await loadClassPeople(today), today);
      out.found = list.length;
      out.preview = [];
      for (const f of list) {
        const dates = await findNewDates({ courseId: f.courseId, start: f.startDate, end: null });
        out.preview.push({ run: f.runId, learner: f.name, to: f.emails[0] || null, enrolment: f.ref, cause: f.cause, where: f.where, startDate: f.startDate,
          oldNews: isOldNews(last, now, f), dates: dates.dates.map(dateLabel), datesFrom: dates.from, link: dates.link, problem: dates.problem });
      }
      return out;
    }
    // The four who must be copied are data. Without them nothing is recorded, so nobody is missed once they are set.
    if (!ccWithTeams(KEY, splitAddresses(template.cc).valid, await loadStaffTeams(), []).length) {
      throw new Error('The Cc list of the learner cancellation email is empty. Set it in Training Provider → Templates → Order Enrolment Emails → Cancellation to the Learner.');
    }

    if (options.readTpg !== false) out.tpgateway = await readTpgateway(today);
    const people = await loadClassPeople(today);
    await noteInvoices(people, today);
    const found = findCancellations(people, today);
    out.found = found.length;

    // Record the new ones; close the ones whose learner is back, moved, or whose class has started.
    const open = (await pool.query<NoticeRow>(`SELECT n.*, n.id::text AS id, TO_CHAR(n.start_date, 'YYYY-MM-DD') AS start_ymd,
         (SELECT TO_CHAR(COALESCE(cr.end_date, cr.start_date), 'YYYY-MM-DD') FROM course_run cr WHERE cr.id::text = n.course_run_uuid) AS end_ymd
       FROM learner_cancellation n WHERE n.closed_at IS NULL`)).rows;
    for (const row of open) {
      if (found.some((f) => sameEpisode(row, f))) continue;
      const pending = ['waiting', 'processing', 'held'].includes(row.status);
      const late = (row.end_ymd || row.start_ymd) < today;
      await save(row.id, { closed_at: now, ...(pending ? { status: late ? 'failed' : 'skipped', finished_at: now,
        reason: late ? `The class ended before the learner could be emailed. ${row.reason || ''}`.trim()
          : 'The learner is on this class again or on another class of the course: no email is sent.' } : {}) });
      if (pending && !late) out.skipped++;
    }
    for (const f of found) {
      if (open.some((row) => sameEpisode(row, f))) continue;
      const old = isOldNews(last, now, f);
      await pool.query(
        `INSERT INTO learner_cancellation (course_run_uuid, course_run_id, course_title, start_date, learner_name, learner_emails, enrolment_ref, cause, cancelled_in, status, reason, finished_at)
         SELECT $1, $2, c.title, $3::date, $4, $5::text[], $6, $7, $8, $9, $10, CASE WHEN $9 = 'baseline' THEN NOW() END FROM course c WHERE c.id::text = $11`,
        [f.runUuid, f.runId, f.startDate, f.name, f.emails, f.ref, f.cause, f.where, old ? 'baseline' : 'waiting',
          old ? 'Cancelled before this workflow was watching: nothing is done and no email is sent.' : null, f.courseId]);
      if (old) out.baseline++; else out.recorded++;
    }
    await pool.query(`INSERT INTO learner_cancellation_scan (scope, last_scan_at) VALUES ('*', NOW()) ON CONFLICT (scope) DO UPDATE SET last_scan_at = NOW()`);

    // The app stopped in the middle of one: a clean-up is safe to repeat, an email is not.
    await pool.query(`UPDATE learner_cancellation SET status = 'waiting' WHERE status = 'processing' AND updated_at < NOW() - INTERVAL '30 minutes'`);
    await pool.query(`UPDATE learner_cancellation SET status = 'failed', finished_at = NOW(), reason = 'The app stopped while the email was going out, so it may or may not have been sent. Check the Sent folder; it is not sent again.'
                       WHERE status = 'sending' AND updated_at < NOW() - INTERVAL '30 minutes'`);

    const cache = new Map<string, Promise<TpgEnrolment[] | null>>();
    const readClass = (runUuid: string) => {
      if (!cache.has(runUuid)) cache.set(runUuid, readRunEnrolments(runUuid).catch(() => null));
      return cache.get(runUuid)!;
    };
    // Also an email that went while the enrolment was still live on TPGateway: its claim and invoices follow once it is cancelled there.
    const due = (await pool.query<NoticeRow>(
      `SELECT n.*, n.id::text AS id FROM learner_cancellation n
        WHERE n.closed_at IS NULL AND n.created_at < NOW() - INTERVAL '${CANCELLATION_WAIT_MINUTES} minutes'
          AND (n.status IN ('waiting', 'held') OR (n.status = 'sent' AND n.cleaned_at IS NULL AND n.updated_at < NOW() - INTERVAL '3 hours')) AND ${await notStoppedSql(`'notice:' || n.id::text`)}
        ORDER BY n.status = 'sent', n.updated_at LIMIT ${MAX_PER_RUN}`)).rows;
    for (const row of due) {
      if (await runStopRequested()) break;
      const seen = found.find((x) => sameEpisode(row, x));
      if (!seen) continue;
      // As first seen: a class this flow emptied and cancelled is still one learner's withdrawal.
      const f = { ...seen, cause: row.cause };
      const claimed = await pool.query(`UPDATE learner_cancellation SET status = 'processing', updated_at = NOW() WHERE id = $1 AND status = $2`, [row.id, row.status]);
      if (!claimed.rowCount) continue;
      let result: Finish;
      try {
        result = await processOne(row, f, readClass);
        if (row.email_sent_at) result = { status: 'sent', reason: null };
      } catch (e) {
        console.error(`[learner-cancellation] ${row.id}:`, e);
        const sending = (await pool.query(`SELECT status FROM learner_cancellation WHERE id = $1`, [row.id])).rows[0]?.status === 'sending';
        result = row.email_sent_at ? { status: 'sent', reason: null }
          : sending ? { status: 'failed', reason: `The email may or may not have gone (${errorText(e)}). Check the Sent folder; it is not sent again.` }
            : { status: 'held', reason: `${errorText(e)}. Tried again on the next run.` };
        out.errors.push(`${f.runId} ${f.ref || ''}: ${errorText(e)}`);
      }
      await save(row.id, { status: result.status, reason: result.reason, ...(!row.email_sent_at && ['sent', 'skipped', 'failed'].includes(result.status) ? { finished_at: new Date() } : {}) });
      if (result.status === 'sent' && !row.email_sent_at) out.sent++;
      else if (result.status === 'skipped') out.skipped++;
      else if (result.status === 'waiting') out.waiting++;
      else if (result.status !== 'sent') out.held++;
    }
    return out;
  } finally {
    running = false;
  }
}
