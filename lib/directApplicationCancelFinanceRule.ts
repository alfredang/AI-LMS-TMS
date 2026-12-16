/**
 * A cancelled Direct Application's QuickBooks invoices: what Finance is told. Pure (no database).
 * User rule, 2026-12-16: once a Direct Application is cancelled, its invoices are cancelled in
 * QuickBooks automatically and the Finance team is alerted. Sender: ./directApplicationCancelFinance.ts.
 */
import { escapeHtml } from './orderIntake/orderIntakeRule';

export type DaInvoiceKind = 'main' | 'grant' | 'sfc';

export const DA_INVOICE_KIND_LABEL: Record<DaInvoiceKind, string> = {
  main: 'Learner invoice (net fee)', grant: 'Grant invoice', sfc: 'SkillsFuture Credit invoice',
};

export interface DaCancelledInvoice {
  kind: DaInvoiceKind;
  /** QuickBooks invoice id. */
  id: string;
  /** Invoice number, when the TMS holds it. */
  docNumber: string | null;
  cancelled: boolean;
  /** Why it is still in QuickBooks (payment applied, QuickBooks error). */
  reason: string | null;
}

const isPlaceholder = (id: string | null | undefined) => /^(manual|n\/a|-)$/i.test((id || '').trim());

/**
 * The invoices an application held, with the outcome of each removal.
 * `warnings[kind]` is null when the invoice was removed (or was already gone), else the reason it stays.
 */
export function daCancelledInvoices(
  before: { invoice_id?: string | null; invoice_doc_number?: string | null; grant_invoice_id?: string | null; sfc_invoice_id?: string | null; application_id?: string | null },
  warnings: Record<DaInvoiceKind, string | null>,
): DaCancelledInvoice[] {
  const rows: [DaInvoiceKind, string | null | undefined, string | null][] = [
    ['main', before.invoice_id, isPlaceholder(before.invoice_doc_number) ? null : (before.invoice_doc_number || null)],
    ['grant', before.grant_invoice_id, null],
    ['sfc', before.sfc_invoice_id, before.application_id ? `SFC-${before.application_id}` : null],
  ];
  return rows.filter(([, id]) => !!(id || '').trim() && !isPlaceholder(id)).map(([kind, id, docNumber]) => ({
    kind, id: String(id).trim(), docNumber, cancelled: !warnings[kind],
    reason: warnings[kind] ? warnings[kind]!.replace(new RegExp(`^${kind}:\\s*`, 'i'), '') : null,
  }));
}

/** One alert per application and outcome: a retry that changes nothing sends nothing. */
export function daCancelFinanceKey(applicationId: string, items: DaCancelledInvoice[]): string {
  return `da_cancel_finance:${applicationId}:${items.map((i) => `${i.kind}=${i.cancelled ? 'cancelled' : 'kept'}`).join(',')}`;
}

export function daCancelFinanceSummary(items: DaCancelledInvoice[]): string {
  const done = items.filter((i) => i.cancelled).length;
  const kept = items.length - done;
  const n = (count: number) => `${count} invoice${count === 1 ? '' : 's'}`;
  if (!kept) return `${n(done)} cancelled in QuickBooks`;
  if (!done) return `${n(kept)} NOT cancelled, Finance to check`;
  return `${n(done)} cancelled, ${n(kept)} NOT cancelled, Finance to check`;
}

/** The {ITEMS} table. */
export function daCancelFinanceItemsHtml(items: DaCancelledInvoice[]): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;vertical-align:top;';
  const head = ['Invoice', 'Invoice number', 'QuickBooks ID', 'Result'].map((h) => `<th style="${cell}background:#f3f4f6;text-align:left;">${h}</th>`).join('');
  const rows = items.map((i) => `<tr>
    <td style="${cell}">${escapeHtml(DA_INVOICE_KIND_LABEL[i.kind])}</td>
    <td style="${cell}">${escapeHtml(i.docNumber || '(not recorded)')}</td>
    <td style="${cell}">${escapeHtml(i.id)}</td>
    <td style="${cell}${i.cancelled ? 'color:#047857;' : 'color:#b91c1c;font-weight:bold;'}">${i.cancelled ? 'Cancelled' : `Not cancelled: ${escapeHtml(i.reason || 'reason not recorded')}`}</td>
  </tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}
