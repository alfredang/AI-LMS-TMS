import pool from '@/lib/db';
import { createDirectApplicationSfcInvoice } from '@/lib/quickbooks/createDirectApplicationSfcInvoice';
import {
  newSfcLookupCache,
  findSfcCaInvoiceForEnrolment,
  findClaimReceipts,
  describeReceipt,
} from './sfcClaimLookup';

/** Same DD-MM-YYYY / YYYYMMDD -> YYYY-MM-DD normalization used in sfcImportStage1.ts. */
const RUN_START_NORM_SQL = `(
  CASE
    WHEN (se.raw_data->'course'->'run'->>'startDate') ~ '^[0-9]{8}$' THEN
      substr((se.raw_data->'course'->'run'->>'startDate'), 1, 4) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 5, 2) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 7, 2)
    WHEN (se.raw_data->'course'->'run'->>'startDate') ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN
      substr((se.raw_data->'course'->'run'->>'startDate'), 7, 4) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 4, 2) || '-' ||
      substr((se.raw_data->'course'->'run'->>'startDate'), 1, 2)
    ELSE NULLIF(trim(se.raw_data->'course'->'run'->>'startDate'), '')
  END
)`;

function qbApps(): string[] {
  const appOverride = (process.env.QBO_GRANT_IMPORT_APP || 'app1').trim() || 'app1';
  return appOverride === 'app2' ? ['app2', 'app1'] : ['app1', 'app2'];
}

/**
 * Shared by the single-row and bulk "Generate SFC Invoice" routes — creates the DA claim's
 * supplemental SFC-CA invoice (never the main Customer/TC invoice) and links it into both
 * da_application and this batch's row.
 *
 * Duplicate guard (02/12/2026, Zhan Qiuyun): before creating anything it re-checks QuickBooks —
 *  - an SFC-CA for this enrolment numbered with ANY of its application ids already exists
 *    -> link that one instead of creating a second;
 *  - TPG's money for this claim is already recorded on one of the learner's invoices
 *    (payout id or claim id as reference) -> refuse, nothing is created.
 */
export async function generateSfcInvoiceForRow(input: {
  batchId: number;
  rowId: number;
  enrolmentId: string;
  claimId: string;
  applicationId: string;
  mainInvoiceDocNumber: string | null;
  fallbackAmount: number;
}): Promise<{ qboInvoiceId: string; qboDocNumber: string | null }> {
  const trimmedEnrolmentId = String(input.enrolmentId || '').trim();
  const trimmedClaimId = String(input.claimId || '').trim();
  const trimmedApplicationId = String(input.applicationId || '').trim();
  if (!trimmedEnrolmentId || !trimmedClaimId || !trimmedApplicationId) {
    throw new Error('enrolmentId, claimId and applicationId are required');
  }

  const rowRes = await pool.query(
    `SELECT sr.payout_request_id, sr.claim_amount::float AS claim_amount, sr.individual_nric,
            sr.course_reference_number,
            NULLIF(TRIM(se.raw_data->'course'->'run'->>'id'), '') AS course_run_id,
            ${RUN_START_NORM_SQL} AS course_start_date_iso
       FROM public.sfc_import_rows sr
       LEFT JOIN public.ssg_enrolments se
         ON LOWER(TRIM(COALESCE(se.enrolment_id,''))) = LOWER(TRIM(COALESCE(sr.matched_enrolment_id,'')))
      WHERE sr.id = $1::int AND sr.batch_id = $2::int
      LIMIT 1`,
    [input.rowId, input.batchId]
  );
  const row = rowRes.rows[0] as
    | { payout_request_id: string | null; claim_amount: number | null; individual_nric: string | null;
        course_reference_number: string | null; course_run_id: string | null; course_start_date_iso: string | null }
    | undefined;
  if (!row) throw new Error(`SFC import row ${input.rowId} not found in batch ${input.batchId}`);

  const apps = qbApps();
  const cache = newSfcLookupCache();

  const existing = await findSfcCaInvoiceForEnrolment({
    apps,
    enrolmentId: trimmedEnrolmentId,
    primaryApplicationId: trimmedApplicationId,
    claimId: trimmedClaimId,
    nric: row.individual_nric,
    courseRef: row.course_reference_number,
    cache,
  });
  if (existing.ambiguous.length > 0) {
    throw new Error(
      `Not created: QuickBooks already has more than one SFC-CA invoice for ${trimmedEnrolmentId} (${existing.ambiguous.map((h) => h.docNumber).join(', ')}) — check for a duplicate first`
    );
  }
  if (existing.hit) {
    const hit = existing.hit;
    await pool.query(
      `UPDATE public.da_application SET sfc_invoice_id = $2::varchar
       WHERE LOWER(TRIM(COALESCE(enrolment_id,''))) = LOWER(TRIM($1::text))`,
      [trimmedEnrolmentId, hit.id]
    );
    await pool.query(
      `UPDATE public.sfc_import_rows SET
         da_sfc_invoice_id = $2::varchar,
         matched_qbo_invoice_id = $2::varchar,
         matched_qbo_doc_number = $3::varchar,
         matched_qbo_invoice_balance = $5::numeric,
         match_status = CASE WHEN $5::numeric > 0 THEN 'ready' ELSE 'already_applied' END,
         validation_errors = $6::jsonb,
         apply_status = NULL,
         apply_error = NULL
       WHERE id = $1::int AND batch_id = $4::int`,
      [
        input.rowId, hit.id, hit.docNumber, input.batchId, hit.balance,
        JSON.stringify([`Not created — this enrolment already has ${hit.docNumber} in QuickBooks (balance $${hit.balance.toFixed(2)}); linked to it instead`]),
      ]
    );
    return { qboInvoiceId: hit.id, qboDocNumber: hit.docNumber };
  }

  const claimAmount = Number(row.claim_amount) || Number(input.fallbackAmount) || 0;
  const receipts = await findClaimReceipts({
    apps,
    payoutRequestId: row.payout_request_id,
    claimId: trimmedClaimId,
    claimAmount,
    enrolmentId: trimmedEnrolmentId,
    primaryApplicationId: trimmedApplicationId,
    nric: row.individual_nric,
    courseRef: row.course_reference_number,
    courseStartDateIso: row.course_start_date_iso,
    courseRunId: row.course_run_id,
    cache,
  });
  if (receipts.length > 0) {
    throw new Error(
      `Not created: this claim is already received on ${receipts.map((r) => describeReceipt(r, claimAmount)).join('; ')}`
    );
  }

  const created = await createDirectApplicationSfcInvoice({
    enrolmentId: trimmedEnrolmentId,
    mainInvoiceDocNumber: input.mainInvoiceDocNumber ? String(input.mainInvoiceDocNumber).trim() : null,
    sfcClaimId: trimmedClaimId,
    applicationId: trimmedApplicationId,
    fallbackAmount: Number(input.fallbackAmount) || 0,
  });
  if (!created?.invoiceId) {
    throw new Error('Failed to create the SFC-CA invoice in QuickBooks');
  }

  await pool.query(
    `UPDATE public.da_application SET sfc_invoice_id = $2::varchar
     WHERE LOWER(TRIM(COALESCE(enrolment_id,''))) = LOWER(TRIM($1::text))`,
    [trimmedEnrolmentId, created.invoiceId]
  );
  await pool.query(
    `UPDATE public.sfc_import_rows SET
       da_sfc_invoice_id = $2::varchar,
       matched_qbo_invoice_id = $2::varchar,
       matched_qbo_doc_number = $3::varchar,
       match_status = 'ready',
       apply_status = NULL,
       apply_error = NULL
     WHERE id = $1::int AND batch_id = $4::int`,
    [input.rowId, created.invoiceId, created.docNumber ?? null, input.batchId]
  );

  return { qboInvoiceId: created.invoiceId, qboDocNumber: created.docNumber ?? null };
}
