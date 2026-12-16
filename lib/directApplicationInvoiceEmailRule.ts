/**
 * Direct Application invoice emails (user rule, 2026-12-16).
 *
 * Once the enrolment ID, the grant ID and the SkillsFuture Credit claim are checked, the TMS emails:
 *   1. the learner their QuickBooks invoice (PDF attached), with the enrolment ID, grant ID, SkillsFuture
 *      Credit claim ID and the net fee, Cc the Finance team (Company Setting → Teams) and the template's Cc;
 *   2. the Finance team ONE email with the SWDA grant invoice and the SkillsFuture Credit invoice attached.
 *
 * Three invoices are made as before (learner, grant, SkillsFuture Credit), in their current format and
 * numbering; this rule only decides when they are emailed and to whom.
 *
 * "Checked" means:
 *   - enrolment: SSG gave an enrolment ID (ENR-…);
 *   - grant: the learner invoice exists (the pipeline only makes it once the grant is settled);
 *   - SkillsFuture Credit: an application that uses no SkillsFuture Credit is not held for a claim ID
 *     (the learner may have used theirs up); one that does waits until TPGateway gives the claim ID, so
 *     the learner gets one complete invoice. A claim ID still missing after DA_CLAIM_WAIT_DAYS is
 *     escalated to the admin (escalation point `claim_id_waiting`).
 *
 * Each email goes once per invoice (da_invoice_email_log). Only applications saved on or after the day
 * the switch was first turned on are emailed (`daInvoiceEmailFrom`), so past invoices are never sent.
 *
 * Pure: no database, no QuickBooks, no Gmail. The service is ./directApplicationInvoiceEmail.ts.
 */
import { escapeHtml } from './orderIntake/orderIntakeRule';

/** Days an invoice waits for the SkillsFuture claim ID before the admin is told. */
export const DA_CLAIM_WAIT_DAYS = 3;
/** Applications older than this are never looked at, whatever the switch date says. */
export const DA_INVOICE_EMAIL_LOOKBACK_DAYS = 60;
export const DA_INVOICE_EMAIL_LIMIT = 40;

export type DaInvoiceEmailKind = 'learner' | 'finance';

export interface DaInvoiceEmailApplication {
  application_status?: string | null;
  enrolment_id?: string | null;
  trainee_email?: string | null;
  invoice_id?: string | null;
  grant_invoice_id?: string | null;
  sfc_invoice_id?: string | null;
  skillsfuture_credit?: unknown;
  skillsfuture_credit_claim_id?: string | null;
  /** Any grant the application holds (legacy column or the SSG grant rows). */
  grant_id?: string | null;
}

export const money = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
export const formatMoney = (v: unknown): string => `$${money(v).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const filled = (v: unknown): string => {
  const s = String(v ?? '').trim();
  return /^(manual|n\/a|-|null|undefined)?$/i.test(s) ? '' : s;
};
/** A QuickBooks invoice id (numeric); placeholders such as MANUAL are not invoices. */
export const isQuickBooksInvoiceId = (v: unknown): boolean => /^[0-9]+$/.test(String(v ?? '').trim());

/** Does the application pay part of the fee with SkillsFuture Credit? */
export const usesSkillsFutureCredit = (app: DaInvoiceEmailApplication): boolean => money(app.skillsfuture_credit) > 0;

export type DaLearnerEmailState = 'ready' | 'cancelled' | 'not_enrolled' | 'no_invoice' | 'no_learner_email' | 'waiting_claim_id';
export type DaFinanceEmailState = 'ready' | 'cancelled' | 'not_enrolled' | 'no_invoice' | 'waiting_claim_id' | 'waiting_grant_invoice' | 'waiting_sfc_invoice' | 'nothing_to_send';

const blocked = (app: DaInvoiceEmailApplication): 'cancelled' | 'not_enrolled' | 'no_invoice' | 'waiting_claim_id' | null => {
  const status = String(app.application_status || '').toLowerCase();
  if (status.includes('cancel') || status.includes('withdraw')) return 'cancelled';
  if (!/^ENR-/i.test(String(app.enrolment_id || '').trim())) return 'not_enrolled';
  if (!isQuickBooksInvoiceId(app.invoice_id)) return 'no_invoice';
  // No SkillsFuture Credit on the application: nothing to wait for.
  if (usesSkillsFutureCredit(app) && !filled(app.skillsfuture_credit_claim_id)) return 'waiting_claim_id';
  return null;
};

/** May the learner be emailed their invoice now? */
export function daLearnerEmailState(app: DaInvoiceEmailApplication): DaLearnerEmailState {
  const stop = blocked(app);
  if (stop) return stop;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(app.trainee_email || '').trim())) return 'no_learner_email';
  return 'ready';
}

/** May Finance be emailed the grant and SkillsFuture Credit invoices now? One email, so it waits for both. */
export function daFinanceEmailState(app: DaInvoiceEmailApplication): DaFinanceEmailState {
  const stop = blocked(app);
  if (stop) return stop;
  const hasGrantInvoice = isQuickBooksInvoiceId(app.grant_invoice_id);
  const hasSfcInvoice = isQuickBooksInvoiceId(app.sfc_invoice_id);
  if (filled(app.grant_id) && !hasGrantInvoice) return 'waiting_grant_invoice';
  if (usesSkillsFutureCredit(app) && !hasSfcInvoice) return 'waiting_sfc_invoice';
  return hasGrantInvoice || hasSfcInvoice ? 'ready' : 'nothing_to_send';
}

export const DA_INVOICE_EMAIL_STATE_TEXT: Record<DaLearnerEmailState | DaFinanceEmailState, string> = {
  ready: 'ready to send',
  cancelled: 'application cancelled or withdrawn',
  not_enrolled: 'no SSG enrolment ID yet',
  no_invoice: 'no QuickBooks invoice yet',
  no_learner_email: 'the application has no learner email',
  waiting_claim_id: 'waiting for the SkillsFuture Credit claim ID from TPGateway',
  waiting_grant_invoice: 'waiting for the grant invoice',
  waiting_sfc_invoice: 'waiting for the SkillsFuture Credit invoice',
  nothing_to_send: 'no grant or SkillsFuture Credit invoice (self-paid in full)',
};

export interface DaInvoiceFacts {
  invoiceNumber: string;
  enrolmentId: string;
  /** Every grant ID of the enrolment, baseline first. */
  grantIds: string[];
  claimId: string;
  courseFee: number;
  gst: number;
  grantAmount: number;
  skillsFutureCredit: number;
  /** What the learner pays: the QuickBooks invoice total when known. */
  netFee: number;
}

/** course fee + GST, less SSG funding, less SkillsFuture Credit; never below zero. */
export function netFeeOf(f: Pick<DaInvoiceFacts, 'courseFee' | 'gst' | 'grantAmount' | 'skillsFutureCredit'>): number {
  return Math.max(0, Math.round((f.courseFee + f.gst - f.grantAmount - f.skillsFutureCredit) * 100) / 100);
}

const CELL = 'padding:6px 10px;border:1px solid #e5e7eb;vertical-align:top;';
const row = (label: string, value: string, strong = false) =>
  `<tr><td style="${CELL}background:#f9fafb;">${escapeHtml(label)}</td><td style="${CELL}${strong ? 'font-weight:bold;' : ''}">${value}</td></tr>`;

/** The {INVOICE_DETAILS} table of the learner email. A row with nothing to show is left out. */
export function daInvoiceDetailsHtml(f: DaInvoiceFacts): string {
  const rows = [
    row('Invoice number', escapeHtml(f.invoiceNumber || '(see the attached invoice)')),
    row('SSG enrolment ID', escapeHtml(f.enrolmentId)),
    f.grantIds.length ? row(f.grantIds.length > 1 ? 'SSG grant IDs' : 'SSG grant ID', f.grantIds.map(escapeHtml).join('<br>')) : '',
    f.claimId ? row('SkillsFuture Credit claim ID', escapeHtml(f.claimId)) : '',
    row('Course fee', formatMoney(f.courseFee)),
    f.gst > 0 ? row('GST', formatMoney(f.gst)) : '',
    f.grantAmount > 0 ? row('Less SSG funding', `- ${formatMoney(f.grantAmount)}`) : '',
    f.skillsFutureCredit > 0 ? row('Less SkillsFuture Credit', `- ${formatMoney(f.skillsFutureCredit)}`) : '',
    row('Net fee payable', formatMoney(f.netFee), true),
  ].filter(Boolean).join('');
  return `<table style="border-collapse:collapse;font-size:13px;">${rows}</table>`;
}

export interface DaFinanceInvoice { label: string; id: string; docNumber: string | null; reference: string | null; amount: number | null }

/** The {ITEMS} table of the Finance email: the invoices attached, and the learner invoice they belong to. */
export function daFinanceInvoicesHtml(items: DaFinanceInvoice[]): string {
  const head = ['Invoice', 'Invoice number', 'SSG reference', 'Amount', 'QuickBooks ID']
    .map((h) => `<th style="${CELL}background:#f3f4f6;text-align:left;">${h}</th>`).join('');
  const body = items.map((i) => `<tr>
    <td style="${CELL}">${escapeHtml(i.label)}</td>
    <td style="${CELL}">${escapeHtml(i.docNumber || '(see the attached invoice)')}</td>
    <td style="${CELL}">${escapeHtml(i.reference || '')}</td>
    <td style="${CELL}">${i.amount === null ? '' : formatMoney(i.amount)}</td>
    <td style="${CELL}">${escapeHtml(i.id)}</td>
  </tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * What the learner is told about payment (user rule, 2026-12-16: an invoice whose net fee was paid on
 * TPGateway says so). `state` is TPGateway's payment status of the application (lib/directApplicationPayment.ts).
 */
export function daPaymentNote(state: 'paid' | 'pending' | 'unknown', netFee: number): string {
  if (netFee <= 0) return 'No payment is due: the course fee is fully covered.';
  if (state === 'paid') return `Net fee of ${formatMoney(netFee)} paid on TPGateway. No further payment is needed.`;
  if (state === 'pending') return `Net fee payable: ${formatMoney(netFee)}. TPGateway shows this payment as pending.`;
  return `Net fee payable: ${formatMoney(netFee)}.`;
}

export const DA_PAID_ON_TPG_MEMO = 'paid on TPGateway';
/**
 * The invoice's message (QuickBooks CustomerMemo, printed on the PDF) with the TPGateway payment added;
 * null when the invoice says it already or the net fee was not paid on TPGateway. Words only: no
 * amount changes and no payment is recorded in QuickBooks (Finance reconciles the receipt).
 */
export function memoWithTpgPayment(memo: unknown, state: 'paid' | 'pending' | 'unknown', netFee: number): string | null {
  if (state !== 'paid' || netFee <= 0) return null;
  const text = String(memo ?? '').trim();
  if (text.toLowerCase().includes(DA_PAID_ON_TPG_MEMO.toLowerCase())) return null;
  const line = `Net fee of ${formatMoney(netFee)} ${DA_PAID_ON_TPG_MEMO}.`;
  return text ? `${text}\n${line}` : line;
}

/** File name of an attached invoice PDF. */
export const daInvoicePdfName = (kind: 'Invoice' | 'Grant_Invoice' | 'SFC_Invoice', docNumber: string | null, id: string): string =>
  `${kind}_${String(docNumber || id).replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`;
