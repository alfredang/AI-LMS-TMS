/**
 * The SkillsFuture Credit claim ID on a Direct Application invoice that was issued before the claim
 * existed (user rule, 2026-12-16: "if SSG enrolment is successful, the system should add the
 * enrolment ID, grant ID and SFC claim ID to the system and update the invoice in QuickBooks").
 *
 * The enrolment ID and the grant reference are on the invoice from the start: an invoice is only
 * made once SSG has given both. The claim ID comes later, when the learner claims SkillsFuture
 * Credit on MySkillsFuture, and TPGateway gives it at a later pull. This rule adds that one line
 * to the invoice's SkillsFuture Credit line. It adds, it never rewords: every other word of an
 * issued invoice stays as it was issued (decision 2026-08-24), and no amount changes.
 *
 * Pure: no database, no QuickBooks. The service is lib/directApplicationInvoiceIds.ts.
 */

export const DA_INVOICE_CLAIM_LABEL = 'SkillsFuture Claim ID';
/** Only invoices of applications this recent are touched; older ones keep the copy the learner got. */
export const DA_INVOICE_ID_SYNC_DAYS = 30;
export const DA_INVOICE_ID_SYNC_LIMIT = 25;
export const DA_INVOICE_ID_SYNC_MAX_ATTEMPTS = 5;

export type DaInvoiceIdSyncResult = 'updated' | 'already' | 'no_sfc_line' | 'failed' | 'would_update';

/** A line that carries the SkillsFuture Credit deduction. */
export function isSkillsFutureInvoiceLine(line: unknown): boolean {
  return /skillsfuture/i.test(String((line as { Description?: unknown })?.Description ?? ''));
}

/** The description with the claim ID added as its last line; null when it is there already. */
export function descriptionWithClaimId(description: unknown, claimId: string): string | null {
  const id = String(claimId || '').trim();
  const text = String(description ?? '');
  if (!id || text.includes(id)) return null;
  return `${text.replace(/\s+$/, '')}\n${DA_INVOICE_CLAIM_LABEL}: ${id}`;
}

/**
 * The COMPLETE line array to send to QuickBooks (a sparse update replaces every line, so a line left
 * out would be deleted), with the claim ID on the one SkillsFuture line.
 */
export function invoiceLinesWithClaimId(rawLines: unknown, claimId: string):
  { result: 'updated'; lines: unknown[] } | { result: 'already' | 'no_sfc_line' } {
  const lines = Array.isArray(rawLines) ? rawLines : [];
  const sfc = lines.filter(isSkillsFutureInvoiceLine);
  // No SkillsFuture line, or more than one: not an invoice this rule understands, so it is left alone.
  if (sfc.length !== 1) return { result: 'no_sfc_line' };
  const next = descriptionWithClaimId((sfc[0] as { Description?: unknown }).Description, claimId);
  if (next === null) return { result: 'already' };
  return { result: 'updated', lines: lines.map((l) => (l === sfc[0] ? { ...(l as object), Description: next } : l)) };
}

/** A finished result is never tried again; a failure is, up to the attempt limit. */
export function daInvoiceIdSyncDone(result: string | null | undefined, attempts: number): boolean {
  if (result === 'updated' || result === 'already' || result === 'no_sfc_line') return true;
  return attempts >= DA_INVOICE_ID_SYNC_MAX_ATTEMPTS;
}
