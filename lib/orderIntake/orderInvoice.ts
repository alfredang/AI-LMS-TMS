/**
 * Website Course Registration → QuickBooks invoices for a self-sponsored order, after enrolment
 * (user request, 2026-12-17). Rule: ./orderInvoiceRule.ts.
 *
 * Each learner of the order (one SWDA Personal form, enrolment_detail_request) enrolled on TPGateway
 * gets the three invoices a Direct Application gets, made by the Direct Application invoice code
 * (same numbering, same per-enrolment lock, same "adopt, never duplicate" search), and the two emails
 * of Direct Application point (13), as Order Enrolment templates:
 *   order_invoice_learner  To the learner with their invoice PDF, Cc the template's Cc + the Finance team;
 *   order_invoice_finance  ONE email with the grant and SkillsFuture Credit invoices, To the template's
 *                          To list, else the Finance team (Company Setting → Teams).
 *
 * The invoice is recorded in invoice_jobs (batch storefront_order, done), so Consolidated Finance's
 * Generate Invoice never invoices the enrolment a second time; an invoice Consolidated Finance made
 * first is adopted instead of a new one.
 *
 * Called by the order flow (lib/orderIntake/orderIntake.ts) after a self-sponsored enrolment, and by
 * POST /api/external/order-invoices. A dry run reads the TMS only: no QuickBooks, no Gmail, no writes.
 */
import pool from '../db';
import { withDaLock } from '../daAutomationLock';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { loadOrderEmailTemplates, loadOrderIntakeSettings, type OrderIntakeSettings } from './orderIntakeSettings';
import { renderOrderEmail, splitAddresses } from './orderIntakeRule';
import { baseVars, siteUrl } from './orderIntakeEmail';
import { loadStaffTeams, type StaffTeams } from '../staffTeams/staffTeams';
import { EMAIL_TEAM_TO_FALLBACK, ccWithTeams } from '../staffTeams/staffTeamRule';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { isVoidedQboInvoice, qboFetchInvoicePdf, qboReadInvoice, qboSparseUpdateInvoice } from '../services/qboInvoiceService';
import { createDirectApplicationInvoice } from '../quickbooks/createDirectApplicationInvoice';
import { createDirectApplicationGrantInvoice } from '../quickbooks/createDirectApplicationGrantInvoice';
import { createDirectApplicationSfcInvoice } from '../quickbooks/createDirectApplicationSfcInvoice';
import { loadSplitGrantDeductionsFromDb } from '../services/daInvoiceGrantLines';
import { ensureInvoiceJobsTable } from '../services/invoiceJobs';
import { invoiceLinesWithClaimId } from '../directApplicationInvoiceIdsRule';
import {
  DA_INVOICE_EMAIL_STATE_TEXT, daFinanceEmailState, daFinanceInvoicesHtml, daInvoiceDetailsHtml, daInvoicePdfName,
  daLearnerEmailState, daPaymentNote, formatMoney, money, netFeeOf, type DaFinanceInvoice, type DaInvoiceEmailApplication,
  type DaInvoiceFacts,
} from '../directApplicationInvoiceEmailRule';
import {
  ORDER_BILLING_GATE_TEXT, ORDER_INVOICE_BATCH_ID, REQUEST_BILLING_GATE_TEXT, invoiceErrorKind, isInvoiceId,
  orderBillingGate, orderInvoiceAmounts, orderInvoiceFollowUpDelayMs, orderInvoiceNext, orderInvoiceReviewReason, orderRequestForInvoice,
  requestBillingGate, resumesByItselfSql, sfcDeductionMatchesClaim, sfcDeductionOnInvoice, waitedTooLong, type OrderBillingGate,
} from './orderInvoiceRule';
import { notStoppedSql } from '../sop/workflowStop';

export interface OrderForBilling {
  id: string;
  order_number: string | null;
  course_code: string;
  form_kind: string | null;
  cancelled_at: string | Date | null;
  created_at: string | Date;
}

export interface OrderBillingResult {
  gate: OrderBillingGate;
  /** One line per thing done, waiting or skipped, for the order's step report. */
  steps: string[];
  /** Set when the order must stop at Needs attention; starts with "QuickBooks invoice". */
  reviewReason: string | null;
  /** A learner's invoices or invoice emails are not finished and nothing stopped them: tried again later. */
  waiting?: boolean;
}

interface RequestRow {
  id: string; trainee_name: string | null; nric: string | null; email: string | null; status: string; sponsorship_type: string;
  enrolment_ref: string | null; uses_sfc: boolean | null; sfc_amount: string | null; processed_at: string | null; user_id: string | null;
  invoice_id: string | null; invoice_doc_number: string | null; grant_invoice_id: string | null; grant_invoice_doc_number: string | null;
  sfc_invoice_id: string | null; sfc_invoice_doc_number: string | null; sfc_claim_id: string | null; invoice_sfc_amount: string | null;
  invoiced_at: string | null;
  course_run_id: string | null; start_date: string | null; end_date: string | null; course_title: string | null;
  course_reference: string | null; course_fees_exclude_gst: string | null; course_fee: string | null; tax_percent: string | null;
  enrol_user_id: string | null; claim_id: string | null; claim_amount: string | null; da_exists: boolean; enrolment_cancelled: boolean;
  job_id: string | null; job_status: string | null; job_invoice_id: string | null; job_doc_number: string | null; job_batch: string | null;
  learner_logged: boolean; finance_logged: string[] | null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const sgtToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

async function loadRequests(orderId: string): Promise<RequestRow[]> {
  await ensureInvoiceJobsTable();
  return (await pool.query<RequestRow>(
    `SELECT r.id::text, r.trainee_name, r.nric, r.email, r.status, r.sponsorship_type, NULLIF(TRIM(r.enrolment_ref), '') AS enrolment_ref,
            r.uses_sfc, r.sfc_amount::text, r.processed_at::text, r.user_id::text,
            r.invoice_id, r.invoice_doc_number, r.grant_invoice_id, r.grant_invoice_doc_number, r.sfc_invoice_id, r.sfc_invoice_doc_number,
            r.sfc_claim_id, r.invoice_sfc_amount::text, r.invoiced_at::text,
            cr.course_run_id::text AS course_run_id, cr.start_date::text AS start_date, cr.end_date::text AS end_date, c.title AS course_title,
            -- The SKU QuickBooks bills under is the code SSG enrolled the learner on (a renewed course has a new one).
            COALESCE(NULLIF(TRIM(se.course_reference), ''), NULLIF(TRIM(e.course_reference), ''),
                     NULLIF(TRIM(c.new_course_code), ''), c.course_code) AS course_reference,
            c.course_fees_exclude_gst, c.course_fee::text, c.tax_percent::text,
            e.user_id::text AS enrol_user_id, COALESCE(e.inactive, FALSE) AS enrolment_cancelled, cl.claim_id, cl.claim_amount::text,
            EXISTS (
              SELECT 1 FROM da_application da
               WHERE COALESCE(da.application_id, '') NOT ILIKE 'MANUAL-%'
                 AND LOWER(COALESCE(da.application_status, '')) NOT SIMILAR TO '%(cancel|withdraw|reject|fail)%'
                 AND (UPPER(TRIM(COALESCE(da.enrolment_id, ''))) = UPPER(TRIM(COALESCE(r.enrolment_ref, '-')))
                      OR (UPPER(TRIM(COALESCE(da.trainee_id, ''))) = UPPER(TRIM(r.nric))
                          AND TRIM(COALESCE(da.course_run_id, '')) = cr.course_run_id::text))
            ) AS da_exists,
            ij.id::text AS job_id, ij.status AS job_status, NULLIF(TRIM(ij.qbo_invoice_id), '') AS job_invoice_id,
            ij.qbo_doc_number AS job_doc_number, ij.batch_id AS job_batch,
            EXISTS (SELECT 1 FROM order_invoice_email_log l WHERE l.request_id = r.id AND l.kind = 'learner' AND l.invoice_id = r.invoice_id) AS learner_logged,
            (SELECT array_agg(l.invoice_id) FROM order_invoice_email_log l WHERE l.request_id = r.id AND l.kind = 'finance') AS finance_logged
       FROM enrolment_detail_request r
       -- The TMS enrolment carrying the enrolment ID: an active one first, then the form's own.
       LEFT JOIN LATERAL (SELECT en.user_id, en.course_reference, en.course_run_id,
                                 LOWER(COALESCE(en.enrolment_status, '')) IN ('admin removed', 'withdrawn', 'cancelled') AS inactive
                            FROM enrollment en
                           WHERE UPPER(TRIM(COALESCE(en.enrolment_id, ''))) = UPPER(TRIM(r.enrolment_ref))
                           ORDER BY (LOWER(COALESCE(en.enrolment_status, '')) IN ('admin removed', 'withdrawn', 'cancelled')),
                                    (en.id = r.enrollment_uuid) DESC NULLS LAST LIMIT 1) e ON TRUE
       -- The class the learner is on now: a rescheduled learner is billed for the new class, not the one on the form.
       JOIN course_run cr ON cr.id = COALESCE(e.course_run_id, r.course_run_uuid)
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN LATERAL (SELECT course_reference FROM ssg_enrolments WHERE enrolment_id = UPPER(TRIM(r.enrolment_ref)) LIMIT 1) se ON TRUE
       -- The SkillsFuture Credit claim reaches the TMS through Finance's SFC claim import (ssg_claims), by enrolment ID.
       LEFT JOIN LATERAL (SELECT TRIM(claim_id) AS claim_id, claim_amount FROM ssg_claims
                           WHERE LOWER(TRIM(COALESCE(enrollment_id, ''))) = LOWER(TRIM(r.enrolment_ref))
                             AND NULLIF(TRIM(claim_id), '') IS NOT NULL
                           ORDER BY COALESCE(approval_date, submission_date, created_date) DESC NULLS LAST LIMIT 1) cl ON TRUE
       LEFT JOIN public.invoice_jobs ij ON UPPER(TRIM(ij.enrolment_id)) = UPPER(TRIM(r.enrolment_ref))
      WHERE r.order_intake_id = $1
      ORDER BY r.submitted_at`, [orderId])).rows;
}

const saveRequest = (id: string, fields: Record<string, unknown>) => {
  const keys = Object.keys(fields);
  return pool.query(`UPDATE enrolment_detail_request SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
    [id, ...keys.map((k) => fields[k])]);
};

/**
 * The invoice in the learner's billing history (invoice_jobs), as the Direct Application flow records
 * its own: done, so Consolidated Finance never makes a second invoice for the enrolment.
 */
async function recordInBillingHistory(r: RequestRow, invoiceId: string, docNumber: string | null): Promise<void> {
  const userId = r.enrol_user_id || r.user_id;
  if (!userId || !r.email) throw new Error('could not record the invoice in the billing history: the enrolment has no TMS account or email');
  await pool.query(
    `INSERT INTO public.invoice_jobs (batch_id, status, enrolment_id, user_id, learner_email, course_code, attempts,
        qbo_invoice_id, qbo_doc_number, invoice_no, last_attempt_at, updated_at)
     VALUES ($1, 'done', $2, $3, $4, $5, 1, $6, $7, $7, now(), now())
     ON CONFLICT (enrolment_id) DO UPDATE SET
       batch_id = COALESCE(public.invoice_jobs.batch_id, EXCLUDED.batch_id), status = 'done', user_id = EXCLUDED.user_id,
       learner_email = EXCLUDED.learner_email, course_code = EXCLUDED.course_code, attempts = GREATEST(public.invoice_jobs.attempts, 1),
       last_error = NULL, qbo_invoice_id = EXCLUDED.qbo_invoice_id, qbo_doc_number = EXCLUDED.qbo_doc_number,
       invoice_no = COALESCE(public.invoice_jobs.invoice_no, EXCLUDED.invoice_no), last_attempt_at = now(), updated_at = now()`,
    [ORDER_INVOICE_BATCH_ID, String(r.enrolment_ref).trim().toUpperCase(), userId, r.email.trim().toLowerCase(),
      String(r.course_reference || '').trim(), invoiceId, docNumber],
  );
}

/**
 * The grant invoice number on the learner's billing history row, which Finance's All Course Runs reads
 * for its Grant Invoice column (invoice_jobs.grn_doc_number). Never throws.
 */
async function recordGrantInvoiceInBillingHistory(enrolmentId: string, grantDocNumber: string | null, steps: string[], who: string): Promise<void> {
  const doc = String(grantDocNumber || '').trim();
  if (!doc) return;
  await pool.query(
    `UPDATE public.invoice_jobs SET grn_doc_number = $2, updated_at = now()
      WHERE UPPER(TRIM(enrolment_id)) = $1 AND COALESCE(TRIM(grn_doc_number), '') <> $2`, [enrolmentId, doc])
    .catch((e) => steps.push(`${who}: grant invoice ${doc} not recorded in the billing history yet (${errorText(e)})`));
}

/** Make, adopt or wait for one learner's invoices, then email them. Returns the Needs-attention reason, if any. */
async function billLearner(
  order: OrderForBilling, r: RequestRow, dryRun: boolean, steps: string[],
  emailCtx: { templates: Awaited<ReturnType<typeof loadOrderEmailTemplates>>; teams: Partial<StaffTeams> } | null,
): Promise<string | null> {
  const who = r.trainee_name || r.email || 'learner';
  const enrolmentId = String(r.enrolment_ref || '').trim().toUpperCase();
  const gate = requestBillingGate({ ...r, daApplicationExists: r.da_exists });
  if (gate === 'not_self_sponsored' || gate === 'not_enrolled') return null;
  // Not marked finished: an enrolment put back is billed again.
  if (gate === 'enrolment_cancelled') {
    if (!r.invoiced_at) steps.push(`${who}: not billed, ${REQUEST_BILLING_GATE_TEXT[gate]}`);
    return null;
  }
  if (gate !== 'bill') {
    steps.push(`${who}: no invoice here, ${REQUEST_BILLING_GATE_TEXT[gate]}`);
    if (!dryRun && !r.invoiced_at) await saveRequest(r.id, { invoice_error: `skipped: ${REQUEST_BILLING_GATE_TEXT[gate]}`, invoiced_at: new Date() });
    return null;
  }
  if (r.invoiced_at) return null;

  const claimId = String(r.sfc_claim_id || r.claim_id || '').trim();
  const amounts = orderInvoiceAmounts({
    courseFeeExGst: r.course_fees_exclude_gst, fallbackCourseFee: r.course_fee, taxPercent: r.tax_percent,
    usesSfc: r.uses_sfc, declaredSfc: r.sfc_amount, claimAmount: r.claim_amount,
  });
  // Once the learner invoice exists, its SkillsFuture deduction is what it is: later steps read that figure.
  const sfcOnInvoice = r.invoice_id && r.invoice_sfc_amount !== null ? money(r.invoice_sfc_amount) : amounts.skillsFutureCredit;
  const reason = (kind: Parameters<typeof orderInvoiceReviewReason>[0], extra: Parameters<typeof orderInvoiceReviewReason>[1] = {}) =>
    orderInvoiceReviewReason(kind, { learner: who, enrolmentId, courseCode: r.course_reference, ...extra });
  const fail = async (text: string) => {
    if (!dryRun) await saveRequest(r.id, { invoice_error: text });
    steps.push(`${who}: ${text}`);
    return text;
  };
  if (!(amounts.fee > 0)) return fail(reason('no_fee'));

  const facts = {
    id: r.id, trainee_name: r.trainee_name, email: r.email, nric: r.nric, enrolment_ref: enrolmentId, course_title: r.course_title,
    course_reference: r.course_reference, course_run_id: r.course_run_id, start_date: r.start_date, end_date: r.end_date,
    sfc_claim_id: claimId || null,
  };

  if (dryRun) {
    const next = orderInvoiceNext({ invoice_id: r.invoice_id || r.job_invoice_id, grant_invoice_id: r.grant_invoice_id, sfc_invoice_id: r.sfc_invoice_id,
      hasGrant: true, skillsfuture_credit: sfcOnInvoice, sfc_claim_id: claimId });
    steps.push(`${who}: would ${next === 'main'
      ? `make the learner invoice (course fee ${formatMoney(amounts.fee)} before GST ${formatMoney(amounts.gst)}, less the SSG grant${amounts.skillsFutureCredit > 0 ? ` and ${formatMoney(amounts.skillsFutureCredit)} SkillsFuture Credit` : ''}), then the grant invoice`
      : next === 'grant' ? 'make the grant invoice' : next === 'sfc' ? `make the SkillsFuture Credit invoice (claim ${claimId})`
        : next === 'wait_claim' ? 'wait for the SkillsFuture Credit claim ID' : 'email the invoices'}`);
    return null;
  }

  let invoiceId = isInvoiceId(r.invoice_id) ? String(r.invoice_id).trim() : null;
  let docNumber = r.invoice_doc_number || null;

  // 1. The learner's tax invoice. One made first by Consolidated Finance is adopted, never doubled.
  if (!invoiceId && r.job_status === 'done' && isInvoiceId(r.job_invoice_id)) {
    invoiceId = String(r.job_invoice_id).trim();
    docNumber = r.job_doc_number || null;
    await saveRequest(r.id, { invoice_id: invoiceId, invoice_doc_number: docNumber, invoice_sfc_amount: amounts.skillsFutureCredit, invoice_error: null });
    steps.push(`${who}: learner invoice ${docNumber || invoiceId} already made by Consolidated Finance, adopted`);
  }
  if (!invoiceId) {
    if (r.job_status === 'running') { steps.push(`${who}: Consolidated Finance is making this enrolment's invoice now; checked again on the next run`); return null; }
    const make = async () => {
      const created = await createDirectApplicationInvoice(orderRequestForInvoice(facts, amounts));
      await saveRequest(r.id, {
        invoice_id: created.invoiceId, invoice_doc_number: created.docNumber, invoice_sfc_amount: amounts.skillsFutureCredit, invoice_error: null,
      });
      return created;
    };
    try {
      // A queued Consolidated Finance job for the same enrolment is held while this invoice is made.
      const created = r.job_id ? await withDaLock(pool, `invoice-job:${r.job_id}`, make) : await make();
      if (!created) { steps.push(`${who}: Consolidated Finance holds this enrolment's invoice job; checked again on the next run`); return null; }
      invoiceId = created.invoiceId;
      docNumber = created.docNumber;
      steps.push(`${who}: learner invoice ${docNumber} made in QuickBooks (net ${formatMoney(created.netAmount)})`);
    } catch (e) {
      const message = errorText(e);
      const kind = invoiceErrorKind(message);
      if (kind === 'busy') { steps.push(`${who}: another run is making this invoice; checked again on the next run`); return null; }
      if (kind === 'waiting_grant') {
        if (waitedTooLong(r.processed_at)) return fail(reason('grant_wait'));
        steps.push(`${who}: waiting for SSG to issue the grant before the invoice is made`);
        return null;
      }
      return fail(reason('failed', { error: message }));
    }
  }

  // The learner invoice in the billing history (every run until it is there), so Consolidated
  // Finance never invoices the enrolment again.
  if (r.job_invoice_id !== invoiceId || r.job_status !== 'done') {
    await recordInBillingHistory(r, String(invoiceId), docNumber)
      .catch((e) => steps.push(`${who}: invoice ${docNumber || invoiceId} not recorded in the billing history yet (${errorText(e)})`));
  }

  // 2. The SWDA grant invoice, when SSG has a grant for the enrolment.
  const grants = (await loadSplitGrantDeductionsFromDb(enrolmentId).catch(() => ({ lines: [] as { grantId: string; amount: number }[] }))).lines
    .filter((l) => Number(l.amount) > 0);
  let grantInvoiceId = isInvoiceId(r.grant_invoice_id) ? String(r.grant_invoice_id).trim() : null;
  let grantDocNumber = grantInvoiceId ? r.grant_invoice_doc_number : null;
  let sfcInvoiceId = isInvoiceId(r.sfc_invoice_id) ? String(r.sfc_invoice_id).trim() : null;
  const state = () => orderInvoiceNext({ invoice_id: invoiceId, grant_invoice_id: grantInvoiceId, sfc_invoice_id: sfcInvoiceId,
    hasGrant: grants.length > 0, skillsfuture_credit: sfcOnInvoice, sfc_claim_id: claimId });
  if (state() === 'grant') {
    try {
      const grant = await createDirectApplicationGrantInvoice({ enrolmentId, mainInvoiceDocNumber: docNumber, courseReferenceNumber: r.course_reference, courseEndDate: r.end_date });
      if (grant) {
        grantInvoiceId = grant.invoiceId;
        grantDocNumber = grant.docNumber;
        await saveRequest(r.id, { grant_invoice_id: grant.invoiceId, grant_invoice_doc_number: grant.docNumber, invoice_error: null });
        steps.push(`${who}: grant invoice ${grant.docNumber} ${grant.reusedExisting ? 'found in' : 'made in'} QuickBooks`);
      }
    } catch (e) {
      const message = errorText(e);
      if (invoiceErrorKind(message) === 'waiting_grant' && !waitedTooLong(r.processed_at)) {
        steps.push(`${who}: waiting for SSG's grant before the grant invoice is made`);
        return null;
      }
      return fail(reason('failed', { error: message }));
    }
  }

  // The grant invoice number beside the learner's invoice in Finance's All Course Runs.
  await recordGrantInvoiceInBillingHistory(enrolmentId, grantDocNumber, steps, who);

  // 3. The SkillsFuture Credit invoice, once the claim ID is known.
  const next = state();
  if (next === 'wait_claim') {
    if (waitedTooLong(r.processed_at)) return fail(reason('claim_wait'));
    steps.push(`${who}: waiting for the SkillsFuture Credit claim ID; the SFC invoice and the emails follow it`);
    return null;
  }
  if (next === 'sfc') {
    try {
      const sfc = await createDirectApplicationSfcInvoice({
        enrolmentId, mainInvoiceDocNumber: docNumber, sfcClaimId: claimId, applicationId: null, fallbackAmount: sfcOnInvoice,
        courseEndDate: r.end_date,
      });
      if (sfc) {
        sfcInvoiceId = sfc.invoiceId;
        await saveRequest(r.id, { sfc_invoice_id: sfc.invoiceId, sfc_invoice_doc_number: sfc.docNumber, sfc_claim_id: claimId, invoice_error: null });
        steps.push(`${who}: SkillsFuture Credit invoice ${sfc.docNumber} ${sfc.reusedExisting ? 'found in' : 'made in'} QuickBooks`);
      }
    } catch (e) {
      return fail(reason('failed', { error: errorText(e) }));
    }
  } else if (claimId && !r.sfc_claim_id) {
    await saveRequest(r.id, { sfc_claim_id: claimId });
  }

  // 4. The emails (Direct Application point 13): the learner's invoice, and Finance's grant + SFC invoices.
  if (!emailCtx) return null;
  const app: DaInvoiceEmailApplication = {
    application_status: 'Confirmed', enrolment_id: enrolmentId, trainee_email: r.email, invoice_id: invoiceId,
    grant_invoice_id: grantInvoiceId, sfc_invoice_id: sfcInvoiceId, skillsfuture_credit: sfcOnInvoice,
    skillsfuture_credit_claim_id: claimId || null, grant_id: grants[0]?.grantId || null,
  };
  const learnerState = daLearnerEmailState(app);
  const financeState = daFinanceEmailState(app);
  const financeIds = [grantInvoiceId, sfcInvoiceId].filter((id): id is string => !!id && !(r.finance_logged || []).includes(id));
  const learnerDue = !r.learner_logged;
  if (learnerDue && learnerState === 'no_learner_email') return fail(reason('no_email'));
  if (learnerDue && learnerState !== 'ready') { steps.push(`${who}: learner invoice email waits: ${DA_INVOICE_EMAIL_STATE_TEXT[learnerState]}`); }
  if (financeIds.length && financeState !== 'ready') { steps.push(`${who}: Finance invoice email waits: ${DA_INVOICE_EMAIL_STATE_TEXT[financeState]}`); }
  const sendLearner = learnerDue && learnerState === 'ready';
  const sendFinance = financeIds.length > 0 && financeState === 'ready';

  try {
    const inv = await qboReadInvoice(undefined, String(invoiceId));
    if (isVoidedQboInvoice(inv.raw)) return fail(reason('failed', { error: `invoice ${inv.docNumber || invoiceId} is voided in QuickBooks` }));
    // The learner pays what the invoice says: its SkillsFuture deduction must match SSG's claim first.
    const claimAmount = money(r.claim_amount);
    const deducted = sfcDeductionOnInvoice(inv.raw?.Line);
    if (claimId && !sfcDeductionMatchesClaim(deducted, claimAmount)) {
      return fail(reason('claim_mismatch', { invoiceNumber: inv.docNumber || docNumber, claimId, claimAmount, invoiceSfc: deducted }));
    }
    if (sendLearner || sendFinance) {
      const grantIds = grants.map((g) => g.grantId).filter(Boolean);
      const grantAmount = grants.reduce((s, g) => s + Number(g.amount || 0), 0);
      const total = Number(inv.raw?.TotalAmt);
      const money4 = { courseFee: amounts.fee, gst: amounts.gst, grantAmount, skillsFutureCredit: sfcOnInvoice };
      const netFee = Number.isFinite(total) ? total : netFeeOf(money4);
      const invoiceFacts: DaInvoiceFacts = { invoiceNumber: inv.docNumber || docNumber || '', enrolmentId, grantIds, claimId, ...money4, netFee };
      const vars = {
        ...(await baseVars({ orderNumber: order.order_number || '', courseTitle: r.course_title || order.course_code, courseCode: r.course_reference || order.course_code,
          startDate: r.start_date, endDate: r.end_date, courseRunId: r.course_run_id || '' })),
        LEARNER_NAME: r.trainee_name || 'Learner', INVOICE_NUMBER: invoiceFacts.invoiceNumber, LEARNER_INVOICE_NUMBER: invoiceFacts.invoiceNumber,
        ENROLMENT_ID: enrolmentId, GRANT_ID: grantIds.join(', ') || '-', SFC_CLAIM_ID: claimId || '-', NET_FEE: formatMoney(netFee),
        PAYMENT_NOTE: daPaymentNote('unknown', netFee), SITE_LINK: siteUrl(),
      };
      const { templates, teams } = emailCtx;

      if (sendLearner) {
        // The claim ID on the SkillsFuture line before the PDF is made (words only, as for a Direct Application).
        if (claimId && sfcOnInvoice > 0 && inv.syncToken) {
          const plan = invoiceLinesWithClaimId(inv.raw?.Line, claimId);
          if (plan.result === 'updated') await qboSparseUpdateInvoice(undefined, String(invoiceId), inv.syncToken, { Line: plan.lines });
        }
        const to = String(r.email).trim().toLowerCase();
        const cc = ccWithTeams('order_invoice_learner', splitAddresses(templates.order_invoice_learner.cc).valid, teams, [to]);
        const mail = renderOrderEmail(templates.order_invoice_learner, { ...vars, INVOICE_DETAILS: daInvoiceDetailsHtml(invoiceFacts) });
        const pdf = await qboFetchInvoicePdf(undefined, String(invoiceId));
        const sent = await sendOnce(r.id, 'learner', [String(invoiceId)], to, cc, mail,
          [{ filename: daInvoicePdfName('Invoice', invoiceFacts.invoiceNumber || null, String(invoiceId)), content: pdf }]);
        if (sent === 'failed') return fail(reason('email_failed', { error: lastSendError }));
        steps.push(`${who}: invoice email ${sent} → ${to}${cc.length ? ` (cc ${cc.join(', ')})` : ''}`);
        if (sent === 'sent') {
          await pool.query(`UPDATE public.invoice_jobs SET invoice_sent_at = COALESCE(invoice_sent_at, now()),
                   invoice_sent_to = COALESCE(invoice_sent_to, $2), updated_at = now() WHERE qbo_invoice_id = $1`,
            [String(invoiceId), to]).catch(() => undefined);
        }
      }

      if (sendFinance) {
        const own = splitAddresses(templates.order_invoice_finance.to).valid;
        const team = (teams[EMAIL_TEAM_TO_FALLBACK.order_invoice_finance] || []).map((m) => m.email.trim().toLowerCase()).filter(Boolean);
        const all = own.length ? own : team;
        if (!all.length) {
          return fail(reason('email_failed', { error: 'no To address on the Grant and SFC Invoices to Finance (website order) template and no member in the Finance team (Company Setting → Teams)' }));
        }
        const to = all[0];
        const cc = [...all.slice(1), ...splitAddresses(templates.order_invoice_finance.cc).valid.filter((a) => !all.includes(a))];
        const invoices: DaFinanceInvoice[] = [];
        const attachments: { filename: string; content: Buffer }[] = [];
        for (const [id, label, file, reference] of [
          [grantInvoiceId, 'SWDA grant invoice', 'Grant_Invoice', grantIds.join(', ')],
          [sfcInvoiceId, 'SkillsFuture Credit invoice', 'SFC_Invoice', claimId ? `Claim ID ${claimId}` : ''],
        ] as const) {
          if (!id || !financeIds.includes(id)) continue;
          const read = await qboReadInvoice(undefined, id);
          if (isVoidedQboInvoice(read.raw)) continue;
          const amount = Number(read.raw?.TotalAmt);
          invoices.push({ label, id, docNumber: read.docNumber || null, reference: reference || null, amount: Number.isFinite(amount) ? amount : null });
          attachments.push({ filename: daInvoicePdfName(file, read.docNumber || null, id), content: await qboFetchInvoicePdf(undefined, id) });
        }
        if (invoices.length) {
          const mail = renderOrderEmail(templates.order_invoice_finance, { ...vars, ITEMS: daFinanceInvoicesHtml(invoices) });
          const sent = await sendOnce(r.id, 'finance', invoices.map((i) => i.id), to, cc, mail, attachments);
          if (sent === 'failed') return fail(reason('email_failed', { error: lastSendError }));
          steps.push(`${who}: grant and SFC invoices email ${sent} → ${to}${cc.length ? ` (cc ${cc.join(', ')})` : ''}`);
        }
      }
    }
  } catch (e) {
    return fail(reason('failed', { error: errorText(e) }));
  }

  // Done when every invoice the learner needs exists and both emails went (or had nothing to send).
  const after = await pool.query<{ learner: boolean; finance: string[] | null }>(
    `SELECT EXISTS (SELECT 1 FROM order_invoice_email_log WHERE request_id = $1 AND kind = 'learner' AND invoice_id = $2) AS learner,
            (SELECT array_agg(invoice_id) FROM order_invoice_email_log WHERE request_id = $1 AND kind = 'finance') AS finance`,
    [r.id, String(invoiceId)]);
  const financeDone = [grantInvoiceId, sfcInvoiceId].filter(Boolean).every((id) => (after.rows[0]?.finance || []).includes(String(id)));
  if (state() === 'invoiced' && after.rows[0]?.learner && financeDone) {
    await saveRequest(r.id, { invoiced_at: new Date(), invoice_error: null });
    steps.push(`${who}: invoices made and emailed`);
  }
  return null;
}

let lastSendError = '';

/** Claim the log rows before the email leaves, so two runs never both send (as the Direct Application invoice emails). */
async function sendOnce(
  requestId: string, kind: 'learner' | 'finance', invoiceIds: string[], to: string, cc: string[],
  mail: { subject: string; html: string }, attachments: { filename: string; content: Buffer }[],
): Promise<'sent' | 'already sent' | 'failed'> {
  const release = (ids: string[]) => pool.query(
    `DELETE FROM order_invoice_email_log WHERE request_id = $1 AND kind = $2 AND invoice_id = ANY($3::text[])`, [requestId, kind, ids]).catch(() => undefined);
  const got = await pool.query<{ invoice_id: string }>(
    `INSERT INTO order_invoice_email_log (request_id, kind, invoice_id, sent_to, cc)
     SELECT $1, $2, x, $4, $5 FROM unnest($3::text[]) AS x ON CONFLICT DO NOTHING RETURNING invoice_id`,
    [requestId, kind, invoiceIds, to, cc.join(', ')]);
  if (got.rows.length !== invoiceIds.length) { await release(got.rows.map((x) => x.invoice_id)); return 'already sent'; }
  const sent = await sendViaGmailOAuth({
    to, cc, subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
    attachments: attachments.map((a) => ({ ...a, contentType: 'application/pdf' })),
  });
  if (sent.ok) return 'sent';
  // An uncertain outcome may have delivered it: the claim stays, so nobody gets an invoice twice.
  if (!sent.uncertain) await release(invoiceIds);
  lastSendError = `${sent.error || 'Gmail send failed'}${sent.uncertain ? ' (outcome uncertain: not retried, check the sent mail)' : ''}`;
  return 'failed';
}

/**
 * Bill every enrolled self-sponsored learner of one order. Never throws. A dry run reads the TMS
 * only. Off (or the order saved before the switch): nothing billed, nothing emailed, no steps.
 */
export async function billOrderAfterEnrolment(
  order: OrderForBilling, options: { dryRun: boolean; settings?: OrderIntakeSettings },
): Promise<OrderBillingResult> {
  const steps: string[] = [];
  try {
    await ensureOrderIntakeSchema();
    const settings = options.settings ?? await loadOrderIntakeSettings();
    // The day the order came into the flow: a backfilled order whose learner joined later (its SWDA form
    // submitted after the switch, promoteHistoricalOrders) is billed like any new order (user rule, 2026-12-23).
    const joined = (await pool.query<{ at: Date | null }>(
      `SELECT MIN(submitted_at) AS at FROM enrolment_detail_request WHERE order_intake_id = $1`, [order.id])).rows[0]?.at;
    const savedAt = joined && new Date(joined) > new Date(order.created_at) ? new Date(joined) : new Date(order.created_at);
    const savedOn = savedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
    const gate = orderBillingGate({
      enabled: settings.orderInvoiceEnabled, from: settings.orderInvoiceFrom ?? (options.dryRun ? sgtToday() : null),
      orderSavedOn: savedOn, formKind: order.form_kind, cancelled: !!order.cancelled_at,
    });
    if (gate !== 'bill') {
      if (gate !== 'switch_off' && gate !== 'company_order') steps.push(`No QuickBooks invoice: ${ORDER_BILLING_GATE_TEXT[gate]}`);
      return { gate, steps, reviewReason: null };
    }
    const requests = await loadRequests(order.id);
    const emailCtx = options.dryRun ? null : {
      templates: await loadOrderEmailTemplates(),
      teams: await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>)),
    };
    let reviewReason: string | null = null;
    for (const r of requests) {
      const stop = await billLearner(order, r, options.dryRun, steps, emailCtx).catch((e) =>
        orderInvoiceReviewReason('failed', { learner: r.trainee_name, enrolmentId: r.enrolment_ref, error: errorText(e) }));
      reviewReason ||= stop;
    }
    // Still owed with nothing wrong (SSG's grant or the claim ID is not in yet): the follow-up carries it on.
    const waiting = !options.dryRun && !reviewReason
      && (await loadRequests(order.id)).some((r) => requestBillingGate({ ...r, daApplicationExists: r.da_exists }) === 'bill' && !r.invoiced_at);
    return { gate, steps, reviewReason, waiting };
  } catch (e) {
    const reason = orderInvoiceReviewReason('failed', { error: errorText(e) });
    steps.push(reason);
    return { gate: 'bill', steps, reviewReason: options.dryRun ? null : reason };
  }
}

export interface OrderInvoiceRunReport {
  enabled: boolean;
  dryRun: boolean;
  from: string | null;
  checked: number;
  orders: Array<{ id: string; orderNumber: string | null; state: string; steps: string[]; reviewReason: string | null; waiting?: boolean }>;
}

/**
 * POST /api/external/order-invoices: bill the enrolled self-sponsored orders whose invoices are not
 * finished (or one order). Each order is billed under the order flow's per-order lock, so the flow and
 * this route never work on the same order at once. A real run that stops an order sets it to Needs
 * attention; the caller sends the Needs Attention Alert.
 */
export async function billStorefrontOrders(options: { dryRun?: boolean; intakeId?: string; limit?: number } = {}): Promise<OrderInvoiceRunReport> {
  const dryRun = options.dryRun !== false;
  await ensureOrderIntakeSchema();
  const settings = await loadOrderIntakeSettings();
  const report: OrderInvoiceRunReport = { enabled: settings.orderInvoiceEnabled, dryRun, from: settings.orderInvoiceFrom, checked: 0, orders: [] };
  if (!settings.orderInvoiceEnabled && !dryRun) return report;
  const limit = Math.min(100, Math.max(1, Math.floor(Number(options.limit) || 40)));
  const rows = (await pool.query<OrderForBilling & { state: string }>(
    `SELECT oi.id::text, oi.order_number, oi.course_code, oi.form_kind, oi.cancelled_at, oi.created_at, oi.state
       FROM order_intake oi
      WHERE ((${ordersToBillSql('$3')}) OR (${STOPPED_BILLING_SQL}))
        AND ${await notStoppedSql(`'order:' || oi.id::text`)}
        AND ($1::uuid IS NULL OR oi.id = $1::uuid)
      ORDER BY oi.created_at LIMIT $2`, [options.intakeId || null, limit, settings.orderInvoiceFrom])).rows;
  report.checked = rows.length;
  for (const row of rows) {
    const work = () => billOrderAfterEnrolment(row, { dryRun, settings });
    const result = dryRun ? await work() : await withDaLock(pool, `storefront-order:${row.id}`, work);
    if (!result) {
      report.orders.push({ id: row.id, orderNumber: row.order_number, state: row.state, steps: ['The order flow is processing this order now'], reviewReason: null });
      continue;
    }
    let state = row.state;
    if (result.reviewReason && !dryRun) {
      await pool.query(`UPDATE order_intake SET state = 'review', last_error = $2, updated_at = NOW() WHERE id = $1 AND cancelled_at IS NULL
          AND (state <> 'review' OR last_error IS DISTINCT FROM $2)`,
        [row.id, result.reviewReason]);
      state = 'review';
    } else if (row.state === 'review' && !dryRun) {
      // What the order waited for is in (or its enrolment is cancelled): it leaves Needs attention.
      const left = (await pool.query<{ state: string }>(
        `UPDATE order_intake oi SET state = CASE WHEN oi.enrolled_at IS NOT NULL THEN 'enrolled' ELSE 'form_submitted' END,
                last_error = NULL, updated_at = NOW()
          WHERE oi.id = $1 AND ${STOPPED_BILLING_SQL} RETURNING oi.state`, [row.id])).rows[0];
      if (left) { state = left.state; result.steps.push('No longer at Needs attention'); }
    }
    report.orders.push({ id: row.id, orderNumber: row.order_number, state, steps: result.steps, reviewReason: result.reviewReason, waiting: result.waiting });
  }
  return report;
}

/**
 * The waiting invoices of website orders, carried on for real: every order (or one), then the Needs
 * Attention Alert for an order billing had to stop. Called by the follow-up below and after every
 * scheduled Direct Application run. Never throws; does nothing while the Order invoices switch is off.
 */
export async function billWaitingOrders(options: { intakeId?: string } = {}): Promise<OrderInvoiceRunReport | null> {
  try {
    const report = await billStorefrontOrders({ dryRun: false, intakeId: options.intakeId });
    if (report.orders.some((o) => o.reviewReason)) {
      const { alertOrdersInReview } = await import('./orderReviewAlert');
      await alertOrdersInReview({ dryRun: false }).catch((e) => console.error('[order-invoice] review alert failed:', errorText(e)));
    }
    const made = report.orders.filter((o) => o.steps.length);
    if (made.length) console.log(`[order-invoice] follow-up: ${made.map((o) => `${o.orderNumber || o.id}: ${o.steps.join('; ')}`).join(' | ')}`);
    return report;
  } catch (e) {
    console.error('[order-invoice] follow-up failed:', errorText(e));
    return null;
  }
}

const followUps: Set<string> = ((globalThis as any).__orderInvoiceFollowUps ||= new Set<string>());

/**
 * An order whose invoice waits is billed again by itself, ORDER_INVOICE_FOLLOW_UP_MINUTES after the
 * enrolment (user rule, 2026-12-20: the learner always ends with the net-fee invoice). One timer per
 * order; a restart loses it, and the scheduled Direct Application run picks the order up instead.
 */
export function billOrderAgainSoon(orderId: string, attempt = 0): void {
  const delay = orderInvoiceFollowUpDelayMs(attempt);
  if (delay === null || (attempt === 0 && followUps.has(orderId))) return;
  followUps.add(orderId);
  const timer = setTimeout(async () => {
    const report = await billWaitingOrders({ intakeId: orderId });
    const still = report?.orders.find((o) => o.id === orderId)?.waiting === true;
    if (still && orderInvoiceFollowUpDelayMs(attempt + 1) !== null) billOrderAgainSoon(orderId, attempt + 1);
    else followUps.delete(orderId);
  }, delay);
  timer.unref?.();
}

/**
 * Orders whose learners may still need an invoice or an invoice email: enrolled, self-sponsored
 * (a company form is billed by the Company Application pipeline), not cancelled, saved in the last
 * 60 days and on or after the switch date (`fromParam`, a SQL placeholder for the date; NULL = any),
 * with an enrolled SWDA Personal form not finished. Table alias `oi`.
 */
export const ordersToBillSql = (fromParam: string) => `oi.cancelled_at IS NULL AND NOT oi.historical_calendar_only
        AND oi.state IN ('enrolled', 'form_submitted') AND COALESCE(oi.form_kind, '') <> 'company'
        AND oi.created_at > NOW() - INTERVAL '60 days'
        AND (${fromParam}::date IS NULL OR GREATEST(oi.created_at, COALESCE((SELECT MIN(q.submitted_at) FROM enrolment_detail_request q
              WHERE q.order_intake_id = oi.id), oi.created_at)) >= (${fromParam}::date::timestamp AT TIME ZONE 'Asia/Singapore'))
        AND EXISTS (SELECT 1 FROM enrolment_detail_request r
                     WHERE r.order_intake_id = oi.id AND r.status = 'enrolled' AND r.sponsorship_type = 'Individual'
                       AND r.invoiced_at IS NULL)`;

/** Orders billing stopped for a missing fact (resumesByItself), looked at again by every scheduled billing run. */
const STOPPED_BILLING_SQL = `oi.cancelled_at IS NULL AND NOT oi.historical_calendar_only
        AND COALESCE(oi.form_kind, '') <> 'company' AND ${resumesByItselfSql}`;
