/**
 * Keeps the numbers of a Direct Application's grant and SkillsFuture Credit invoices in the TMS
 * (rule: directApplicationInvoiceNumbersRule.ts). The flow saves a number when it makes the invoice
 * (saveDaInvoiceNumber); syncDaInvoiceNumbers, after every scheduled Direct Application run, reads from
 * QuickBooks the numbers of invoices the TMS holds only by id (made by Finance's SkillsFuture claim
 * import, or before 2026-12-21). Reads QuickBooks only: no invoice is changed.
 */
import pool from './db';
import { ensureColumns } from './dbSchemaGuard';
import { qboQuery } from './services/qboInvoiceService';
import {
  DA_INVOICE_COLUMNS, DaInvoiceKind, invoiceIdBatches, invoiceNumberQuery, invoiceNumbersOf,
} from './directApplicationInvoiceNumbersRule';

let columnsReady: Promise<unknown> | null = null;
const ensureNumberColumns = () => (columnsReady ??= ensureColumns(pool, 'da_application', {
  grant_invoice_doc_number: 'text', sfc_invoice_doc_number: 'text',
}).catch((e) => { columnsReady = null; throw e; }));

/** The grant invoice number on the learner's billing row, where Finance's All Course Runs reads it. */
async function grantNumberToBillingRow(enrolmentId: string | null | undefined, docNumber: string): Promise<void> {
  const enr = String(enrolmentId || '').trim().toUpperCase();
  if (!enr) return;
  await pool.query(
    `UPDATE public.invoice_jobs SET grn_doc_number = $2, updated_at = now()
      WHERE UPPER(TRIM(enrolment_id)) = $1 AND COALESCE(TRIM(grn_doc_number), '') = ''`, [enr, docNumber]);
}

export async function saveDaInvoiceNumber(input: {
  applicationRowId: string; enrolmentId?: string | null; kind: DaInvoiceKind; docNumber?: string | null;
}): Promise<void> {
  const doc = String(input.docNumber || '').trim();
  if (!doc) return;
  await ensureNumberColumns();
  await pool.query(`UPDATE public.da_application SET ${DA_INVOICE_COLUMNS[input.kind].docNumber} = $2, updated_at = NOW() WHERE id = $1`,
    [input.applicationRowId, doc]);
  if (input.kind === 'grant') await grantNumberToBillingRow(input.enrolmentId, doc);
}

export interface DaInvoiceNumberSync { dryRun: boolean; missing: number; found: number; saved: number; notInQuickBooks: string[]; error?: string }

export async function syncDaInvoiceNumbers(options: { dryRun: boolean; limit?: number }): Promise<DaInvoiceNumberSync> {
  const report: DaInvoiceNumberSync = { dryRun: options.dryRun, missing: 0, found: 0, saved: 0, notInQuickBooks: [] };
  await ensureNumberColumns();
  const limit = Math.min(Math.max(Number(options.limit) || 400, 1), 2000);
  const rows = (await pool.query<{ id: string; enrolment_id: string | null; kind: DaInvoiceKind; invoice_id: string }>(
    `SELECT id::text, enrolment_id, 'grant' AS kind, TRIM(grant_invoice_id) AS invoice_id FROM public.da_application
      WHERE NULLIF(TRIM(grant_invoice_id), '') IS NOT NULL AND NULLIF(TRIM(grant_invoice_doc_number), '') IS NULL
     UNION ALL
     SELECT id::text, enrolment_id, 'sfc', TRIM(sfc_invoice_id) FROM public.da_application
      WHERE NULLIF(TRIM(sfc_invoice_id), '') IS NOT NULL AND NULLIF(TRIM(sfc_invoice_doc_number), '') IS NULL
     ORDER BY 1 DESC LIMIT $1`, [limit])).rows;
  report.missing = rows.length;
  try {
    for (const batch of invoiceIdBatches(rows.map((r) => r.invoice_id))) {
      const numbers = invoiceNumbersOf(await qboQuery(undefined, invoiceNumberQuery(batch)));
      for (const id of batch) if (!numbers.has(id)) report.notInQuickBooks.push(id);
      for (const row of rows.filter((r) => numbers.has(r.invoice_id) && batch.includes(r.invoice_id))) {
        report.found++;
        if (options.dryRun) continue;
        await saveDaInvoiceNumber({ applicationRowId: row.id, enrolmentId: row.enrolment_id, kind: row.kind, docNumber: numbers.get(row.invoice_id) });
        report.saved++;
      }
    }
  } catch (e) {
    report.error = e instanceof Error ? e.message : String(e);
  }
  // A grant invoice number already on the application but not yet on the billing row.
  if (!options.dryRun) {
    await pool.query(
      `UPDATE public.invoice_jobs ij SET grn_doc_number = TRIM(da.grant_invoice_doc_number), updated_at = now()
         FROM public.da_application da
        WHERE NULLIF(TRIM(da.grant_invoice_doc_number), '') IS NOT NULL AND NULLIF(TRIM(da.enrolment_id), '') IS NOT NULL
          AND UPPER(TRIM(ij.enrolment_id)) = UPPER(TRIM(da.enrolment_id)) AND COALESCE(TRIM(ij.grn_doc_number), '') = ''`)
      .catch((e) => { report.error = report.error || (e instanceof Error ? e.message : String(e)); });
  }
  return report;
}
