import pool from '../db';
import { createTtlCache } from '../cache/ttlCache';
import { readRunGuests } from '../calendar/runAttendees';
import { DA_PAYMENT_LABEL, daPaymentState } from '../directApplicationPayment';
import {
  distinctInvoices, googleAnswer, grantTick, invoiceTicks, money,
  type FoundClaim, type FoundGrant, type FoundInvoice, type GoogleAnswer, type InvoiceFacts, type InvoiceKind, type InvoiceSource, type LiveGuests, type Tick,
} from './enrolmentTicksRule';
import type { NetFeeSource } from './netFeePaymentRule';

/**
 * The records behind the ticks of Upcoming and New Enrolment (rule: enrolmentTicksRule.ts). Reads only.
 *
 * An invoice is looked up everywhere a flow saves one. `enrollment.personal_invoice_number`, the only
 * place the page read before, is filled by no flow: on 2026-12-25 it showed 0 of 174 upcoming learners
 * as invoiced although all 174 had their QuickBooks invoice.
 */
export interface EnrolmentRecords {
  invoices: FoundInvoice[];
  grants: FoundGrant[];
  billedBy: InvoiceFacts['billedBy'];
  usesSfc: boolean;
  claim: FoundClaim;
  netFee: string | null;
  subsidy: string | null;
  /** TPGateway's payment status of a Direct Application. */
  reported: string | null;
  problem: string | null;
}

const text = (v: unknown): string => String(v ?? '').trim();
const refOf = (v: unknown): string => text(v).toUpperCase();

/** A table or column a tenant has not created yet holds no record: not an error. */
async function rowsOrNone(sql: string, params: unknown[]): Promise<any[]> {
  try {
    return (await pool.query(sql, params)).rows;
  } catch (e: any) {
    if (['42P01', '42703'].includes(e?.code)) return [];
    throw e;
  }
}

/** Everything on record for these TPGateway enrolment IDs, by enrolment ID in capitals. */
export async function loadEnrolmentRecords(enrolmentIds: Array<string | null | undefined>): Promise<Map<string, EnrolmentRecords>> {
  const refs = Array.from(new Set(enrolmentIds.map(refOf).filter((r) => /^ENR-/.test(r))));
  const out = new Map<string, EnrolmentRecords>(
    refs.map((r) => [r, { invoices: [], grants: [], billedBy: null, usesSfc: false, claim: { id: null, amount: null, status: null, paid: false, paidOn: null }, netFee: null, subsidy: null, reported: null, problem: null }]));
  if (!refs.length) return out;
  const add = (ref: string, source: InvoiceSource, kind: InvoiceKind, id: unknown, docNumber: unknown) =>
    out.get(ref)?.invoices.push({ kind, id: text(id) || null, docNumber: text(docNumber) || null, source });

  const credit = (rec: EnrolmentRecords, claimId: unknown, amount: unknown, status?: unknown) => {
    rec.claim.id = text(claimId) || rec.claim.id;
    rec.claim.amount = Number(amount) > 0 ? text(amount) : rec.claim.amount;
    rec.claim.status = text(status) || rec.claim.status;
  };

  for (const j of await rowsOrNone(
    `SELECT UPPER(TRIM(enrolment_id::text)) AS ref, qbo_invoice_id, qbo_doc_number, grn_doc_number
       FROM invoice_jobs WHERE UPPER(TRIM(enrolment_id::text)) = ANY($1::text[]) AND status <> 'cancelled'
      ORDER BY updated_at DESC`, [refs])) {
    add(j.ref, 'billing', 'net', j.qbo_invoice_id, j.qbo_doc_number);
    add(j.ref, 'billing', 'grant', null, j.grn_doc_number);
  }

  // The numbers are read through to_jsonb: a tenant can lack a column that is added on first use.
  for (const { ref, r, before_switch } of await rowsOrNone(
    `SELECT UPPER(TRIM(r.enrolment_ref)) AS ref, to_jsonb(r) AS r,
            (o.id IS NOT NULL AND s.order_invoice_from IS NOT NULL
             AND (o.created_at AT TIME ZONE 'Asia/Singapore')::date < s.order_invoice_from) AS before_switch
       FROM enrolment_detail_request r
       LEFT JOIN order_intake o ON o.id = r.order_intake_id
       LEFT JOIN order_intake_setting s ON TRUE
      WHERE UPPER(TRIM(r.enrolment_ref)) = ANY($1::text[]) AND r.status <> 'dismissed'`, [refs])) {
    const rec = out.get(ref)!;
    add(ref, 'form', 'net', r.invoice_id, r.invoice_doc_number);
    add(ref, 'form', 'grant', r.grant_invoice_id, r.grant_invoice_doc_number);
    add(ref, 'form', 'sfc', r.sfc_invoice_id, r.sfc_invoice_doc_number);
    rec.billedBy = r.order_intake_id ? 'order' : 'form';
    rec.usesSfc = rec.usesSfc || r.uses_sfc === true || !!text(r.sfc_claim_id);
    credit(rec, r.sfc_claim_id, Number(r.invoice_sfc_amount) > 0 ? r.invoice_sfc_amount : r.uses_sfc === true ? r.sfc_amount : null, r.sfc_claim_status);
    rec.problem = text(r.invoice_error) || (before_switch
      ? 'The order was saved before automatic invoices for website orders were switched on: Finance makes it in All Course Runs.' : null);
  }

  for (const { ref, r } of await rowsOrNone(
    `SELECT UPPER(TRIM(enrolment_id)) AS ref, to_jsonb(c) - 'ca_cancellation_snapshot' AS r
       FROM company_application c WHERE UPPER(TRIM(enrolment_id)) = ANY($1::text[]) AND ca_cancelled_at IS NULL`, [refs])) {
    const rec = out.get(ref)!;
    add(ref, 'company', 'net', r.invoice_id, r.invoice_doc_number || (r.billed_manually ? r.billed_manually_invoice_ref : null));
    add(ref, 'company', 'grant', r.grant_invoice_id, r.grant_invoice_doc_number);
    rec.billedBy = 'company';
    rec.usesSfc = rec.usesSfc || !!text(r.skillsfuture_credit_claim_id);
    credit(rec, r.skillsfuture_credit_claim_id, r.skillsfuture_credit);
    const last = Array.isArray(r.pipeline_warnings) ? r.pipeline_warnings[r.pipeline_warnings.length - 1] : null;
    rec.problem = last?.error
      ? `The Company Application flow last stopped at ${text(last.step).replace(/_/g, ' ') || 'a step'}: ${text(last.error).slice(0, 160)}` : null;
  }

  for (const c of await rowsOrNone(
    `SELECT UPPER(TRIM(t.enrolment_id)) AS ref, c.sfec_invoice_id, c.sfec_invoice_doc_number, c.claim_id, t.claim_amount, c.claim_status
       FROM sfec_claim_trainee t JOIN sfec_claim c ON c.id = t.sfec_claim_id
      WHERE UPPER(TRIM(t.enrolment_id)) = ANY($1::text[]) AND c.claim_status <> 'Withdrawn'`, [refs])) {
    out.get(c.ref)!.usesSfc = true;
    credit(out.get(c.ref)!, c.claim_id, c.claim_amount, c.claim_status);
    add(c.ref, 'sfec', 'sfc', c.sfec_invoice_id, c.sfec_invoice_doc_number);
  }

  for (const { ref, r } of await rowsOrNone(
    `SELECT UPPER(TRIM(enrolment_id)) AS ref, to_jsonb(d) AS r FROM da_application d
      WHERE UPPER(TRIM(enrolment_id)) = ANY($1::text[])
        AND LOWER(COALESCE(application_status, '')) NOT IN ('cancelled', 'rejected', 'failed')`, [refs])) {
    const rec = out.get(ref)!;
    add(ref, 'direct', 'net', r.invoice_id, r.invoice_doc_number);
    add(ref, 'direct', 'grant', r.grant_invoice_id, r.grant_invoice_doc_number);
    add(ref, 'direct', 'sfc', r.sfc_invoice_id, r.sfc_invoice_doc_number);
    rec.billedBy = 'direct';
    rec.usesSfc = rec.usesSfc || Number(r.skillsfuture_credit) > 0 || !!text(r.skillsfuture_credit_claim_id);
    credit(rec, r.skillsfuture_credit_claim_id, r.skillsfuture_credit);
    rec.netFee = text(r.payable_fee) || null;
    const paid = daPaymentState(r.tpg_payment_status);
    rec.reported = paid === 'unknown' ? null : DA_PAYMENT_LABEL[paid];
    rec.subsidy = text(r.skillsfuture_subsidy) || null;
    rec.problem = null;
  }

  // SSG's own record of the claim (Finance's SFC import): its status, the amount and the payment.
  const claimIds = Array.from(out.values()).map((r) => r.claim.id).filter((id): id is string => !!id);
  for (const c of await rowsOrNone(
    `SELECT UPPER(TRIM(enrollment_id::text)) AS ref, claim_id::text AS id, claim_amount::text AS amount, claim_status::text AS status,
            UPPER(COALESCE(claim_payment_status::text, '')) = 'PAID' AS paid,
            TO_CHAR(payment_date AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS paid_on
       FROM ssg_claims WHERE UPPER(TRIM(enrollment_id::text)) = ANY($1::text[]) OR claim_id::text = ANY($2::text[])
      ORDER BY claim_id`, [refs, claimIds])) {
    for (const [ref, rec] of out) {
      // The claim named on the application or form is the learner's; another one only when none is named.
      if (rec.claim.id ? rec.claim.id !== c.id : ref !== c.ref) continue;
      rec.usesSfc = true;
      credit(rec, c.id, c.amount, c.status);
      rec.claim.paid = c.paid === true;
      rec.claim.paidOn = c.paid_on;
    }
  }

  for (const g of await rowsOrNone(
    `SELECT UPPER(TRIM(enrollment_id::text)) AS ref, grant_id::text AS id, status::text AS status,
            COALESCE(NULLIF(approved_grant_amount::text, '0.00'), estimated_grant_amount::text) AS amount, payment_received IS TRUE AS received
       FROM ssg_grants WHERE UPPER(TRIM(enrollment_id::text)) = ANY($1::text[]) AND NULLIF(TRIM(grant_id::text), '') IS NOT NULL
      ORDER BY (funding_scheme_code = 'Baseline') DESC NULLS LAST, grant_id`, [refs])) {
    out.get(g.ref)?.grants.push({ id: g.id, status: g.status, amount: g.amount, received: g.received });
  }
  return out;
}

export interface EnrolmentTicks { grant: Tick; inv1: Tick; inv2: Tick; inv3: Tick; net: NetFeeSource }

/** The Grant and INV ticks of one row. `own` is what the enrolment row itself holds, used when nothing better is on record. */
export function ticksOf(
  records: Map<string, EnrolmentRecords>, enrolmentId: string | null | undefined,
  own: { grantId?: string | null; grantAmount?: string | null; invoice?: string | null;
    /** From the learner's Direct Application for the class, for a row with no enrolment ID yet. */
    netFee?: string | null; subsidy?: string | null; credit?: string | null; claimId?: string | null; reported?: string | null } = {},
): EnrolmentTicks {
  const rec = records.get(refOf(enrolmentId));
  const enrolled = !!text(enrolmentId);
  const stored = text(own.invoice);
  const invoices: FoundInvoice[] = [...(rec?.invoices || []), { kind: 'net', id: null, docNumber: stored || null, source: 'billing' }];
  const ownAmount = text(own.grantAmount) || null;
  const grants: FoundGrant[] = rec?.grants.length
    ? rec.grants.map((g) => (!money(g.amount) && g.id === text(own.grantId) ? { ...g, amount: ownAmount } : g))
    : text(own.grantId) ? [{ id: text(own.grantId), status: null, amount: ownAmount }] : [];
  const subsidy = rec ? rec.subsidy : own.subsidy;
  const inv = invoiceTicks(invoices, {
    enrolled, billedBy: rec?.billedBy || null, usesSfc: rec ? rec.usesSfc : Number(own.credit) > 0 || !!text(own.claimId), problem: rec?.problem, markedByHand: /^manual$/i.test(stored),
    netFee: rec ? rec.netFee : own.netFee, grants, subsidy,
    claim: rec ? rec.claim : { id: text(own.claimId) || null, amount: text(own.credit) || null, status: null, paid: false, paidOn: null },
  });
  const net = distinctInvoices(invoices).filter((i) => i.kind === 'net');
  const paid = daPaymentState(own.reported);
  return {
    net: {
      invoiceId: net.find((i) => i.id)?.id || null, hasInvoice: net.length > 0, company: rec?.billedBy === 'company',
      reported: rec ? rec.reported : paid === 'unknown' ? null : DA_PAYMENT_LABEL[paid],
    },
    grant: grantTick(grants, enrolled, subsidy), inv1: inv.net, inv2: inv.grant, inv3: inv.sfc,
  };
}

export interface GuestQuestion { key: string; run: string; email: string }

// One class is read once for everybody who opens the page within a minute. Google limits how fast it is read.
const guestCache = createTtlCache<LiveGuests | null>({ ttlMs: 60_000, maxEntries: 300 });

/** GC: is each learner a guest of their class's Google event now? Google is only read, never written. */
export async function googleGuestAnswers(rows: GuestQuestion[], fresh = false): Promise<Record<string, GoogleAnswer>> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
  const emails = Array.from(new Set(rows.map((r) => text(r.email).toLowerCase()).filter(Boolean)));
  // A learner can be invited under any email of their account.
  const accounts = (await pool.query<{ all_emails: string[] }>(
    `SELECT ARRAY(SELECT DISTINCT LOWER(TRIM(x)) FROM unnest(ARRAY[u.email, u.secondary_email] || COALESCE(u.additional_emails, '{}')) x
                   WHERE NULLIF(TRIM(x), '') IS NOT NULL) AS all_emails
       FROM app_user u
      WHERE LOWER(TRIM(u.email)) = ANY($1::text[]) OR LOWER(TRIM(u.secondary_email)) = ANY($1::text[])
         OR EXISTS (SELECT 1 FROM unnest(COALESCE(u.additional_emails, '{}')) a WHERE LOWER(TRIM(a)) = ANY($1::text[]))`, [emails])).rows;
  const emailsOf = (email: string): string[] =>
    [email, ...accounts.filter((a) => a.all_emails.includes(email)).flatMap((a) => a.all_emails)];

  const byRun = new Map<string, GuestQuestion[]>();
  for (const r of rows) byRun.set(r.run, [...(byRun.get(r.run) || []), r]);
  const out: Record<string, GoogleAnswer> = {};
  const queue = Array.from(byRun.entries());
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [run, learners] = next;
      let live: LiveGuests | null = null;
      try {
        live = (await guestCache.get(run, () => readRunGuests(run), { fresh })).value;
      } catch (error) {
        console.warn('[enrolment-ticks] Google Calendar not read for class', run, error instanceof Error ? error.message : error);
      }
      for (const l of learners) out[l.key] = googleAnswer(live, emailsOf(text(l.email).toLowerCase()), today);
    }
  };
  // The database pool holds five connections: three classes at a time leaves room for everyone else.
  await Promise.all([worker(), worker(), worker()]);
  return out;
}
