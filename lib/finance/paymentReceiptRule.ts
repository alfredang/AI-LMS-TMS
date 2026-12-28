/**
 * Receipt Agentic Flow (user request, 2026-12-29: "check the payment from the quickbooks, or the finance or
 * admin can click paid on the invoice; if the payment is done, then the QB receipt will be sent to the learner
 * and a copy of the receipt will be added to the billing history").
 *
 * A learner's net-fee invoice (a finished invoice_jobs row) is paid when QuickBooks holds a Payment applied to
 * it. Two ways in:
 *   - the scheduled check reads the Payments QuickBooks changed lately and keeps those applied to a learner invoice;
 *   - staff press Paid on the invoice: the TMS uses the Payment QuickBooks already has, else records one for
 *     the open balance.
 * Either way the receipt is QuickBooks' own PDF of that Payment: emailed to the learner once and kept for
 * their Billing History. One receipt per Payment and invoice.
 *
 * Pure: no database, no QuickBooks. Service: ./paymentReceipts.ts.
 */

/** How far back the scheduled check reads QuickBooks' changed Payments. */
export const RECEIPT_CHECK_DAYS = 7;
/** Receipts one run emails at most; the rest go with the next run. */
export const RECEIPT_RUN_LIMIT = 40;

export const money = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
export const formatMoney = (v: unknown): string => `S$${money(v).toFixed(2)}`;
const text = (v: unknown) => String(v ?? '').trim();
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** One Payment's amount on one invoice, as QuickBooks holds it. */
export interface PaymentOnInvoice {
  paymentId: string;
  invoiceId: string;
  /** The amount of this Payment applied to this invoice. */
  amount: number;
  /** YYYY-MM-DD, the Payment's date in QuickBooks. */
  date: string | null;
  /** The Payment's reference number, when Finance typed one. */
  reference: string | null;
  method: string | null;
}

/** A voided Payment stays in QuickBooks with no amount and no lines: never a receipt. */
export function isVoidedPayment(payment: any): boolean {
  const lines = Array.isArray(payment?.Line) ? payment.Line : [];
  return money(payment?.TotalAmt) === 0 && (lines.length === 0 || /void/i.test(text(payment?.PrivateNote)));
}

/** The invoices a QuickBooks Payment pays, one entry per invoice (a Payment can cover several). */
export function paymentInvoiceLines(payment: any): PaymentOnInvoice[] {
  const paymentId = text(payment?.Id);
  if (!paymentId || isVoidedPayment(payment)) return [];
  const byInvoice = new Map<string, number>();
  for (const line of Array.isArray(payment?.Line) ? payment.Line : []) {
    const amount = money(line?.Amount);
    if (amount <= 0) continue;
    for (const linked of Array.isArray(line?.LinkedTxn) ? line.LinkedTxn : []) {
      if (text(linked?.TxnType).toLowerCase() !== 'invoice') continue;
      const id = text(linked?.TxnId);
      if (id) byInvoice.set(id, money((byInvoice.get(id) || 0) + amount));
    }
  }
  const date = isDate(payment?.TxnDate) ? payment.TxnDate : null;
  return [...byInvoice].map(([invoiceId, amount]) => ({
    paymentId, invoiceId, amount, date,
    reference: text(payment?.PaymentRefNum) || null,
    method: text(payment?.PaymentMethodRef?.name) || null,
  }));
}

/**
 * Whether the scheduled check may receipt this Payment by itself: only Payments dated on or after the day the
 * check first ran for real, so switching the job on never emails a receipt for an old payment. A Payment with
 * no date is left for staff (Paid on the invoice).
 */
export function receiptDueByItself(payment: Pick<PaymentOnInvoice, 'date'>, from: string | null): boolean {
  return isDate(from) && isDate(payment.date) && payment.date >= from;
}

/** QuickBooks query: the Payments changed since `sinceIso`, a page at a time. */
export function changedPaymentsQuery(sinceIso: string, start = 1, pageSize = 500): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(sinceIso)) throw new Error('changedPaymentsQuery: not an ISO time');
  return `SELECT * FROM Payment WHERE MetaData.LastUpdatedTime >= '${sinceIso}' ORDERBY MetaData.LastUpdatedTime STARTPOSITION ${Math.max(1, Math.floor(start))} MAXRESULTS ${Math.min(1000, Math.max(1, Math.floor(pageSize)))}`;
}

/** The Payment ids already applied to an invoice (Invoice.LinkedTxn). */
export function invoicePaymentIds(invoice: any): string[] {
  const ids = (Array.isArray(invoice?.LinkedTxn) ? invoice.LinkedTxn : [])
    .filter((l: any) => text(l?.TxnType).toLowerCase() === 'payment').map((l: any) => text(l?.TxnId)).filter(Boolean);
  return [...new Set<string>(ids)];
}

export type MarkPaidPlan =
  /** QuickBooks already holds the payment(s): receipt them, record nothing. */
  | { action: 'use_existing'; paymentIds: string[]; balance: number }
  /** Nothing paid, or part paid: a Payment for the open balance would settle the invoice. */
  | { action: 'record'; balance: number; total: number; paymentIds: string[] }
  | { action: 'refuse'; reason: string };

/**
 * What pressing Paid on an invoice does, from the invoice as QuickBooks holds it now. A voided invoice and a
 * nil invoice are refused. A settled invoice whose balance was cleared by a credit note and no Payment has no
 * QuickBooks receipt to send, so it is refused with that reason.
 */
export function markPaidPlan(invoice: any, voided: boolean): MarkPaidPlan {
  if (!invoice || !text(invoice.Id)) return { action: 'refuse', reason: 'QuickBooks does not have this invoice.' };
  if (voided) return { action: 'refuse', reason: 'The invoice is voided in QuickBooks.' };
  const total = money(invoice.TotalAmt);
  const balance = money(invoice.Balance);
  const paymentIds = invoicePaymentIds(invoice);
  if (total <= 0) return { action: 'refuse', reason: 'The invoice total is nil: there is no payment to receipt.' };
  if (balance <= 0) {
    return paymentIds.length ? { action: 'use_existing', paymentIds, balance: 0 }
      : { action: 'refuse', reason: 'QuickBooks shows the invoice settled without a payment (a credit note): there is no payment receipt to send.' };
  }
  return { action: 'record', balance, total, paymentIds };
}

/** The QuickBooks Payment that settles an invoice's open balance. Deposit account and method are left to QuickBooks' defaults. */
export function paymentBody(input: { invoice: any; balance: number; date: string; reference?: string | null; markedBy?: string | null }): Record<string, unknown> {
  const customer = text(input.invoice?.CustomerRef?.value);
  if (!customer) throw new Error('The QuickBooks invoice has no customer.');
  if (!isDate(input.date)) throw new Error('The payment date must be YYYY-MM-DD.');
  const amount = money(input.balance);
  if (amount <= 0) throw new Error('Nothing is owed on the invoice.');
  const reference = text(input.reference).slice(0, 21);   // QuickBooks: PaymentRefNum is at most 21 characters
  return {
    CustomerRef: { value: customer },
    TotalAmt: amount,
    TxnDate: input.date,
    ...(reference ? { PaymentRefNum: reference } : {}),
    PrivateNote: `Marked paid on the TMS${input.markedBy ? ` by ${text(input.markedBy)}` : ''}`.slice(0, 4000),
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: text(input.invoice.Id), TxnType: 'Invoice' }] }],
  };
}

/** The file name of the receipt PDF. */
export function receiptPdfName(invoiceNo: string | null | undefined, paymentId: string): string {
  const safe = (v: string) => v.replace(/[^\w.-]/g, '_');
  return `Receipt_${safe(text(invoiceNo) || 'Invoice')}_${safe(paymentId)}.pdf`;
}

/** The receipt's number as shown to the learner: the Payment's own reference, else the invoice number with the Payment id. */
export function receiptNumber(r: { reference?: string | null; invoiceNo?: string | null; paymentId: string }): string {
  return text(r.reference) || `${text(r.invoiceNo) || 'PAY'}-R${text(r.paymentId)}`;
}

export interface ReceiptFacts {
  receiptNo: string;
  invoiceNo: string;
  amount: number;
  date: string | null;
  method: string | null;
  enrolmentId: string | null;
}

const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** en-GB date for the email, e.g. 29 Dec 2026. */
export function receiptDateLabel(date: string | null): string {
  if (!isDate(date)) return '-';
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

/** {RECEIPT_DETAILS} of the receipt email. */
export function receiptDetailsHtml(f: ReceiptFacts): string {
  const row = (label: string, value: string) =>
    `<tr><td style="padding:4px 14px 4px 0;color:#4b5563;">${esc(label)}</td><td style="padding:4px 0;"><strong>${esc(value)}</strong></td></tr>`;
  return [
    '<table style="border-collapse:collapse;font-size:14px;">',
    row('Receipt', f.receiptNo),
    row('Invoice', f.invoiceNo || '-'),
    ...(f.enrolmentId ? [row('Enrolment ID', f.enrolmentId)] : []),
    row('Amount received', formatMoney(f.amount)),
    row('Payment date', receiptDateLabel(f.date)),
    ...(f.method ? [row('Payment method', f.method)] : []),
    '</table>',
  ].join('');
}

export type ReceiptEmailState = 'ready' | 'sent' | 'no_email';
export function receiptEmailState(r: { emailedAt: unknown; learnerEmail: string | null }): ReceiptEmailState {
  if (r.emailedAt) return 'sent';
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text(r.learnerEmail)) ? 'ready' : 'no_email';
}

/** What the Finance page shows for an invoice. */
export function invoicePaidLabel(r: { receipts: number; emailed: number }): 'No payment on record' | 'Paid' | 'Paid, receipt sent' {
  if (!r.receipts) return 'No payment on record';
  return r.emailed >= r.receipts ? 'Paid, receipt sent' : 'Paid';
}
