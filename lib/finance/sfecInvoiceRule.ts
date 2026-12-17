/**
 * The Enhanced SFEC invoice: the pure rule (user rule, 2026-12-17).
 *
 * A company-sponsored learner now bills like a personal (Direct Application) one, in three invoices:
 *   1. the company's tax invoice, at its NET fee (course fee less the grant, less the SFEC offset);
 *   2. the grant invoice, billed to SWDA (one per learner, numbered by the grant ID);
 *   3. the Enhanced SFEC invoice, billed to SWDA (one per SFEC claim, numbered by the claim ID).
 *
 * The SFEC invoice mirrors the personal SkillsFuture Credit invoice (createDirectApplicationSfcInvoice):
 * same customer and term, positive Out of Scope lines, PO# = the company's tax invoice, and the same
 * amount as a negative line on that tax invoice. QuickBooks calls: lib/quickbooks/createCompanyApplicationSfecInvoice.ts.
 */
import type { SfecClaim, SfecClaimTrainee } from './sfecClaimRule';

/** Same term as the personal SkillsFuture Credit invoice. */
export const SFEC_INVOICE_TERM_NAME = '25 Days SFC';
export const SFEC_DEFAULT_ITEM_NAME = 'Enhanced SFEC Claim';
export const SFEC_LINE_FALLBACK_HEADING = 'SkillsFuture Enterprise Credit (SFEC) Claim';

/** The QuickBooks Product/Service of the SFEC line; a tenant may name its own. */
export function sfecItemName(env: Record<string, string | undefined> = process.env): string {
  return (env.QBO_SFEC_ITEM_NAME || SFEC_DEFAULT_ITEM_NAME).trim();
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** The trainees an SFEC invoice bills: those with a claim amount, unless rejected or withdrawn. */
export function sfecBillableTrainees(claim: Pick<SfecClaim, 'trainees'>): SfecClaimTrainee[] {
  return claim.trainees.filter((t) => t.claimAmount > 0 && !/reject|withdraw/i.test(t.claimStatus));
}

export function sfecInvoiceTotal(trainees: { claimAmount: number }[]): number {
  return cents(trainees.reduce((s, t) => s + t.claimAmount, 0));
}

/** Why a claim cannot be invoiced, or null when it can. */
export function sfecInvoiceBlocker(claim: Pick<SfecClaim, 'claimId' | 'claimStatus' | 'trainees'>): string | null {
  if (claim.claimStatus === 'Withdrawn') return `${claim.claimId} is Withdrawn, so there is nothing to invoice.`;
  if (!sfecBillableTrainees(claim).length) return `${claim.claimId} has no trainee with a claim amount.`;
  return null;
}

export interface SfecLineField { key: 'claim' | 'name'; label: string; value: string }

/** What the LMS fills into a line: the claim ID, and the trainee with their enrolment ID. */
export function sfecLineFields(claimId: string, trainees: { traineeName: string; enrolmentId: string }[]): SfecLineField[] {
  const names = trainees.map((t) => [t.traineeName, `(${t.enrolmentId})`].filter(Boolean).join(' ')).join(', ');
  return [
    { key: 'claim', label: 'SFEC Claim ID', value: claimId },
    { key: 'name', label: 'Participant Name', value: names },
  ];
}

/** The GST on a QuickBooks invoice. */
export function sfecInvoiceGst(invoice: any): number {
  const tax = Number(invoice?.TxnTaxDetail?.TotalTax || 0);
  return Number.isFinite(tax) && tax > 0 ? cents(tax) : 0;
}

/** The two emails that follow the SFEC invoice: template keys of Training Provider -> Templates -> Order Enrolment Emails. */
export const SFEC_EMAIL_COMPANY = 'ca_sfec_invoice_company';
export const SFEC_EMAIL_FINANCE = 'ca_sfec_invoice_finance';

/** The company is emailed its net-fee invoice only when that invoice really carries the SFEC offset. */
export function companyInvoiceCarriesOffset(action: string): boolean {
  return action === 'added' || action === 'replaced' || action === 'none';
}

export type SfecDeductionPlan =
  | { action: 'none'; reason: string }
  | { action: 'skip'; reason: string }
  | { action: 'add' | 'replace'; lines: any[]; newTotal: number };

/**
 * The SFEC offset on the company's tax invoice: one negative Out of Scope line of the SFEC product.
 * Added when missing, corrected when wrong, left alone when right. Never changed once a payment has
 * been applied to the invoice, or when the offset is more than the fee before GST: Finance decides those.
 */
export function planSfecDeduction(invoice: any, want: { amount: number; itemId: string; itemName: string; description: string; taxCodeRef: string }): SfecDeductionPlan {
  const lines: any[] = Array.isArray(invoice?.Line) ? invoice.Line : [];
  const total = Number(invoice?.TotalAmt || 0);
  const balance = Number(invoice?.Balance ?? total);
  const desired = -Math.abs(cents(want.amount));
  const isSfec = (l: any) => l?.DetailType === 'SalesItemLineDetail'
    && (l?.SalesItemLineDetail?.ItemRef?.value === want.itemId || /\bSFEC\b|Enterprise Credit/i.test(String(l?.Description ?? '')))
    && Number(l?.Amount) < 0;
  const idx = lines.findIndex(isSfec);
  const current = idx === -1 ? 0 : Number(lines[idx].Amount);
  if (idx !== -1 && current === desired && String(lines[idx].Description ?? '') === want.description
    && lines[idx]?.SalesItemLineDetail?.ItemRef?.value === want.itemId) {
    return { action: 'none', reason: 'the SFEC offset is already on the invoice' };
  }
  if (cents(total - balance) > 0) return { action: 'skip', reason: `a payment of $${cents(total - balance).toFixed(2)} has been applied to the invoice` };
  const newTotal = cents(total - current + desired);
  // SFEC cannot pay the GST (user rule, 2026-12-17): the offset line is Out of Scope, so the GST stays
  // as it was, and the company must be left owing at least that GST.
  const gst = sfecInvoiceGst(invoice);
  if (newTotal < gst) {
    return { action: 'skip', reason: `the SFEC offset ($${Math.abs(desired).toFixed(2)}) is more than the fee before GST ($${cents(total - current - gst).toFixed(2)}); SFEC cannot pay the GST of $${gst.toFixed(2)}` };
  }
  const line = (existing?: any) => ({
    ...(existing?.Id ? { Id: existing.Id } : {}),
    DetailType: 'SalesItemLineDetail',
    Amount: desired,
    Description: want.description,
    SalesItemLineDetail: { ItemRef: { value: want.itemId, name: want.itemName }, Qty: 1, UnitPrice: desired, TaxCodeRef: { value: want.taxCodeRef } },
  });
  // A sparse update replaces the whole Line list, so the subtotal line QuickBooks adds is left out.
  const kept = lines.filter((l) => l?.DetailType !== 'SubTotalLineDetail');
  const at = kept.findIndex(isSfec);
  return at === -1
    ? { action: 'add', lines: [...kept, line()], newTotal }
    : { action: 'replace', lines: kept.map((l, i) => (i === at ? line(l) : l)), newTotal };
}
