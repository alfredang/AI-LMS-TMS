/**
 * Website Course Registration: billing a self-sponsored order after enrolment (user request,
 * 2026-12-17: the order follows the Direct Application workflow after enrolment: "check for class,
 * add to TMS, create QB invoices, send to individual or companies").
 *
 * A company-sponsored order is billed by the Company Application pipeline (bulkProcessCompanyApplications
 * → generateInvoicesForApplications → sendCompanyApplicationInvoiceEmails); this rule is the
 * self-sponsored side. Once a learner of the SWDA Personal form is enrolled on TPGateway (ENR-…),
 * the same three QuickBooks invoices a Direct Application gets are made, by the Direct Application
 * invoice code itself (lib/quickbooks/createDirectApplication*Invoice.ts):
 *   1. the learner's tax invoice at the net fee (course fee − SSG grant − SkillsFuture Credit, + GST),
 *   2. the SWDA grant invoice,
 *   3. the SkillsFuture Credit invoice, once the claim ID is known (ssg_claims, by enrolment ID).
 * Then, like Direct Application point (13), the learner is emailed their invoice and the Finance
 * team the grant and SkillsFuture Credit invoices in ONE email; a learner who uses SkillsFuture
 * Credit waits for the claim ID first (lib/directApplicationInvoiceEmailRule.ts).
 *
 * Switch: order_intake_setting.order_invoice_enabled (off by default); only orders saved on or after
 * the day it was first turned on (order_invoice_from) are billed. Off: nothing billed, nothing emailed.
 * A failure stops the order at Needs attention with a reason that starts with ORDER_INVOICE_REASON_PREFIX.
 *
 * Pure: no database, no QuickBooks, no Gmail. The service is ./orderInvoice.ts.
 */
import type { DaApplicationForInvoice } from '../quickbooks/createDirectApplicationInvoice';
import { DA_CLAIM_WAIT_DAYS, money, usesSkillsFutureCredit } from '../directApplicationInvoiceEmailRule';

/** Every Needs-attention reason of this step starts with this (the escalation checkpoint matches on it). */
export const ORDER_INVOICE_REASON_PREFIX = 'QuickBooks invoice';
/** Days after enrolment an order waits for the SSG grant or the SkillsFuture Credit claim ID before staff are told. */
export const ORDER_INVOICE_WAIT_DAYS = DA_CLAIM_WAIT_DAYS;
/** invoice_jobs.batch_id of an invoice this step made, so Consolidated Finance never invoices the enrolment again. */
export const ORDER_INVOICE_BATCH_ID = 'storefront_order';
/** Singapore GST when the course has no tax_percent of its own. */
export const DEFAULT_GST_RATE = 0.09;

// ── Which orders and learners are billed ────────────────────────────────────────────────

export type OrderBillingGate = 'bill' | 'switch_off' | 'no_switch_date' | 'before_switch' | 'company_order' | 'cancelled';

/**
 * Is this order billed by this step? Only a self-sponsored (SWDA Personal form) order, saved on or
 * after the day the switch was first turned on, while the switch is on.
 */
export function orderBillingGate(input: {
  enabled: boolean; from: string | null; orderSavedOn: string | null; formKind: string | null; cancelled: boolean;
}): OrderBillingGate {
  if (!input.enabled) return 'switch_off';
  if (input.cancelled) return 'cancelled';
  if (input.formKind === 'company') return 'company_order';
  if (!input.from) return 'no_switch_date';
  if (!input.orderSavedOn || input.orderSavedOn < input.from) return 'before_switch';
  return 'bill';
}

export const ORDER_BILLING_GATE_TEXT: Record<OrderBillingGate, string> = {
  bill: 'billed',
  switch_off: 'QuickBooks invoices for website orders are off (Order Enrolment Emails)',
  no_switch_date: 'the invoice switch has no start date yet',
  before_switch: 'the order was saved before QuickBooks invoices for website orders were switched on',
  company_order: 'a company-sponsored order is billed by the Company Application pipeline',
  cancelled: 'the order is cancelled',
};

export type RequestBillingGate = 'bill' | 'not_self_sponsored' | 'not_enrolled' | 'enrolment_cancelled' | 'direct_application';

/** Is this learner (one SWDA Personal form of the order) billed here? */
export function requestBillingGate(r: {
  sponsorship_type?: string | null; status?: string | null; enrolment_ref?: string | null; daApplicationExists?: boolean;
  /** The TMS enrolment that carries the enrolment ID is Cancelled, Withdrawn or Admin Removed. */
  enrolment_cancelled?: boolean | null;
}): RequestBillingGate {
  if (r.sponsorship_type !== 'Individual') return 'not_self_sponsored';
  if (r.status !== 'enrolled' || !/^ENR-/i.test(String(r.enrolment_ref || '').trim())) return 'not_enrolled';
  // Cancelled after the enrolment: nothing more is billed or waited for. Not final: a restored enrolment is billed again.
  if (r.enrolment_cancelled) return 'enrolment_cancelled';
  // A genuine MySkillsFuture Direct Application for the same learner and class is billed by the
  // Direct Application flow: billing it here too would invoice the learner twice.
  if (r.daApplicationExists) return 'direct_application';
  return 'bill';
}

export const REQUEST_BILLING_GATE_TEXT: Record<RequestBillingGate, string> = {
  bill: 'billed',
  not_self_sponsored: 'company sponsored on the form: billed by the Company Application pipeline',
  not_enrolled: 'not enrolled on TPGateway yet',
  enrolment_cancelled: 'the enrolment is cancelled or the learner was taken off the class',
  direct_application: 'a Direct Application covers this learner and class: the Direct Application flow bills it',
};

// ── Amounts and the adapter to the Direct Application invoice code ──────────────────────

/** `course_fees_exclude_gst` is text and may carry a $ or thousands separators. */
export const parseFee = (v: unknown): number => {
  const n = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** tax_percent is a fraction (0.09); a percentage (9) is read as 9 %. */
export function gstRateOf(taxPercent: unknown): number {
  const raw = Number(taxPercent);
  if (taxPercent === null || taxPercent === undefined || taxPercent === '' || !Number.isFinite(raw) || raw < 0) return DEFAULT_GST_RATE;
  return raw > 1 ? raw / 100 : raw;
}

export interface OrderInvoiceAmounts { fee: number; gst: number; skillsFutureCredit: number }

/**
 * The figures the learner invoice is built from. The fee is the course fee before GST (QuickBooks
 * adds the tax on the GST line); the grant is read from SSG by the invoice code itself. SkillsFuture
 * Credit: the claim's amount once SSG has it, else what the learner declared on the form.
 */
export function orderInvoiceAmounts(input: {
  courseFeeExGst: unknown; fallbackCourseFee?: unknown; taxPercent: unknown;
  usesSfc: boolean | null | undefined; declaredSfc: unknown; claimAmount?: unknown;
}): OrderInvoiceAmounts {
  const fee = parseFee(input.courseFeeExGst) || parseFee(input.fallbackCourseFee);
  const gst = Math.round(fee * gstRateOf(input.taxPercent) * 100) / 100;
  const claim = money(input.claimAmount);
  const skillsFutureCredit = claim > 0 ? claim : input.usesSfc ? Math.max(0, money(input.declaredSfc)) : 0;
  return { fee, gst, skillsFutureCredit };
}

export interface OrderInvoiceRequestFacts {
  id: string;
  trainee_name: string | null;
  email: string | null;
  nric: string | null;
  enrolment_ref: string;
  course_title: string | null;
  course_reference: string | null;
  course_run_id: string | null;
  start_date: string | null;
  end_date: string | null;
  sfc_claim_id: string | null;
}

/**
 * One learner of a website order in the shape the Direct Application invoice code takes. There is
 * no MySkillsFuture application: `application_id` stays null, so the SkillsFuture line cites the
 * enrolment ID (never an internal placeholder) and the SFC invoice is numbered by the claim ID.
 */
export function orderRequestForInvoice(r: OrderInvoiceRequestFacts, amounts: OrderInvoiceAmounts):
  DaApplicationForInvoice & { enrolment_id: string } {
  const claim = String(r.sfc_claim_id || '').trim();
  return {
    id: r.id,
    trainee_name: r.trainee_name,
    trainee_email: r.email ? r.email.trim().toLowerCase() : null,
    trainee_id: r.nric ? r.nric.trim().toUpperCase() : null,
    // Residency is read from the NRIC / FIN itself (lib/grantEligibility.ts).
    trainee_id_type: null,
    course_title: r.course_title,
    course_reference_number: r.course_reference,
    course_start_date: r.start_date,
    course_end_date: r.end_date,
    course_run_id: r.course_run_id,
    full_course_fee: amounts.fee,
    gst: amounts.gst,
    // Read from SSG's grant records by the invoice code (resolveGrantDeductionLinesForInvoice).
    skillsfuture_subsidy: null,
    skillsfuture_credit: amounts.skillsFutureCredit,
    skillsfuture_credit_claim_id: claim || null,
    grant_id: null,
    application_id: null,
    qb_customer_ref: null,
    // A website order is not a Direct Application: non-DA due dates and the "To Less" SFC wording (user rule, 2026-12-24).
    invoice_style: 'non-da',
    bl_grant_id: null, bl_amount: null, other_grant_id: null, other_scheme_code: null, other_amount: null,
    enrolment_id: r.enrolment_ref.trim().toUpperCase(),
  };
}

// ── The steps ──────────────────────────────────────────────────────────────────────────

export interface OrderInvoiceState {
  invoice_id?: string | null;
  grant_invoice_id?: string | null;
  sfc_invoice_id?: string | null;
  /** SSG has a grant for the enrolment (ssg_grants). */
  hasGrant: boolean;
  skillsfuture_credit?: unknown;
  sfc_claim_id?: string | null;
}

export type OrderInvoiceNext = 'main' | 'grant' | 'sfc' | 'wait_claim' | 'invoiced';

/** The next invoice to make for one learner, in the Direct Application order: learner, grant, SkillsFuture Credit. */
export function orderInvoiceNext(s: OrderInvoiceState): OrderInvoiceNext {
  if (!isInvoiceId(s.invoice_id)) return 'main';
  if (s.hasGrant && !isInvoiceId(s.grant_invoice_id)) return 'grant';
  if (usesSkillsFutureCredit({ skillsfuture_credit: s.skillsfuture_credit }) && !isInvoiceId(s.sfc_invoice_id)) {
    return String(s.sfc_claim_id || '').trim() ? 'sfc' : 'wait_claim';
  }
  return 'invoiced';
}

export const isInvoiceId = (v: unknown): boolean => /^[0-9]+$/.test(String(v ?? '').trim());

export type InvoiceErrorKind = 'waiting_grant' | 'busy' | 'failed';

/** What a thrown invoice error means: SSG has not issued the grant yet, another run holds the lock, or a real failure. */
export function invoiceErrorKind(message: string): InvoiceErrorKind {
  if (/No SSG grant found|Grant invoice not ready yet/i.test(message)) return 'waiting_grant';
  if (/already being generated by another process/i.test(message)) return 'busy';
  return 'failed';
}

/** Whole days since `since` (ISO) at `now`; 0 when unknown. */
export function daysSince(since: string | Date | null | undefined, now = new Date()): number {
  if (!since) return 0;
  const t = new Date(since).getTime();
  return Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / 86_400_000)) : 0;
}

/**
 * An invoice that waits (SSG has not issued the grant yet, Consolidated Finance holds the job) is tried
 * again by the TMS itself, so the learner gets the net-fee invoice without a second order or a staff
 * Retry (user rule, 2026-12-20): these minutes after the enrolment, in the app's own process, and
 * after that with every scheduled Direct Application run (9 AM, noon, 3 PM, 6 PM), which also covers a
 * restart in between. Billing only: the order flow itself is never scheduled.
 */
export const ORDER_INVOICE_FOLLOW_UP_MINUTES = [5, 15, 45] as const;

/** The delay before follow-up number `attempt` (0-based), or null when the in-process tries are used up. */
export const orderInvoiceFollowUpDelayMs = (attempt: number): number | null =>
  Number.isInteger(attempt) && attempt >= 0 && attempt < ORDER_INVOICE_FOLLOW_UP_MINUTES.length
    ? ORDER_INVOICE_FOLLOW_UP_MINUTES[attempt] * 60_000 : null;

/** True once a wait has gone on long enough to tell staff. */
export const waitedTooLong = (since: string | Date | null | undefined, now = new Date()): boolean =>
  daysSince(since, now) >= ORDER_INVOICE_WAIT_DAYS;

export type OrderInvoiceReviewKind = 'failed' | 'grant_wait' | 'claim_wait' | 'claim_mismatch' | 'email_failed' | 'no_fee' | 'no_email';

/** The Needs-attention reason of a billing stop. Always starts with ORDER_INVOICE_REASON_PREFIX. */
export function orderInvoiceReviewReason(kind: OrderInvoiceReviewKind, d: {
  learner?: string | null; enrolmentId?: string | null; error?: string | null; invoiceNumber?: string | null;
  claimId?: string | null; claimAmount?: number; invoiceSfc?: number; courseCode?: string | null;
}): string {
  const who = `${d.learner || 'the learner'}${d.enrolmentId ? `, ${d.enrolmentId}` : ''}`;
  const sgd = (n: number | undefined) => `S$${money(n).toFixed(2)}`;
  switch (kind) {
    case 'grant_wait':
      return `${ORDER_INVOICE_REASON_PREFIX} waiting: SSG has not issued the grant for ${who} ${ORDER_INVOICE_WAIT_DAYS} days after enrolment, so no invoice was made. Check the grant on TPGateway; once it is in, the TMS carries on by itself, or press Retry.`;
    case 'claim_wait':
      return `${ORDER_INVOICE_REASON_PREFIX} waiting: no SkillsFuture Credit claim ID for ${who} ${ORDER_INVOICE_WAIT_DAYS} days after enrolment, so the SkillsFuture Credit invoice and the invoice emails wait. Import the SFC claims (Finance); the TMS then carries on by itself, or press Retry.`;
    case 'claim_mismatch':
      return `${ORDER_INVOICE_REASON_PREFIX} ${d.invoiceNumber || ''} deducts ${sgd(d.invoiceSfc)} SkillsFuture Credit but claim ${d.claimId || ''} is ${sgd(d.claimAmount)} (${who}). Correct the invoice in QuickBooks, then press Retry; it is not emailed until they agree.`.replace(/\s+/g, ' ');
    case 'email_failed':
      return `${ORDER_INVOICE_REASON_PREFIX} email failed for ${who}: ${d.error || 'Gmail did not send it'}. Press Retry.`;
    case 'no_fee':
      return `${ORDER_INVOICE_REASON_PREFIX} failed for ${who}: the course ${d.courseCode || ''} has no course fee before GST. Set the fee on the course; the TMS then carries on by itself, or press Retry.`.replace(/\s+/g, ' ');
    case 'no_email':
      return `${ORDER_INVOICE_REASON_PREFIX} email failed for ${who}: the form has no valid email address. Correct it, then press Retry.`;
    default:
      return `${ORDER_INVOICE_REASON_PREFIX} failed for ${who}: ${d.error || 'QuickBooks did not make the invoice'}. Fix it, then press Retry.`;
  }
}

/**
 * A billing stop that ends when a missing fact arrives (SSG's grant, the claim ID from Finance's import, the
 * course fee). These orders are billed again with every scheduled billing run and leave Needs attention once
 * nothing is missing. A failure, a mismatch or an email that did not go still waits for staff and Retry.
 */
export const resumesByItself = (reason: string | null | undefined): boolean =>
  /^QuickBooks invoice (waiting: |failed for .* has no course fee before GST)/.test(String(reason ?? ''));

/** The same rule in SQL. Table alias `oi`. */
export const resumesByItselfSql = `(oi.state = 'review' AND (oi.last_error LIKE '${ORDER_INVOICE_REASON_PREFIX} waiting: %'
          OR oi.last_error LIKE '${ORDER_INVOICE_REASON_PREFIX} failed for % has no course fee before GST%'))`;

/**
 * The SkillsFuture Credit the learner invoice deducts (its SkillsFuture line, a negative amount)
 * against the claim SSG holds. They must agree before the invoice is emailed: a learner invoice that
 * deducts more or less than the claim bills the learner the wrong net fee.
 */
export function sfcDeductionMatchesClaim(invoiceSfcDeduction: number, claimAmount: number): boolean {
  if (!(claimAmount > 0)) return true;
  return Math.abs(Math.abs(invoiceSfcDeduction) - claimAmount) < 0.01;
}

/** The SkillsFuture deduction on a QuickBooks invoice's lines (positive number); 0 when it has none. */
export function sfcDeductionOnInvoice(rawLines: unknown): number {
  const lines = Array.isArray(rawLines) ? rawLines : [];
  // A deduction is a negative line; the course line is positive even when its title says SkillsFuture.
  // The SkillsFuture Credit line, not a grant line whose product wording may also say "SkillsFuture":
  // its product (QuickBooks item) or its wording names SkillsFuture Credit or the claim.
  return lines
    .filter((l) => isSkillsFutureCreditLine(l) && money((l as { Amount?: unknown }).Amount) < 0)
    .reduce((sum, l) => sum + Math.abs(money((l as { Amount?: unknown }).Amount)), 0);
}

const SFC_LINE = /skillsfuture\s*credit|skillsfuture\s*claim/i;
/** The learner invoice's SkillsFuture Credit line (by its QuickBooks item, else its wording). */
export function isSkillsFutureCreditLine(line: unknown): boolean {
  const l = line as { Description?: unknown; SalesItemLineDetail?: { ItemRef?: { name?: unknown } } } | null;
  return SFC_LINE.test(String(l?.SalesItemLineDetail?.ItemRef?.name ?? '')) || SFC_LINE.test(String(l?.Description ?? ''));
}
