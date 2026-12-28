/**
 * Receipt Agentic Flow, the service (rule and the user's request: ./paymentReceiptRule.ts).
 *
 *   checkQuickBooksPayments  job check_invoice_payments: reads the Payments QuickBooks changed lately and
 *                            receipts those applied to a learner's invoice (invoice_jobs);
 *   markInvoicePaid          Finance or Admin press Paid on an invoice (Finance → Invoices → Receipt):
 *                            uses the Payment QuickBooks has, else records one for the open balance;
 *   issueReceipt             both end here: QuickBooks' PDF of the Payment is kept in payment_receipt, emailed
 *                            to the learner once (template payment_receipt_learner, Cc the Finance team) and
 *                            listed on the learner's Billing History by a signed link.
 *
 * The scheduled check never records a payment and never changes QuickBooks. Only Payments dated on or after
 * the day it first ran for real are receipted by themselves (order_intake_setting.payment_receipt_from), so
 * switching the job on emails nobody about an old payment; staff can still press Paid on any invoice.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import pool from '../db';
import { ensureInvoiceJobsTable } from '../services/invoiceJobs';
import { ensureOrderIntakeSchema } from '../orderIntake/orderIntakeSchema';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { renderOrderEmail, splitAddresses } from '../orderIntake/orderIntakeRule';
import { baseVars } from '../orderIntake/orderIntakeEmail';
import { loadStaffTeams, type StaffTeams } from '../staffTeams/staffTeams';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import {
  isVoidedQboInvoice, qboCreatePayment, qboFetchPaymentPdf, qboQuery, qboReadInvoice, qboReadPayment,
} from '../services/qboInvoiceService';
import { isStopped, runStopRequested } from '../sop/workflowStop';
import {
  RECEIPT_CHECK_DAYS, RECEIPT_RUN_LIMIT, changedPaymentsQuery, isVoidedPayment, markPaidPlan, money, paymentBody,
  paymentInvoiceLines, receiptDetailsHtml, receiptDueByItself, receiptEmailState, receiptNumber, receiptPdfName,
  formatMoney, receiptDateLabel, type PaymentOnInvoice,
} from './paymentReceiptRule';

/** Twin of database/migrations/payment_receipt.sql: change both together. Holds no NRIC and no phone number. */
const RECEIPT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS payment_receipt (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  qbo_payment_id   TEXT NOT NULL,
  qbo_invoice_id   TEXT NOT NULL,
  invoice_job_id   UUID,
  user_id          UUID,
  learner_name     TEXT,
  learner_email    TEXT,
  enrolment_id     TEXT,
  course_code      TEXT,
  course_title     TEXT,
  course_run_id    TEXT,
  invoice_no       TEXT,
  amount           NUMERIC(12,2),
  payment_date     DATE,
  payment_ref      TEXT,
  payment_method   TEXT,
  source           TEXT NOT NULL,              -- quickbooks (the scheduled check) | staff (Paid on the invoice)
  recorded_payment BOOLEAN NOT NULL DEFAULT FALSE,   -- the TMS recorded the Payment in QuickBooks
  marked_by        TEXT,
  pdf              BYTEA,
  email_claimed_at TIMESTAMPTZ,
  emailed_at       TIMESTAMPTZ,
  emailed_to       TEXT,
  email_cc         TEXT,
  email_error      TEXT,
  voided_at        TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (qbo_payment_id, qbo_invoice_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_user ON payment_receipt (user_id);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_job ON payment_receipt (invoice_job_id);
CREATE INDEX IF NOT EXISTS idx_payment_receipt_email ON payment_receipt (lower(learner_email));`;

let ensured: Promise<void> | null = null;
export function ensurePaymentReceiptTable(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      await ensureInvoiceJobsTable();
      await ensureOrderIntakeSchema();   // payment_receipt_from lives on order_intake_setting
      await pool.query(RECEIPT_TABLE_SQL);
    })().catch((e) => { ensured = null; throw e; });
  }
  return ensured;
}

// ── Signed link (the same design as a proforma's) ───────────────────────────────────────────────

function receiptSecret(): string {
  const key = process.env.JWT_SECRET || process.env.AI_OAUTH_ENCRYPTION_KEY || process.env.SCHEDULER_SECRET
    || process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!key) throw new Error('No server secret for receipt links (JWT_SECRET)');
  return key;
}
export function receiptSignature(id: string): string {
  return createHmac('sha256', receiptSecret()).update(`receipt.${id.toLowerCase()}`).digest('base64url').slice(0, 32);
}
export function receiptSignatureValid(id: unknown, sig: unknown): boolean {
  if (typeof id !== 'string' || typeof sig !== 'string' || !sig) return false;
  const want = Buffer.from(receiptSignature(id));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
export function receiptLink(id: string): string {
  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  return `${site}/api/public/receipt/${id}?k=${receiptSignature(id)}`;
}

// ── The invoice a payment is for ────────────────────────────────────────────────────────────────

interface InvoiceJob {
  id: string; qbo_invoice_id: string; invoice_no: string | null; enrolment_id: string | null; user_id: string | null;
  learner_email: string | null; learner_name: string | null; course_code: string | null; course_title: string | null;
  course_run_id: string | null; start_date: string | null; end_date: string | null;
}

const JOB_SQL = `
  SELECT j.id::text, TRIM(j.qbo_invoice_id) AS qbo_invoice_id, COALESCE(NULLIF(TRIM(j.invoice_no), ''), NULLIF(TRIM(j.qbo_doc_number), '')) AS invoice_no,
         NULLIF(TRIM(j.enrolment_id), '') AS enrolment_id, j.user_id::text, NULLIF(LOWER(TRIM(j.learner_email)), '') AS learner_email,
         COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(da.trainee_name), '')) AS learner_name,
         NULLIF(TRIM(j.course_code), '') AS course_code, COALESCE(c.title, da.course_title) AS course_title,
         COALESCE(run.course_run_id, da.course_run_id::text) AS course_run_id,
         COALESCE(run.start_date, da.course_start_date::date::text) AS start_date, COALESCE(run.end_date, da.course_end_date::date::text) AS end_date
    FROM public.invoice_jobs j
    LEFT JOIN app_user u ON u.id = j.user_id
    LEFT JOIN LATERAL (SELECT c.title FROM course c
                        WHERE c.course_code = j.course_code OR c.new_course_code = j.course_code LIMIT 1) c ON true
    LEFT JOIN LATERAL (SELECT cr.course_run_id::text, cr.start_date::date::text AS start_date, cr.end_date::date::text AS end_date
                         FROM enrollment e JOIN course_run cr ON cr.id = e.course_run_id
                        WHERE LOWER(TRIM(e.enrolment_id::text)) = LOWER(TRIM(j.enrolment_id)) LIMIT 1) run ON true
    LEFT JOIN LATERAL (SELECT d.trainee_name, d.course_title, d.course_run_id, d.course_start_date, d.course_end_date
                         FROM da_application d
                        WHERE LOWER(TRIM(d.enrolment_id::text)) = LOWER(TRIM(j.enrolment_id)) LIMIT 1) da ON true
   WHERE j.status = 'done' AND NULLIF(TRIM(j.qbo_invoice_id), '') IS NOT NULL`;

async function jobsByInvoiceId(invoiceIds: string[]): Promise<Map<string, InvoiceJob>> {
  if (!invoiceIds.length) return new Map();
  const { rows } = await pool.query<InvoiceJob>(`${JOB_SQL} AND TRIM(j.qbo_invoice_id) = ANY($1::text[])`, [invoiceIds]);
  return new Map(rows.map((r) => [r.qbo_invoice_id, r]));
}
async function jobById(id: string): Promise<InvoiceJob | null> {
  return (await pool.query<InvoiceJob>(`${JOB_SQL} AND j.id = $1::uuid`, [id])).rows[0] ?? null;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);
const sgtToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

// ── One receipt ─────────────────────────────────────────────────────────────────────────────────

export interface IssuedReceipt {
  id: string | null;
  receiptNo: string;
  invoiceNo: string | null;
  learner: string;
  amount: number;
  paymentDate: string | null;
  /** sent = emailed now; already_sent; would_send (dry run); no_email = no address to send to; failed. */
  email: 'sent' | 'already_sent' | 'would_send' | 'no_email' | 'failed';
  emailedTo?: string;
  detail?: string;
}

interface IssueOptions {
  source: 'quickbooks' | 'staff';
  recordedPayment?: boolean;
  markedBy?: string | null;
  dryRun?: boolean;
  /** Send again although it was sent (staff's Resend). */
  resend?: boolean;
}

interface MailContext { templates: Awaited<ReturnType<typeof loadOrderEmailTemplates>>; teams: Partial<StaffTeams> }
async function mailContext(): Promise<MailContext> {
  return { templates: await loadOrderEmailTemplates(), teams: await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>)) };
}

/** Keep the receipt of one Payment on one invoice, with QuickBooks' PDF, and email it to the learner once. */
async function issueReceipt(job: InvoiceJob, line: PaymentOnInvoice, opts: IssueOptions, ctx?: MailContext): Promise<IssuedReceipt> {
  const receiptNo = receiptNumber({ reference: line.reference, invoiceNo: job.invoice_no, paymentId: line.paymentId });
  const base: IssuedReceipt = {
    id: null, receiptNo, invoiceNo: job.invoice_no, learner: job.learner_name || job.learner_email || '', amount: line.amount,
    paymentDate: line.date, email: 'would_send',
  };
  if (opts.dryRun) {
    const known = (await pool.query(`SELECT id::text, emailed_at FROM payment_receipt WHERE qbo_payment_id = $1 AND qbo_invoice_id = $2`,
      [line.paymentId, line.invoiceId])).rows[0];
    const state = receiptEmailState({ emailedAt: known?.emailed_at, learnerEmail: job.learner_email });
    return { ...base, id: known?.id ?? null, email: state === 'sent' ? 'already_sent' : state === 'no_email' ? 'no_email' : 'would_send', emailedTo: job.learner_email || undefined };
  }

  const saved = (await pool.query<{ id: string; emailed_at: string | null; has_pdf: boolean }>(
    `INSERT INTO payment_receipt (qbo_payment_id, qbo_invoice_id, invoice_job_id, user_id, learner_name, learner_email, enrolment_id,
                                  course_code, course_title, course_run_id, invoice_no, amount, payment_date, payment_ref, payment_method,
                                  source, recorded_payment, marked_by)
     VALUES ($1, $2, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13::date, $14, $15, $16, $17, $18)
     ON CONFLICT (qbo_payment_id, qbo_invoice_id) DO UPDATE SET
       amount = EXCLUDED.amount, payment_date = EXCLUDED.payment_date, payment_ref = EXCLUDED.payment_ref,
       payment_method = EXCLUDED.payment_method, voided_at = NULL, updated_at = NOW()
     RETURNING id::text, emailed_at, pdf IS NOT NULL AS has_pdf`,
    [line.paymentId, line.invoiceId, job.id, job.user_id, job.learner_name, job.learner_email, job.enrolment_id, job.course_code,
      job.course_title, job.course_run_id, job.invoice_no, line.amount, line.date, line.reference, line.method,
      opts.source, opts.recordedPayment === true, opts.markedBy || null],
  )).rows[0];
  const out: IssuedReceipt = { ...base, id: saved.id };

  // QuickBooks' own PDF of the Payment is the receipt; it is kept so Billing History never depends on QuickBooks.
  let pdf: Buffer | null = saved.has_pdf
    ? (await pool.query<{ pdf: Buffer }>(`SELECT pdf FROM payment_receipt WHERE id = $1::uuid`, [saved.id])).rows[0]?.pdf ?? null
    : null;
  if (!pdf) {
    try {
      pdf = await qboFetchPaymentPdf(undefined, line.paymentId);
      await pool.query(`UPDATE payment_receipt SET pdf = $2, updated_at = NOW() WHERE id = $1::uuid`, [saved.id, pdf]);
    } catch (error) {
      const detail = `QuickBooks receipt PDF: ${errorText(error)}`;
      await pool.query(`UPDATE payment_receipt SET email_error = $2, updated_at = NOW() WHERE id = $1::uuid`, [saved.id, detail]);
      return { ...out, email: 'failed', detail };
    }
  }

  if (saved.emailed_at && !opts.resend) return { ...out, email: 'already_sent' };
  if (receiptEmailState({ emailedAt: null, learnerEmail: job.learner_email }) === 'no_email') {
    const detail = 'The invoice has no learner email: the receipt is on Billing History only.';
    await pool.query(`UPDATE payment_receipt SET email_error = $2, updated_at = NOW() WHERE id = $1::uuid`, [saved.id, detail]);
    return { ...out, email: 'no_email', detail };
  }

  // Claim before the email leaves, so the scheduled check and a staff click can never both send it.
  const claimed = (await pool.query(
    `UPDATE payment_receipt SET email_claimed_at = NOW() WHERE id = $1::uuid AND ($2::boolean OR emailed_at IS NULL)
        AND (email_claimed_at IS NULL OR email_claimed_at < NOW() - INTERVAL '30 minutes' OR emailed_at IS NOT NULL) RETURNING id`,
    [saved.id, opts.resend === true],
  )).rowCount;
  if (!claimed) return { ...out, email: 'already_sent', detail: 'Another run is sending it.' };

  const to = job.learner_email as string;
  let cc: string[] = [];
  let mail: { subject: string; html: string };
  // Anything that fails while the email is being put together releases the claim: nothing has left yet.
  try {
  const { templates, teams } = ctx ?? await mailContext();
  cc = ccWithTeams('payment_receipt_learner', splitAddresses(templates.payment_receipt_learner.cc).valid, teams, [to]);
  const vars = {
    ...(await baseVars({ orderNumber: '', courseTitle: job.course_title || job.course_code || '', courseCode: job.course_code || '',
      startDate: job.start_date, endDate: job.end_date, courseRunId: job.course_run_id || '' })),
    LEARNER_NAME: job.learner_name || 'Learner', RECEIPT_NUMBER: receiptNo, INVOICE_NUMBER: job.invoice_no || '-',
    ENROLMENT_ID: job.enrolment_id || '-', AMOUNT_PAID: formatMoney(line.amount), PAYMENT_DATE: receiptDateLabel(line.date),
    RECEIPT_LINK: receiptLink(saved.id),
    RECEIPT_DETAILS: receiptDetailsHtml({ receiptNo, invoiceNo: job.invoice_no || '', amount: line.amount, date: line.date, method: line.method, enrolmentId: job.enrolment_id }),
  };
  mail = renderOrderEmail(templates.payment_receipt_learner, vars);
  } catch (error) {
    const detail = `Receipt email not prepared: ${errorText(error)}`;
    await pool.query(`UPDATE payment_receipt SET email_error = $2, email_claimed_at = NULL, updated_at = NOW() WHERE id = $1::uuid`, [saved.id, detail]);
    return { ...out, email: 'failed', detail };
  }
  // A send that throws may still have delivered: it is treated as uncertain, so the claim stays.
  const sent = await sendViaGmailOAuth({
    to, cc, subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
    attachments: [{ filename: receiptPdfName(job.invoice_no, line.paymentId), content: pdf, contentType: 'application/pdf' }],
  }).catch((error) => ({ ok: false as const, error: errorText(error), uncertain: true }));
  if (!sent.ok) {
    const detail = `${sent.error || 'Gmail send failed'}${sent.uncertain ? ' (outcome uncertain: not retried, check the sent mail)' : ''}`;
    // An uncertain outcome may have delivered the email: the claim stays, so nobody gets a receipt twice.
    await pool.query(
      `UPDATE payment_receipt SET email_error = $2, email_claimed_at = CASE WHEN $3::boolean THEN email_claimed_at ELSE NULL END,
              emailed_at = CASE WHEN $3::boolean THEN COALESCE(emailed_at, NOW()) ELSE emailed_at END, updated_at = NOW() WHERE id = $1::uuid`,
      [saved.id, detail, sent.uncertain === true]);
    return { ...out, email: 'failed', detail };
  }
  await pool.query(
    `UPDATE payment_receipt SET emailed_at = NOW(), emailed_to = $2, email_cc = $3, email_error = NULL, updated_at = NOW() WHERE id = $1::uuid`,
    [saved.id, to, cc.join(', ')]);
  console.log(`🧾 [payment-receipt] ${receiptNo} (invoice ${job.invoice_no || line.invoiceId}) → ${[to, ...cc].join(', ')}`);
  return { ...out, email: 'sent', emailedTo: to };
}

// ── The scheduled check ─────────────────────────────────────────────────────────────────────────

export interface PaymentCheckSummary {
  dryRun: boolean;
  /** Payments dated before this day (SGT) are not receipted by the check itself. */
  from: string | null;
  days: number;
  paymentsRead: number;
  matched: number;
  sent: number;
  failed: number;
  waiting: number;
  stopped: boolean;
  items: (IssuedReceipt & { note?: string })[];
  /** For the Execution tab. */
  executionSteps: { name: string; status: 'completed' | 'failed' | 'skipped'; detail?: string }[];
}

async function receiptFromDate(dryRun: boolean): Promise<string | null> {
  const row = (await pool.query(`SELECT payment_receipt_from::text AS d FROM order_intake_setting WHERE id = 1`)).rows[0];
  if (row?.d) return row.d;
  if (dryRun) return null;
  // The first real run: from today on. Older payments are left to staff (Paid on the invoice).
  const set = await pool.query(
    `UPDATE order_intake_setting SET payment_receipt_from = (NOW() AT TIME ZONE 'Asia/Singapore')::date
      WHERE id = 1 AND payment_receipt_from IS NULL RETURNING payment_receipt_from::text AS d`);
  return set.rows[0]?.d ?? (await pool.query(`SELECT payment_receipt_from::text AS d FROM order_intake_setting WHERE id = 1`)).rows[0]?.d ?? null;
}

async function readChangedPayments(days: number): Promise<any[]> {
  const since = `${new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19)}Z`;
  const all: any[] = [];
  for (let start = 1; start <= 5000; start += 500) {
    const page = (await qboQuery(undefined, changedPaymentsQuery(since, start, 500)))?.QueryResponse?.Payment;
    const list = Array.isArray(page) ? page : [];
    all.push(...list);
    if (list.length < 500) break;
  }
  return all;
}

export async function checkQuickBooksPayments(options: { dryRun?: boolean; days?: number; limit?: number } = {}): Promise<PaymentCheckSummary> {
  const dryRun = options.dryRun !== false;
  const days = Math.min(60, Math.max(1, Math.floor(Number(options.days) || RECEIPT_CHECK_DAYS)));
  const limit = Math.min(200, Math.max(1, Math.floor(Number(options.limit) || RECEIPT_RUN_LIMIT)));
  await ensurePaymentReceiptTable();
  const from = await receiptFromDate(dryRun);
  const summary: PaymentCheckSummary = {
    dryRun, from, days, paymentsRead: 0, matched: 0, sent: 0, failed: 0, waiting: 0, stopped: false, items: [], executionSteps: [],
  };
  // A dry run before the first real run shows what a first run today would do.
  const effectiveFrom = from ?? sgtToday();

  let payments: any[];
  try {
    payments = await readChangedPayments(days);
  } catch (error) {
    summary.executionSteps.push({ name: 'Read payments from QuickBooks', status: 'failed', detail: errorText(error) });
    throw Object.assign(new Error(`QuickBooks payments could not be read: ${errorText(error)}`), { summary });
  }
  summary.paymentsRead = payments.length;
  summary.executionSteps.push({ name: 'Read payments from QuickBooks', status: 'completed', detail: `${payments.length} changed in the last ${days} day${days === 1 ? '' : 's'}` });

  // A Payment voided in QuickBooks: its receipt leaves Billing History.
  const voided = payments.filter(isVoidedPayment).map((p) => String(p?.Id ?? '')).filter(Boolean);
  if (voided.length && !dryRun) {
    await pool.query(`UPDATE payment_receipt SET voided_at = NOW(), updated_at = NOW() WHERE qbo_payment_id = ANY($1::text[]) AND voided_at IS NULL`, [voided]);
  }

  const lines = payments.flatMap(paymentInvoiceLines);
  const jobs = await jobsByInvoiceId([...new Set(lines.map((l) => l.invoiceId))]);
  const mine = lines.filter((l) => jobs.has(l.invoiceId));
  summary.matched = mine.length;
  summary.executionSteps.push({ name: 'Match payments to learner invoices', status: 'completed', detail: `${mine.length} payment${mine.length === 1 ? '' : 's'} on a learner invoice` });

  const done = new Set((await pool.query<{ k: string }>(
    `SELECT qbo_payment_id || ':' || qbo_invoice_id AS k FROM payment_receipt
      WHERE qbo_payment_id = ANY($1::text[]) AND voided_at IS NULL AND pdf IS NOT NULL AND (emailed_at IS NOT NULL OR learner_email IS NULL)`,
    [mine.map((l) => l.paymentId)])).rows.map((r) => r.k));
  const ctx = mine.length && !dryRun ? await mailContext() : undefined;
  let handled = 0;
  for (const line of mine) {
    if (done.has(`${line.paymentId}:${line.invoiceId}`)) continue;
    if (handled >= limit) { summary.waiting += 1; continue; }
    if (!dryRun && await runStopRequested()) { summary.stopped = true; break; }
    const job = jobs.get(line.invoiceId)!;
    const head = { id: null, receiptNo: receiptNumber({ reference: line.reference, invoiceNo: job.invoice_no, paymentId: line.paymentId }),
      invoiceNo: job.invoice_no, learner: job.learner_name || job.learner_email || '', amount: line.amount, paymentDate: line.date };
    if (!receiptDueByItself(line, effectiveFrom)) {
      summary.waiting += 1;
      summary.items.push({ ...head, email: 'would_send', note: `Dated before ${effectiveFrom}: not receipted by the check. Press Paid on the invoice to send it.` });
      continue;
    }
    if (!dryRun && await isStopped(`rec:invoice:${job.id}`)) {
      summary.waiting += 1;
      summary.items.push({ ...head, email: 'would_send', note: 'Stopped by staff on the Execution tab.' });
      continue;
    }
    handled += 1;
    try {
      const item = await issueReceipt(job, line, { source: 'quickbooks', dryRun }, ctx);
      summary.items.push(item);
      if (item.email === 'failed') summary.failed += 1; else if (item.email === 'sent' || item.email === 'would_send') summary.sent += 1;
    } catch (error) {
      summary.failed += 1;
      summary.items.push({ ...head, email: 'failed', detail: errorText(error) });
      console.warn(`⚠️ [payment-receipt] payment ${line.paymentId} on invoice ${line.invoiceId}: ${errorText(error)}`);
    }
  }
  const failures = summary.items.filter((i) => i.email === 'failed').map((i) => `${i.invoiceNo || i.receiptNo}: ${i.detail || 'failed'}`);
  summary.executionSteps.push(
    failures.length ? { name: 'Receipt emailed and added to Billing History', status: 'failed', detail: failures.join('\n').slice(0, 3000) }
      : summary.sent ? { name: 'Receipt emailed and added to Billing History', status: 'completed', detail: `${summary.sent} receipt${summary.sent === 1 ? '' : 's'}${dryRun ? ' would be sent' : ' sent'}${summary.waiting ? `, ${summary.waiting} left for staff or the next run` : ''}` }
        : { name: 'Receipt emailed and added to Billing History', status: 'skipped', detail: summary.waiting ? `${summary.waiting} left for staff or the next run` : 'No new payment on a learner invoice' });
  return summary;
}

// ── Paid on the invoice (Finance or Admin) ──────────────────────────────────────────────────────

export type MarkPaidResult =
  | { ok: true; recorded: boolean; receipts: IssuedReceipt[] }
  /** Nothing in QuickBooks yet: the page asks before the TMS records the payment. */
  | { ok: false; needsPayment: true; balance: number; total: number; invoiceNo: string | null }
  | { ok: false; needsPayment?: false; error: string };

/** One Paid at a time per invoice (a Postgres advisory lock), so two clicks never record two payments. */
async function withInvoiceLock<T>(invoiceId: string, fn: () => Promise<T>): Promise<T | null> {
  const client = await pool.connect();
  const key = `payment-receipt:${invoiceId}`;
  let held = false;
  try {
    held = (await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS ok`, [key])).rows[0]?.ok === true;
    if (!held) return null;
    return await fn();
  } finally {
    if (held) await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [key]).catch(() => {});
    client.release();
  }
}

export async function markInvoicePaid(input: {
  invoiceJobId: string;
  /** True once staff confirmed that the TMS records the payment in QuickBooks. */
  recordPayment?: boolean;
  paymentDate?: string;
  reference?: string;
  markedBy?: string | null;
}): Promise<MarkPaidResult> {
  await ensurePaymentReceiptTable();
  const job = await jobById(input.invoiceJobId);
  if (!job) return { ok: false, error: 'No finished QuickBooks invoice with this id.' };

  const result = await withInvoiceLock<MarkPaidResult>(job.qbo_invoice_id, async () => {
    let inv: Awaited<ReturnType<typeof qboReadInvoice>>;
    try {
      inv = await qboReadInvoice(undefined, job.qbo_invoice_id);
    } catch (error) {
      return { ok: false, error: `QuickBooks could not read invoice ${job.invoice_no || job.qbo_invoice_id}: ${errorText(error)}. Nothing was changed.` };
    }
    const plan = markPaidPlan(inv.raw, isVoidedQboInvoice(inv.raw));
    if (plan.action === 'refuse') return { ok: false, error: plan.reason };

    const paymentIds = [...plan.paymentIds];
    let recorded = false;
    if (plan.action === 'record') {
      if (!input.recordPayment) return { ok: false, needsPayment: true, balance: plan.balance, total: plan.total, invoiceNo: job.invoice_no };
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.paymentDate || '')) ? String(input.paymentDate) : sgtToday();
      if (date > sgtToday()) return { ok: false, error: 'The payment date cannot be in the future.' };
      const made = await qboCreatePayment(undefined, paymentBody({ invoice: inv.raw, balance: plan.balance, date, reference: input.reference, markedBy: input.markedBy }));
      if (!made.id) return { ok: false, error: 'QuickBooks did not return the payment it recorded. Check the invoice in QuickBooks before trying again.' };
      paymentIds.push(made.id);
      recorded = true;
      console.log(`🧾 [payment-receipt] payment ${made.id} of ${formatMoney(plan.balance)} recorded in QuickBooks on invoice ${job.invoice_no || job.qbo_invoice_id} by ${input.markedBy || 'staff'}`);
    }

    const ctx = await mailContext();
    const receipts: IssuedReceipt[] = [];
    for (const paymentId of paymentIds) {
      const payment = await qboReadPayment(undefined, paymentId);
      const line = paymentInvoiceLines(payment.raw).find((l) => l.invoiceId === job.qbo_invoice_id);
      if (!line) continue;
      receipts.push(await issueReceipt(job, line, {
        source: 'staff', markedBy: input.markedBy, recordedPayment: recorded && paymentId === paymentIds[paymentIds.length - 1],
      }, ctx));
    }
    if (!receipts.length) return { ok: false, error: 'QuickBooks shows no payment applied to this invoice.' };
    return { ok: true, recorded, receipts };
  });
  return result ?? { ok: false, error: 'This invoice is being marked paid already. Try again in a moment.' };
}

/** Staff's Resend on a receipt already issued. */
export async function resendReceipt(receiptId: string): Promise<IssuedReceipt | null> {
  await ensurePaymentReceiptTable();
  const r = (await pool.query(
    `SELECT invoice_job_id::text, qbo_payment_id, qbo_invoice_id, amount::text, payment_date::text, payment_ref, payment_method
       FROM payment_receipt WHERE id = $1::uuid AND voided_at IS NULL`, [receiptId])).rows[0];
  const job = r?.invoice_job_id ? await jobById(r.invoice_job_id) : null;
  if (!r || !job) return null;
  return issueReceipt(job, {
    paymentId: r.qbo_payment_id, invoiceId: r.qbo_invoice_id, amount: money(r.amount), date: r.payment_date, reference: r.payment_ref, method: r.payment_method,
  }, { source: 'staff', resend: true });
}

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────

export interface ReceiptRow {
  id: string; receipt_no: string; invoice_no: string | null; enrolment_id: string | null; course_title: string | null;
  course_code: string | null; course_run_id: string | null; amount: string | null; payment_date: string | null; created_at: string;
}

/** A learner's receipts for Billing History: by account, else by any of the account's emails. */
export async function receiptsForUser(userId: string): Promise<ReceiptRow[]> {
  await ensurePaymentReceiptTable();
  const { rows } = await pool.query(
    `SELECT r.id::text, r.qbo_payment_id, r.payment_ref, r.invoice_no, r.enrolment_id, r.course_title, r.course_code, r.course_run_id,
            r.amount::text, r.payment_date::text, r.created_at
       FROM payment_receipt r
      WHERE r.voided_at IS NULL AND r.pdf IS NOT NULL
        AND (r.user_id = $1::uuid
             OR LOWER(r.learner_email) IN (
               SELECT LOWER(TRIM(e)) FROM app_user u, unnest(ARRAY[u.email::text, u.secondary_email::text] || COALESCE(u.additional_emails, '{}'::text[])) AS e
                WHERE u.id = $1::uuid AND NULLIF(TRIM(e), '') IS NOT NULL))
      ORDER BY r.created_at DESC`, [userId]);
  return rows.map((r: any) => ({ ...r, receipt_no: receiptNumber({ reference: r.payment_ref, invoiceNo: r.invoice_no, paymentId: r.qbo_payment_id }) }));
}

export async function readReceiptPdf(id: string): Promise<{ pdf: Buffer; name: string } | null> {
  await ensurePaymentReceiptTable();
  const r = (await pool.query(`SELECT pdf, invoice_no, qbo_payment_id FROM payment_receipt WHERE id = $1::uuid AND voided_at IS NULL`, [id])).rows[0];
  return r?.pdf ? { pdf: r.pdf, name: receiptPdfName(r.invoice_no, r.qbo_payment_id) } : null;
}

export interface InvoiceReceiptLine {
  id: string; invoiceNo: string | null; enrolmentId: string | null; learnerName: string | null; learnerEmail: string | null;
  courseCode: string | null; invoicedAt: string;
  receipts: { id: string; receiptNo: string; amount: number; paymentDate: string | null; source: string; recordedPayment: boolean;
    markedBy: string | null; emailedAt: string | null; emailedTo: string | null; emailError: string | null; link: string | null }[];
}

/** Finance → Invoices → Receipt: the learners' invoices, newest first, each with its receipts. */
export async function listInvoicesWithReceipts(search?: string): Promise<InvoiceReceiptLine[]> {
  await ensurePaymentReceiptTable();
  const q = String(search || '').trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT j.id::text, COALESCE(NULLIF(TRIM(j.invoice_no), ''), NULLIF(TRIM(j.qbo_doc_number), '')) AS invoice_no, j.enrolment_id,
            NULLIF(TRIM(u.full_name), '') AS learner_name, j.learner_email, j.course_code, j.created_at,
            COALESCE((SELECT json_agg(json_build_object('id', r.id::text, 'payment', r.qbo_payment_id, 'ref', r.payment_ref, 'amount', r.amount,
                        'date', r.payment_date::text, 'source', r.source, 'recorded', r.recorded_payment, 'by', r.marked_by,
                        'emailed_at', r.emailed_at, 'emailed_to', r.emailed_to, 'error', r.email_error, 'has_pdf', r.pdf IS NOT NULL) ORDER BY r.created_at)
                        FROM payment_receipt r WHERE r.invoice_job_id = j.id AND r.voided_at IS NULL), '[]'::json) AS receipts
       FROM public.invoice_jobs j LEFT JOIN app_user u ON u.id = j.user_id
      WHERE j.status = 'done' AND NULLIF(TRIM(j.qbo_invoice_id), '') IS NOT NULL
        AND ($1 = '' OR LOWER(CONCAT_WS(' ', j.invoice_no, j.qbo_doc_number, j.enrolment_id, j.learner_email, u.full_name, j.course_code)) LIKE '%' || $1 || '%')
      ORDER BY j.created_at DESC LIMIT 200`, [q]);
  return rows.map((r: any) => ({
    id: r.id, invoiceNo: r.invoice_no, enrolmentId: r.enrolment_id, learnerName: r.learner_name, learnerEmail: r.learner_email,
    courseCode: r.course_code, invoicedAt: r.created_at,
    receipts: (r.receipts as any[]).map((x) => ({
      id: x.id, receiptNo: receiptNumber({ reference: x.ref, invoiceNo: r.invoice_no, paymentId: x.payment }), amount: money(x.amount),
      paymentDate: x.date, source: x.source, recordedPayment: x.recorded === true, markedBy: x.by, emailedAt: x.emailed_at,
      emailedTo: x.emailed_to, emailError: x.error, link: x.has_pdf ? receiptLink(x.id) : null,
    })),
  }));
}
