/**
 * Build + POST the "Enhanced SFEC" invoice in QuickBooks for a recorded SFEC claim, and put the same
 * amount as a negative line on the company's tax invoice. Rule: lib/finance/sfecInvoiceRule.ts.
 *
 * It is the company twin of the personal SkillsFuture Credit invoice (createDirectApplicationSfcInvoice):
 *   - DocNumber = the SFEC claim ID (e.g. "SFEC-2026-0000380")
 *   - PO#       = the company's tax invoice DocNumber (cross-reference)
 *   - Customer  = "Singapore Workforce Development Agency (WSG)" (the grant invoice's customer)
 *   - Terms     = "25 Days SFC"
 *   - Lines     = one per company tax invoice the claim covers, POSITIVE amount, Out of Scope,
 *                 Product/Service = the SFEC product (QBO_SFEC_ITEM_NAME, default "Enhanced SFEC Claim")
 *
 * Staff only: never sent from QuickBooks. Idempotent by DocNumber. With dryRun nothing is written.
 */
import pool from '../db';
import { getSfecClaim, recordSfecInvoice, type StoredSfecClaim } from '../finance/sfecClaims';
import { sendSfecInvoiceEmails, type SfecEmailResult } from '../finance/sfecInvoiceEmail';
import {
  SFEC_INVOICE_TERM_NAME, SFEC_LINE_FALLBACK_HEADING, planSfecDeduction, sfecBillableTrainees, sfecInvoiceBlocker,
  sfecInvoiceTotal, sfecItemName, sfecLineFields,
} from '../finance/sfecInvoiceRule';
import type { SfecClaimTrainee } from '../finance/sfecClaimRule';
import { appendPipelineWarning } from '../companyApplicationsTable';
import {
  qboCreateInvoice, qboCreateInvoiceRetryingDuplicateDocNumber, qboFindCustomerByName, qboFindInvoiceByDocNumber,
  qboFindItemByName, qboFindTermByName, qboResolveOosTaxCodeRef, qboSparseUpdateInvoice,
} from '../services/qboInvoiceService';
import { buildPurchaseOrderInvoiceFields } from './directApplicationInvoiceFields';
import { buildInvoiceLineText } from './invoiceLineText';

const SFEC_INVOICE_CUSTOMER_NAME = (
  process.env.QBO_CA_SUPPLEMENTAL_CUSTOMER_NAME || process.env.QBO_DA_SUPPLEMENTAL_CUSTOMER_NAME || 'Singapore Workforce Development Agency (WSG)'
).trim();

export interface SfecMainInvoiceResult {
  docNumber: string;
  amount: number;
  /** added | replaced | none (already right) | skipped | not_found | failed; in a dry run the action it would take. */
  action: string;
  note?: string;
  newTotal?: number;
}

export interface SfecInvoiceResult {
  claimId: string;
  dryRun: boolean;
  invoiceId: string | null;
  docNumber: string;
  amount: number;
  customer: string;
  product: string;
  reusedExisting: boolean;
  lines: { description: string; amount: number }[];
  /** The company tax invoices that get the SFEC offset line. */
  mainInvoices: SfecMainInvoiceResult[];
  /** Trainees with no company tax invoice in the TMS: billed on the SFEC invoice, no offset line. */
  unlinked: string[];
  /** The SFEC invoice to the Finance team, and the net-fee invoice to the company. */
  emails: SfecEmailResult[];
}

/** The company tax invoice of each trainee: the group invoice, else the one Finance bills them on by hand. */
async function mainInvoiceByEnrolment(enrolmentIds: string[]): Promise<Map<string, string>> {
  const { rows } = await pool.query(
    `SELECT upper(trim(enrolment_id)) AS enrolment_id,
            COALESCE(NULLIF(trim(invoice_doc_number), ''), NULLIF(trim(billed_manually_invoice_ref), '')) AS doc_number
       FROM public.company_application
      WHERE upper(trim(COALESCE(enrolment_id, ''))) = ANY($1::text[]) AND ca_cancelled_at IS NULL`, [enrolmentIds]);
  const map = new Map<string, string>();
  for (const r of rows) if (r.doc_number) map.set(r.enrolment_id, r.doc_number);
  return map;
}

export async function createSfecClaimInvoice(claimId: string, opts: { dryRun?: boolean } = {}): Promise<SfecInvoiceResult> {
  const dryRun = opts.dryRun === true;
  const claim = await getSfecClaim(claimId);
  if (!claim) throw new Error(`${claimId} was not found.`);
  const blocker = sfecInvoiceBlocker(claim);
  if (blocker) throw new Error(blocker);

  const trainees = sfecBillableTrainees(claim);
  const docNumber = claim.claimId;
  const mainOf = await mainInvoiceByEnrolment(trainees.map((t) => t.enrolmentId));
  // A trainee with no company application falls back to the invoice typed on the claim, when it reads as a document number.
  const typedRef = /^[A-Z0-9][A-Z0-9-]{4,30}$/i.test(claim.invoiceRef) ? claim.invoiceRef : '';
  const groups = new Map<string, SfecClaimTrainee[]>();
  const unlinked: string[] = [];
  for (const t of trainees) {
    const main = mainOf.get(t.enrolmentId) || typedRef;
    if (!main) unlinked.push(t.enrolmentId);
    const key = main || '';
    groups.set(key, [...(groups.get(key) || []), t]);
  }

  const itemName = sfecItemName();
  const item = await qboFindItemByName(undefined, itemName);
  if (!item?.id) {
    throw new Error(`The Enhanced SFEC invoice needs the QuickBooks Product/Service "${itemName}". Create it in QuickBooks (Sales → Products and services), or set QBO_SFEC_ITEM_NAME to the product's name.`);
  }
  const lineText = (list: SfecClaimTrainee[]) => buildInvoiceLineText({
    productDescription: item.description, fields: sfecLineFields(claim.claimId, list), fallbackHeading: SFEC_LINE_FALLBACK_HEADING,
  }).text;
  const lines = [...groups.values()].map((list) => ({ description: lineText(list), amount: sfecInvoiceTotal(list) }));
  const amount = sfecInvoiceTotal(trainees);
  const firstMain = [...groups.keys()].find(Boolean) || '';

  const result: SfecInvoiceResult = {
    claimId: claim.claimId, dryRun, invoiceId: null, docNumber, amount, customer: SFEC_INVOICE_CUSTOMER_NAME, product: item.name,
    reusedExisting: false, lines, mainInvoices: [], unlinked, emails: [],
  };

  const taxOos = await qboResolveOosTaxCodeRef(undefined);
  const existing = await qboFindInvoiceByDocNumber(undefined, docNumber, { ignoreVoided: true });
  if (existing?.id) {
    result.invoiceId = existing.id; result.reusedExisting = true;
    if (!dryRun && firstMain && existing.syncToken) {
      await qboSparseUpdateInvoice(undefined, existing.id, existing.syncToken, await buildPurchaseOrderInvoiceFields(firstMain, existing.raw))
        .catch((err) => console.warn(`[QBO sfec invoice] Could not set PO# on invoice ${existing.id}:`, err));
    }
  } else if (!dryRun) {
    const term = await qboFindTermByName(undefined, SFEC_INVOICE_TERM_NAME);
    if (!term?.id) throw new Error(`The Enhanced SFEC invoice needs the QuickBooks Term "${SFEC_INVOICE_TERM_NAME}". Create it in QuickBooks (Lists → All Lists → Terms).`);
    const customer = await qboFindCustomerByName(undefined, SFEC_INVOICE_CUSTOMER_NAME);
    if (!customer?.id) throw new Error(`QuickBooks Customer "${SFEC_INVOICE_CUSTOMER_NAME}" not found.`);
    // Singapore calendar date (the server runs in UTC).
    const txnDate = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const body: Record<string, any> = {
      CustomerRef: { value: customer.id },
      BillAddr: { Line1: SFEC_INVOICE_CUSTOMER_NAME },
      TxnDate: txnDate,
      GlobalTaxCalculation: 'TaxExcluded',
      DocNumber: docNumber,
      SalesTermRef: { value: term.id },
      Line: lines.map((l) => ({
        DetailType: 'SalesItemLineDetail', Amount: l.amount, Description: l.description,
        SalesItemLineDetail: { ItemRef: { value: item.id, name: item.name }, Qty: 1, UnitPrice: l.amount, TaxCodeRef: { value: taxOos } },
      })),
    };
    if (firstMain) Object.assign(body, await buildPurchaseOrderInvoiceFields(firstMain));
    const created = await qboCreateInvoiceRetryingDuplicateDocNumber((b) => qboCreateInvoice(undefined, b), body);
    if (!created.id) throw new Error('QuickBooks returned no Id for the Enhanced SFEC invoice.');
    result.invoiceId = created.id; result.docNumber = created.docNumber || docNumber;
  }

  // The same amount comes off the company's tax invoice, so the company is billed its net fee.
  for (const [main, list] of groups) {
    if (!main) continue;
    const want = { amount: sfecInvoiceTotal(list), itemId: item.id, itemName: item.name, description: lineText(list), taxCodeRef: taxOos };
    const entry: SfecMainInvoiceResult = { docNumber: main, amount: want.amount, action: 'not_found' };
    try {
      const invoice = await qboFindInvoiceByDocNumber(undefined, main, { ignoreVoided: true });
      if (!invoice?.id || !invoice.syncToken) {
        entry.note = 'the invoice is not in QuickBooks (or is voided)';
      } else {
        const plan = planSfecDeduction(invoice.raw, want);
        if (plan.action === 'none' || plan.action === 'skip') {
          entry.action = plan.action === 'skip' ? 'skipped' : 'none'; entry.note = plan.reason;
        } else {
          entry.action = plan.action === 'add' ? 'added' : 'replaced'; entry.newTotal = plan.newTotal;
          if (!dryRun) await qboSparseUpdateInvoice(undefined, invoice.id, invoice.syncToken, { Line: plan.lines });
        }
      }
    } catch (err) {
      entry.action = 'failed'; entry.note = err instanceof Error ? err.message : String(err);
    }
    result.mainInvoices.push(entry);
  }

  if (!dryRun && result.invoiceId) await recordSfecInvoice(claim.claimId, { invoiceId: result.invoiceId, docNumber: result.docNumber }, result);
  // Then the emails, each once per claim: the SFEC invoice to Finance, the net-fee invoice to the company.
  result.emails = await sendSfecInvoiceEmails(claim, result, { dryRun }).catch((err) => [
    { kind: 'finance' as const, result: 'failed', detail: err instanceof Error ? err.message : String(err) },
  ]);
  return result;
}

/**
 * Company invoice pipeline step, after the grant invoices: a learner whose company application carries
 * an SFEC claim ID gets the claim's Enhanced SFEC invoice, when it is not made yet. Never fatal.
 */
export async function processSfecInvoicesForGroup(rows: { id?: string | null }[]): Promise<void> {
  const ids = rows.map((r) => String(r?.id || '')).filter(Boolean);
  if (!ids.length) return;
  let pending: { claim_id: string; application_id: string }[] = [];
  try {
    const res = await pool.query(
      `SELECT DISTINCT ON (c.claim_id) c.claim_id, ca.id::text AS application_id
         FROM public.company_application ca
         JOIN sfec_claim c ON c.claim_id = ca.skillsfuture_credit_claim_id
        WHERE ca.id::text = ANY($1::text[]) AND c.sfec_invoice_id IS NULL AND c.claim_status <> 'Withdrawn'`, [ids]);
    pending = res.rows;
  } catch (err: any) {
    if (err?.code !== '42P01' && err?.code !== '42703') console.warn('[ca-sfec-invoice] Could not read SFEC claims (non-fatal):', err?.message || err);
    return; // no SFEC claim has ever been recorded here
  }
  for (const p of pending) {
    try {
      const made = await createSfecClaimInvoice(p.claim_id);
      console.log(`[ca-sfec-invoice] ${p.claim_id}: invoice ${made.docNumber} ${made.reusedExisting ? 'reused' : 'created'} ($${made.amount.toFixed(2)})`);
    } catch (err) {
      console.warn(`[ca-sfec-invoice] ${p.claim_id} failed (non-fatal):`, err instanceof Error ? err.message : err);
      await appendPipelineWarning(p.application_id, 'sfec_invoice_generation', err);
    }
  }
}

export type { StoredSfecClaim };
