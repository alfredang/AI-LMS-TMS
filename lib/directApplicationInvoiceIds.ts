import pool from './db';
import { ensureOrderIntakeSchema } from './orderIntake/orderIntakeSchema';
import { loadOrderIntakeSettings } from './orderIntake/orderIntakeSettings';
import { qboReadInvoice, qboSparseUpdateInvoice } from './services/qboInvoiceService';
import {
  DA_INVOICE_ID_SYNC_DAYS, DA_INVOICE_ID_SYNC_LIMIT, DA_INVOICE_ID_SYNC_MAX_ATTEMPTS,
  invoiceLinesWithClaimId, type DaInvoiceIdSyncResult,
} from './directApplicationInvoiceIdsRule';
import { notStoppedSql } from './sop/workflowStop';

/**
 * Adds the SkillsFuture Credit claim ID to a Direct Application's QuickBooks invoice when TPGateway
 * gives the claim after the invoice was issued. Rule: lib/directApplicationInvoiceIdsRule.ts.
 * Runs after every scheduled Fetch & Enrol Direct Applications run when the switch
 * (Order Enrolment Emails → `da_invoice_id_sync_enabled`) is on; never throws to the job.
 */
export interface DaInvoiceIdSyncSummary {
  enabled: boolean;
  dryRun: boolean;
  waiting: number;
  updated: number;
  unchanged: number;
  failed: number;
  items: { applicationId: string; invoiceId: string; docNumber: string | null; claimId: string; result: DaInvoiceIdSyncResult; detail?: string }[];
}

const QBO_APPS = ['app1', 'app2'] as const;

async function readInvoice(invoiceId: string) {
  let lastError: unknown = null;
  for (const app of QBO_APPS) {
    try {
      const inv = await qboReadInvoice(app, invoiceId);
      if (inv?.id && inv.syncToken) return { app, inv };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Invoice ${invoiceId} could not be read from QuickBooks${lastError instanceof Error ? `: ${lastError.message}` : ''}`);
}

export async function syncDaInvoiceClaimIds(options: { dryRun?: boolean; days?: number; limit?: number } = {}): Promise<DaInvoiceIdSyncSummary> {
  const dryRun = options.dryRun !== false;
  const days = Math.min(365, Math.max(1, Math.floor(Number(options.days) || DA_INVOICE_ID_SYNC_DAYS)));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(options.limit) || DA_INVOICE_ID_SYNC_LIMIT)));
  await ensureOrderIntakeSchema();
  const settings = await loadOrderIntakeSettings();
  const summary: DaInvoiceIdSyncSummary = { enabled: settings.daInvoiceIdSyncEnabled, dryRun, waiting: 0, updated: 0, unchanged: 0, failed: 0, items: [] };
  if (!settings.daInvoiceIdSyncEnabled && !dryRun) return summary;

  const rows = (await pool.query(
    `SELECT da.application_id, TRIM(da.invoice_id) AS invoice_id, da.invoice_doc_number,
            TRIM(da.skillsfuture_credit_claim_id) AS claim_id
       FROM da_application da
      WHERE da.invoice_id ~ '^\\s*[0-9]+\\s*$'
        AND NULLIF(TRIM(COALESCE(da.skillsfuture_credit_claim_id, '')), '') IS NOT NULL
        AND NULLIF(TRIM(COALESCE(da.application_id, '')), '') IS NOT NULL
        AND LOWER(COALESCE(da.application_status, '')) NOT LIKE '%cancel%'
        AND LOWER(COALESCE(da.application_status, '')) NOT LIKE '%withdraw%'
        AND da.created_at > NOW() - ($1::int * INTERVAL '1 day')
        AND ${await notStoppedSql(`'da:' || da.id::text`)}
        AND NOT EXISTS (
          SELECT 1 FROM da_invoice_id_sync s
           WHERE s.application_id = da.application_id AND s.claim_id = TRIM(da.skillsfuture_credit_claim_id)
             AND s.invoice_id = TRIM(da.invoice_id)
             AND (s.result IN ('updated', 'already', 'no_sfc_line') OR s.attempts >= $2))
      ORDER BY da.created_at DESC
      LIMIT $3`,
    [days, DA_INVOICE_ID_SYNC_MAX_ATTEMPTS, limit],
  )).rows as { application_id: string; invoice_id: string; invoice_doc_number: string | null; claim_id: string }[];
  summary.waiting = rows.length;

  for (const row of rows) {
    let result: DaInvoiceIdSyncResult = 'failed';
    let detail: string | undefined;
    try {
      const { app, inv } = await readInvoice(row.invoice_id);
      const plan = invoiceLinesWithClaimId(inv.raw?.Line, row.claim_id);
      if (plan.result !== 'updated') {
        result = plan.result;
      } else if (dryRun) {
        result = 'would_update';
      } else {
        await qboSparseUpdateInvoice(app, row.invoice_id, inv.syncToken!, { Line: plan.lines });
        result = 'updated';
      }
    } catch (error) {
      detail = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
    if (result === 'updated' || result === 'would_update') summary.updated += 1;
    else if (result === 'failed') summary.failed += 1;
    else summary.unchanged += 1;
    summary.items.push({ applicationId: row.application_id, invoiceId: row.invoice_id, docNumber: row.invoice_doc_number, claimId: row.claim_id, result, detail });
    if (dryRun) continue;
    await pool.query(
      `INSERT INTO da_invoice_id_sync (application_id, claim_id, invoice_id, result, detail, attempts, synced_at)
       VALUES ($1, $2, $3, $4, $5, 1, NOW())
       ON CONFLICT (application_id, claim_id, invoice_id) DO UPDATE
          SET result = EXCLUDED.result, detail = EXCLUDED.detail, attempts = da_invoice_id_sync.attempts + 1, synced_at = NOW()`,
      [row.application_id, row.claim_id, row.invoice_id, result, detail ?? null],
    );
  }
  return summary;
}
