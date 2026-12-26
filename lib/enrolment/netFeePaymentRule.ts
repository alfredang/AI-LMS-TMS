/**
 * Net Fee Payment on Upcoming and New Enrolment (user requests, 2026-12-25: "keep the payment status for the
 * net fee, as we need to track the net fee payment"). It is about the net fee ONLY: SWDA pays the grant and
 * the SkillsFuture Credit after the class, against their own invoices (INV2, INV3). INV1 already has both
 * taken off, so its balance in QuickBooks is what the learner or company still owes.
 *
 * `enrollment.payment_status` is not used: it is set to "Unpaid" when the row is made and nothing updates it
 * (on 2026-12-25 it said Unpaid for all 211 upcoming learners, 27 of them paid on TPGateway).
 * Pure: no database, no QuickBooks. Read by ./netFeePayments.ts.
 */
import type { Tick } from './enrolmentTicksRule';

export interface InvoiceBalance { total: number; balance: number; voided: boolean }
/** What the page knows from the TMS: INV1's QuickBooks ID, and TPGateway's payment status of a Direct Application. */
export interface NetFeeSource { invoiceId: string | null; hasInvoice: boolean; reported: string | null; company: boolean }

export type NetFeeState = 'paid' | 'part' | 'unpaid' | 'none' | 'unknown';
export interface NetFeePayment { state: NetFeeState; label: string; note?: string }

const dollars = (n: number): string => `$${n.toFixed(2)}`;
export const COMPANY_INVOICE_NOTE = "The company's invoice, which can cover several learners.";

/** `invoice`: undefined while QuickBooks is being read, null when it could not be read or has no such invoice. */
export function netFeePayment(invoice: InvoiceBalance | null | undefined, from: NetFeeSource): NetFeePayment {
  const reportedPaid = /^paid$/i.test(from.reported || '');
  if (invoice && !invoice.voided) {
    const note = from.company ? COMPANY_INVOICE_NOTE : undefined;
    if (invoice.total <= 0) return { state: 'none', label: 'Nothing to pay', note };
    if (invoice.balance <= 0) return { state: 'paid', label: 'Paid', note };
    if (reportedPaid) return { state: 'paid', label: 'Paid', note: `Paid on TPGateway. The invoice is still open in QuickBooks (${dollars(invoice.balance)}).` };
    if (invoice.balance < invoice.total) return { state: 'part', label: `Part paid, ${dollars(invoice.balance)} due`, note };
    return { state: 'unpaid', label: `Unpaid, ${dollars(invoice.balance)} due`, note };
  }
  // No balance to go by: TPGateway's word, when there is one.
  if (reportedPaid) return { state: 'paid', label: 'Paid', note: 'Paid on TPGateway.' };
  if (invoice === undefined && from.invoiceId) return { state: 'unknown', label: 'Checking…' };
  if (from.reported) return { state: 'unpaid', label: 'Unpaid', note: `${from.reported} on TPGateway.` };
  if (invoice?.voided) return { state: 'unknown', label: 'Invoice voided', note: 'The net fee invoice is voided in QuickBooks.' };
  if (!from.hasInvoice) return { state: 'unknown', label: 'No invoice yet' };
  return { state: 'unknown', label: 'Not known', note: 'The invoice could not be read from QuickBooks. Press Refresh to try again.' };
}

/** INV1's hover tip with the net fee and its payment status. */
export function withNetFee(tick: Tick, invoice: InvoiceBalance | null | undefined, payment: NetFeePayment): Tick {
  if (!tick.on) return tick;
  const known = invoice && !invoice.voided ? invoice : null;
  const facts = tick.facts.filter((f) => !(known && f.label === 'Net Fee'));
  if (known) facts.push({ label: 'Net Fee', value: dollars(known.total) });
  facts.push({ label: 'Payment Status', value: payment.label });
  return { ...tick, facts, note: tick.note || payment.note };
}

/** One QuickBooks invoice row. A voided invoice reads as $0.00 with a "Voided" note: not the same as nothing to pay. */
export const toInvoiceBalance = (row: any): InvoiceBalance => ({
  total: Number(row?.TotalAmt) || 0, balance: Number(row?.Balance) || 0, voided: /^voided/i.test(String(row?.PrivateNote || '')),
});
