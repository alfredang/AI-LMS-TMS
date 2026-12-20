/**
 * A Direct Application's records in the TMS (user rule, 2026-12-21): the enrolment ID, the grant ID, the
 * SkillsFuture Credit claim ID and the numbers of its three QuickBooks invoices (learner, grant,
 * SkillsFuture Credit) are all kept on da_application, and the grant invoice number also on the learner's
 * billing row (invoice_jobs.grn_doc_number), which Finance's All Course Runs reads.
 *
 * Pure rules: no database, no QuickBooks.
 */

export type DaInvoiceKind = 'grant' | 'sfc';

/** The da_application column that holds each invoice's QuickBooks id and number. */
export const DA_INVOICE_COLUMNS: Record<DaInvoiceKind, { id: string; docNumber: string }> = {
  grant: { id: 'grant_invoice_id', docNumber: 'grant_invoice_doc_number' },
  sfc: { id: 'sfc_invoice_id', docNumber: 'sfc_invoice_doc_number' },
};

/** QuickBooks invoice ids asked for in one query. */
export const DA_INVOICE_NUMBER_BATCH = 40;

/** A QuickBooks invoice id is digits only: anything else never goes into a query. */
export const isQboInvoiceId = (value: unknown): boolean => /^\d{1,18}$/.test(String(value ?? '').trim());

/** The ids still without a number, each once, in batches for QuickBooks. */
export function invoiceIdBatches(ids: unknown[], size = DA_INVOICE_NUMBER_BATCH): string[][] {
  const clean = Array.from(new Set(ids.map((id) => String(id ?? '').trim()).filter(isQboInvoiceId)));
  const out: string[][] = [];
  for (let i = 0; i < clean.length; i += size) out.push(clean.slice(i, i + size));
  return out;
}

/** The QuickBooks query that reads the numbers of one batch of invoices. */
export function invoiceNumberQuery(ids: string[]): string {
  const safe = ids.filter(isQboInvoiceId);
  return `SELECT Id, DocNumber FROM Invoice WHERE Id IN (${safe.map((id) => `'${id}'`).join(', ')}) MAXRESULTS ${Math.max(safe.length, 1)}`;
}

/** Id → number from QuickBooks' answer; an invoice with no number is left out. */
export function invoiceNumbersOf(answer: any): Map<string, string> {
  const out = new Map<string, string>();
  for (const inv of answer?.QueryResponse?.Invoice || []) {
    const id = String(inv?.Id ?? '').trim();
    const doc = String(inv?.DocNumber ?? '').trim();
    if (id && doc) out.set(id, doc);
  }
  return out;
}
