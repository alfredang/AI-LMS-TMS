/**
 * The daily due date check: reads every open invoice from QuickBooks, finds its class, compares the due date
 * with the rule and tells the Finance team about the new ones. Rule and wording: ./invoiceDueDateCheckRule.ts.
 *
 * READ-ONLY on QuickBooks, SSG and every business table. Its one table, invoice_due_date_finding, remembers
 * what Finance was already told (no names, no amounts), so the same invoice is not emailed every day.
 * Scheduler job check_invoice_due_dates; workflow "Invoice Due Date Check Agentic Flow" (Agentic Workflows → Finance).
 */
import * as XLSX from 'xlsx';
import pool from '../db';
import { callQbProxyData } from './qbProxyClient';
import {
  buildDueDateEmail, checkInvoice, countByKind, FINDING_HEADERS, findingFingerprint, findingMoney, findingRow, INVOICE_DUE_DATE_CHECK_TASK_ID,
  INVOICE_KINDS, invoiceKind, invoiceRefs, KIND_LABELS, kindLine,
  type ClassDates, type DueDateFinding, type KindCount, type OpenInvoice,
} from './invoiceDueDateCheckRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { XLSX_MIME } from '../orderIntake/formDataWorkbookRule';
import type { ExecutionStep } from '../sop/workflowExecutionRule';
import { runStopRequested } from '../sop/workflowStop';
import { staffTeamEmails } from '../staffTeams/staffTeams';
import { splitRecipients } from '../trainers/trainerGapReminderRule';

const INDIVIDUAL_CUSTOMER = process.env.QBO_DA_MAIN_CUSTOMER_NAME || 'WSQ Individual (Not for Company)';
const PAGE = 1000;

let ready: Promise<void> | null = null;
/** Twin: database/migrations/invoice_due_date_finding.sql. */
export function ensureDueDateFindingTable(): Promise<void> {
  ready ??= pool.query(`CREATE TABLE IF NOT EXISTS invoice_due_date_finding (
      qbo_invoice_id TEXT PRIMARY KEY,
      doc_number     TEXT,
      fingerprint    TEXT NOT NULL,
      first_found_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_found_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      emailed_at     TIMESTAMPTZ
    )`).then(() => undefined).catch((e) => { ready = null; throw e; });
  return ready;
}

const str = (v: unknown) => String(v ?? '').trim();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readPage(start: number): Promise<any[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const data: any = await callQbProxyData({
        action: 'query', entity: 'invoice', app: 'app1',
        query: `SELECT * FROM Invoice WHERE Balance > '0' ORDERBY Id STARTPOSITION ${start} MAXRESULTS ${PAGE}`,
      });
      return data?.QueryResponse?.Invoice ?? [];
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 10_000 * (attempt + 1)));
    }
  }
}

/** Every open invoice; null when staff stopped the run (a part of the list must never pass for all of it). */
async function readOpenInvoices(): Promise<OpenInvoice[] | null> {
  const byId = new Map<string, OpenInvoice>();
  for (let start = 1; ; start += PAGE) {
    if (await runStopRequested()) return null;
    const page = await readPage(start);
    for (const i of page) {
      byId.set(str(i.Id), {
        id: str(i.Id), docNumber: str(i.DocNumber), customer: str(i.CustomerRef?.name), invoiceDate: str(i.TxnDate).slice(0, 10),
        dueDate: str(i.DueDate).slice(0, 10) || null, balance: Number(i.Balance) || 0,
        text: (Array.isArray(i.Line) ? i.Line : []).map((l: any) => str(l?.Description)).filter(Boolean).join('\n'),
      });
    }
    if (page.length < PAGE) return [...byId.values()];
  }
}

/** key → set of values, from rows { k, v }. */
function multi(rows: { k: string | null; v: string | null }[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { k, v } of rows) if (k && v) (out.get(k) ?? out.set(k, new Set()).get(k)!).add(v);
  return out;
}

/** The class or classes each invoice is for: number or cited reference → enrolment → course run → dates. */
async function classesOfInvoices(invoices: OpenInvoice[]): Promise<Map<string, ClassDates[]>> {
  const refs = new Map(invoices.map((i) => [i.id, invoiceRefs(i)]));
  const all = (pick: (r: ReturnType<typeof invoiceRefs>) => (string | null)[]) => [...new Set([...refs.values()].flatMap(pick).filter((x): x is string => !!x))];
  const q = async (sql: string, list: string[]) => (list.length ? (await pool.query(sql, [list])).rows : []);

  const grantEnr = multi(await q(`SELECT UPPER(grant_id) AS k, UPPER(TRIM(enrollment_id)) AS v FROM ssg_grants WHERE UPPER(grant_id) = ANY($1::text[])`, all((r) => r.grants)));
  const apps = await q(`SELECT UPPER(application_id) AS k, UPPER(TRIM(enrolment_id)) AS enr, course_run_id::text AS run FROM da_application WHERE UPPER(application_id) = ANY($1::text[])`, all((r) => [r.applicationId]));
  const appEnr = multi(apps.map((r: any) => ({ k: r.k, v: r.enr })));
  const appRun = multi(apps.map((r: any) => ({ k: r.k, v: r.run })));
  const sfecEnr = multi(await q(`SELECT UPPER(TRIM(skillsfuture_credit_claim_id)) AS k, UPPER(TRIM(enrolment_id)) AS v FROM company_application WHERE UPPER(TRIM(skillsfuture_credit_claim_id)) = ANY($1::text[])`, all((r) => [r.sfecClaimId])));
  const numbers = [...new Set(invoices.map((i) => i.docNumber.toUpperCase()).filter(Boolean))];
  const docEnr = multi(await q(
    `SELECT UPPER(TRIM(qbo_doc_number)) AS k, UPPER(TRIM(enrolment_id)) AS v FROM invoice_jobs WHERE UPPER(TRIM(qbo_doc_number)) = ANY($1::text[])
     UNION SELECT UPPER(TRIM(invoice_doc_number)), UPPER(TRIM(enrolment_id)) FROM da_application WHERE UPPER(TRIM(invoice_doc_number)) = ANY($1::text[])`, numbers));

  const enrolmentsOf = (i: OpenInvoice): Set<string> => {
    const r = refs.get(i.id)!;
    return new Set([
      ...r.enrolments, ...r.grants.flatMap((g) => [...(grantEnr.get(g) ?? [])]),
      ...(r.applicationId ? appEnr.get(r.applicationId) ?? [] : []), ...(r.sfecClaimId ? sfecEnr.get(r.sfecClaimId) ?? [] : []),
      ...(docEnr.get(i.docNumber.toUpperCase()) ?? []),
    ]);
  };
  const enrolments = [...new Set(invoices.flatMap((i) => [...enrolmentsOf(i)]))];
  const enrRun = multi(await q(
    `SELECT UPPER(TRIM(enrolment_id)) AS k, course_run_id::text AS v FROM ssg_enrolments WHERE UPPER(TRIM(enrolment_id)) = ANY($1::text[])
     UNION SELECT UPPER(TRIM(enrolment_reference)), course_run_id::text FROM ssg_enrolment_record WHERE UPPER(TRIM(enrolment_reference)) = ANY($1::text[])`, enrolments));
  const appRunByEnr = multi(await q(`SELECT UPPER(TRIM(enrolment_id)) AS k, course_run_id::text AS v FROM da_application WHERE UPPER(TRIM(enrolment_id)) = ANY($1::text[])`, enrolments));

  const runsOf = (i: OpenInvoice): string[][] => {
    const r = refs.get(i.id)!;
    const ids = [...enrolmentsOf(i)];
    // Best source first; the next is used only when the one before has no class with dates.
    return [
      ids.flatMap((e) => [...(enrRun.get(e) ?? [])]),
      [...ids.flatMap((e) => [...(appRunByEnr.get(e) ?? [])]), ...(r.applicationId ? appRun.get(r.applicationId) ?? [] : [])],
      r.printedRuns,
    ].map((list) => [...new Set(list)]);
  };
  const runIds = [...new Set(invoices.flatMap((i) => runsOf(i).flat()))];
  const runs = new Map<string, ClassDates>();
  for (const r of await q(
    `SELECT DISTINCT ON (k) k, start_date, end_date, cancelled FROM (
       SELECT course_run_id::text AS k, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(COALESCE(end_date, start_date), 'YYYY-MM-DD') AS end_date,
              COALESCE(class_status::text, '') = 'Cancelled' AS cancelled, COALESCE(is_deleted, false) AS deleted
         FROM course_run WHERE course_run_id::text = ANY($1::text[])
       UNION ALL
       SELECT id::text, to_char(start_date, 'YYYY-MM-DD'), to_char(COALESCE(end_date, start_date), 'YYYY-MM-DD'),
              COALESCE(class_status::text, '') = 'Cancelled', COALESCE(is_deleted, false)
         FROM course_run WHERE id::text = ANY($1::text[])) x
      ORDER BY k, deleted, (end_date IS NULL)`, runIds)) {
    runs.set(r.k, { runId: r.k, start: r.start_date, end: r.end_date, cancelled: r.cancelled === true });
  }
  return new Map(invoices.map((i) => {
    for (const list of runsOf(i)) {
      const found = list.map((id) => runs.get(id)).filter((c): c is ClassDates => !!c && !!c.end);
      if (found.length) return [i.id, found];
    }
    return [i.id, []];
  }));
}

function findingsWorkbook(fresh: DueDateFinding[], counts: KindCount[]): Buffer {
  const book = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet([['Type', 'Open invoices'], ...counts.map((c) => [KIND_LABELS[c.kind], kindLine(c)])]);
  summary['!cols'] = [{ wch: 38 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(book, summary, 'Summary');
  const sheet = XLSX.utils.aoa_to_sheet([FINDING_HEADERS, ...fresh.map(findingRow)]);
  sheet['!cols'] = [18, 34, 36, 22, 13, 22, 20, 18, 18, 26, 70].map((wch) => ({ wch }));
  sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: fresh.length, c: FINDING_HEADERS.length - 1 } }) };
  XLSX.utils.book_append_sheet(book, sheet, 'Invoices');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** The job's Recipients in Scheduler (first To, the others Cc), else the Finance team (Company Setting → Teams). */
async function recipients(): Promise<string[]> {
  const saved = await pool.query(`SELECT alert_recipients FROM scheduler_config WHERE id = $1`, [INVOICE_DUE_DATE_CHECK_TASK_ID])
    .then((r) => splitRecipients(r.rows[0]?.alert_recipients)).catch(() => [] as string[]);
  return saved.length ? saved : staffTeamEmails('finance');
}

export interface DueDateCheckSummary {
  dryRun: boolean;
  stopped: boolean;
  openInvoices: number;
  counts: KindCount[];
  /** Invoices that do not follow the rule or could not be checked, and the ones Finance has not been told about. */
  findings: number;
  findingsBalance: number;
  fresh: number;
  email: string;
  items: { docNumber: string; kind: string; issue: string; dueDate: string | null; expected: string | null; balance: number; courseRuns: string[]; note: string }[];
  executionSteps: ExecutionStep[];
}

export async function runInvoiceDueDateCheck(options: { dryRun?: boolean; previewTo?: string } = {}): Promise<DueDateCheckSummary> {
  const dryRun = options.dryRun !== false;
  const invoices = await readOpenInvoices();
  if (!invoices) {
    return { dryRun, stopped: true, openInvoices: 0, counts: [], findings: 0, findingsBalance: 0, fresh: 0, email: 'not sent: the run was stopped', items: [],
      executionSteps: [{ name: 'Read the open invoices from QuickBooks', status: 'stopped', detail: 'Stopped by staff: nothing was checked or emailed' }] };
  }
  const classes = await classesOfInvoices(invoices);
  const checked = invoices.map((i) => {
    const kind = invoiceKind(i, INDIVIDUAL_CUSTOMER);
    return { kind, finding: checkInvoice(i, kind, classes.get(i.id) ?? []) };
  });
  const counts = countByKind(checked);
  const findings = checked.flatMap((c) => (c.finding ? [c.finding] : [])).sort((a, b) =>
    INVOICE_KINDS.indexOf(a.kind) - INVOICE_KINDS.indexOf(b.kind) || a.invoice.docNumber.localeCompare(b.invoice.docNumber));

  // A preview writes nothing, so it also works before the table exists.
  if (!dryRun) await ensureDueDateFindingTable();
  const known = new Map<string, string>();
  if ((await pool.query(`SELECT to_regclass('public.invoice_due_date_finding') AS t`)).rows[0]?.t) {
    for (const r of (await pool.query(`SELECT qbo_invoice_id, fingerprint FROM invoice_due_date_finding WHERE emailed_at IS NOT NULL`)).rows) known.set(r.qbo_invoice_id, r.fingerprint);
  }
  const fresh = findings.filter((f) => known.get(f.invoice.id) !== findingFingerprint(f));

  const mail = buildDueDateEmail(fresh, counts, findings.length);
  let email = 'nothing new to report';
  let emailFailed = false;
  if (mail) {
    const list = options.previewTo ? splitRecipients(options.previewTo) : await recipients();
    if (dryRun && !options.previewTo) email = 'dry run';
    else if (!list.length) { email = 'not sent: no recipients (Scheduler → Recipients, or the Finance team in Company Setting → Teams)'; emailFailed = true; }
    else {
      const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
      const sent = await sendViaGmailOAuth({
        to: list[0], cc: list.slice(1), subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
        attachments: [{ filename: `Invoice_Due_Dates_${day}.xlsx`, content: findingsWorkbook(fresh, counts), contentType: XLSX_MIME }],
      }).catch((e) => ({ ok: false as const, error: errorText(e), uncertain: true }));
      // An uncertain outcome may have delivered it: counted as sent, so Finance does not get the list twice.
      emailFailed = !sent.ok && sent.uncertain !== true;
      email = sent.ok ? 'sent' : sent.uncertain ? `outcome uncertain, not sent again: ${sent.error || 'Gmail gave no answer'}` : `not sent: ${sent.error || 'Gmail send failed'}`;
    }
  }

  if (!dryRun) {
    // A preview address is not Finance: only the real email counts as told.
    const told = !!mail && !emailFailed && !options.previewTo;
    await pool.query(
      `INSERT INTO invoice_due_date_finding AS d (qbo_invoice_id, doc_number, fingerprint, emailed_at)
       SELECT id, doc, fp, CASE WHEN $4::boolean THEN NOW() END FROM unnest($1::text[], $2::text[], $3::text[]) AS x(id, doc, fp)
       ON CONFLICT (qbo_invoice_id) DO UPDATE SET doc_number = EXCLUDED.doc_number, last_found_at = NOW(), fingerprint = EXCLUDED.fingerprint,
         emailed_at = CASE WHEN d.fingerprint = EXCLUDED.fingerprint AND d.emailed_at IS NOT NULL THEN d.emailed_at ELSE EXCLUDED.emailed_at END`,
      [findings.map((f) => f.invoice.id), findings.map((f) => f.invoice.docNumber), findings.map(findingFingerprint), told]);
    // Corrected, paid or voided since: forgotten, so the same mistake coming back is reported again. Never on an
    // empty answer from QuickBooks: that would forget everything and email the whole list again.
    if (invoices.length) await pool.query(`DELETE FROM invoice_due_date_finding WHERE NOT (qbo_invoice_id = ANY($1::text[]))`, [findings.map((f) => f.invoice.id)]);
  }

  const balance = findingMoney(findings);
  const executionSteps: ExecutionStep[] = [
    { name: 'Read the open invoices from QuickBooks', status: 'completed', detail: `${invoices.length.toLocaleString('en-SG')} open invoices` },
    ...counts.map((c): ExecutionStep => ({ name: `Check ${KIND_LABELS[c.kind]} due dates`, status: 'completed', detail: kindLine(c) })),
    { name: 'List what does not follow the rules', status: 'completed', detail: `${findings.length.toLocaleString('en-SG')} invoices, S$${balance.toLocaleString('en-SG', { minimumFractionDigits: 2 })}; ${fresh.length.toLocaleString('en-SG')} new or changed since the last email` },
    { name: 'Email the Finance team', status: emailFailed ? 'failed' : mail ? 'completed' : 'skipped', detail: email },
  ];
  console.log(`📆 [invoice-due-dates] ${dryRun ? 'dry run: ' : ''}${invoices.length} open, ${findings.length} findings, ${fresh.length} new; email ${email}`);
  return {
    dryRun, stopped: false, openInvoices: invoices.length, counts, findings: findings.length, findingsBalance: balance, fresh: fresh.length, email,
    items: findings.map((f) => ({ docNumber: f.invoice.docNumber, kind: f.kind, issue: f.issue, dueDate: f.invoice.dueDate, expected: f.expected, balance: f.invoice.balance, courseRuns: f.classes.map((c) => c.runId), note: f.note })),
    executionSteps,
  };
}
