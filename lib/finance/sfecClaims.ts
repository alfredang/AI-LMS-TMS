/**
 * Enhanced SFEC claims store. Rule: ./sfecClaimRule.ts. The tables are created on first use
 * (migrations do not run on deploy); twin: database/migrations/sfec_claim.sql.
 */
import pool from '../db';
import { ensureCompanyApplicationsTable } from '../companyApplicationsTable';
import type { SfecClaim, SfecClaimTrainee } from './sfecClaimRule';

export const SFEC_CLAIM_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS sfec_claim (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id TEXT NOT NULL UNIQUE,
  scheme TEXT NOT NULL DEFAULT 'Enhanced SFEC',
  course_run_id TEXT NOT NULL DEFAULT '',
  course_code TEXT NOT NULL DEFAULT '',
  course_title TEXT NOT NULL DEFAULT '',
  course_start_date DATE,
  course_end_date DATE,
  employer_name TEXT NOT NULL DEFAULT '',
  employer_uen TEXT NOT NULL DEFAULT '',
  offset_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  available_for_payout NUMERIC(10,2) NOT NULL DEFAULT 0,
  amount_disbursed NUMERIC(10,2) NOT NULL DEFAULT 0,
  claim_status TEXT NOT NULL DEFAULT 'Processing',
  lapse_date DATE,
  invoice_ref TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sfec_claim_run_idx ON sfec_claim (course_run_id);

CREATE TABLE IF NOT EXISTS sfec_claim_trainee (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sfec_claim_id UUID NOT NULL REFERENCES sfec_claim(id) ON DELETE CASCADE,
  enrolment_id TEXT NOT NULL,
  trainee_name TEXT NOT NULL DEFAULT '',
  trainee_nric TEXT NOT NULL DEFAULT '',
  claim_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  claim_status TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (sfec_claim_id, enrolment_id)
);
CREATE INDEX IF NOT EXISTS sfec_claim_trainee_enrolment_idx ON sfec_claim_trainee (enrolment_id);
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_id TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_doc_number TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_result JSONB;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS finance_emailed_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS company_emailed_at TIMESTAMPTZ;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_drive_file_id TEXT;
ALTER TABLE sfec_claim ADD COLUMN IF NOT EXISTS sfec_invoice_drive_web_view_link TEXT;`;

let ensured: Promise<void> | null = null;
export function ensureSfecClaimTables(): Promise<void> {
  if (!ensured) ensured = ensureCompanyApplicationsTable().then(() => pool.query(SFEC_CLAIM_SCHEMA_SQL)).then(() => undefined).catch((e) => { ensured = null; throw e; });
  return ensured;
}

export interface StoredSfecClaim extends SfecClaim {
  id: string;
  scheme: string;
  /** The Enhanced SFEC invoice in QuickBooks, once made. */
  sfecInvoiceId: string | null;
  sfecInvoiceDocNumber: string | null;
  sfecInvoiceAt: string | null;
  /** The Enhanced SFEC invoice's PDF in the Drive invoices folder, once saved. */
  sfecInvoiceDriveFileId: string | null;
  sfecInvoiceDriveWebViewLink: string | null;
  financeEmailedAt: string | null;
  companyEmailedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

const CLAIM_SELECT = `SELECT c.id, c.claim_id, c.scheme, c.course_run_id, c.course_code, c.course_title,
    to_char(c.course_start_date, 'YYYY-MM-DD') AS course_start_date, to_char(c.course_end_date, 'YYYY-MM-DD') AS course_end_date,
    c.employer_name, c.employer_uen, c.offset_amount, c.available_for_payout, c.amount_disbursed, c.claim_status,
    to_char(c.lapse_date, 'YYYY-MM-DD') AS lapse_date, c.invoice_ref, c.notes, c.sfec_invoice_id, c.sfec_invoice_doc_number, c.sfec_invoice_at, c.sfec_invoice_drive_file_id, c.sfec_invoice_drive_web_view_link, c.finance_emailed_at, c.company_emailed_at, c.created_by, c.updated_by, c.created_at, c.updated_at,
    COALESCE((SELECT json_agg(json_build_object(
        'enrolmentId', t.enrolment_id, 'traineeName', t.trainee_name, 'traineeNric', t.trainee_nric,
        'claimAmount', t.claim_amount, 'claimStatus', t.claim_status, 'reason', t.reason) ORDER BY t.position, t.created_at)
      FROM sfec_claim_trainee t WHERE t.sfec_claim_id = c.id), '[]'::json) AS trainees
  FROM sfec_claim c`;

function toClaim(r: any): StoredSfecClaim {
  return {
    id: r.id, claimId: r.claim_id, scheme: r.scheme, courseRunId: r.course_run_id, courseCode: r.course_code, courseTitle: r.course_title,
    courseStartDate: r.course_start_date, courseEndDate: r.course_end_date, employerName: r.employer_name, employerUen: r.employer_uen,
    offsetAmount: Number(r.offset_amount), availableForPayout: Number(r.available_for_payout), amountDisbursed: Number(r.amount_disbursed),
    claimStatus: r.claim_status, lapseDate: r.lapse_date, invoiceRef: r.invoice_ref, notes: r.notes,
    sfecInvoiceId: r.sfec_invoice_id || null, sfecInvoiceDocNumber: r.sfec_invoice_doc_number || null, sfecInvoiceAt: r.sfec_invoice_at || null,
    sfecInvoiceDriveFileId: r.sfec_invoice_drive_file_id || null, sfecInvoiceDriveWebViewLink: r.sfec_invoice_drive_web_view_link || null,
    financeEmailedAt: r.finance_emailed_at || null, companyEmailedAt: r.company_emailed_at || null,
    createdBy: r.created_by, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at,
    trainees: (r.trainees || []).map((t: any): SfecClaimTrainee => ({ ...t, claimAmount: Number(t.claimAmount) })),
  };
}

export async function listSfecClaims(): Promise<StoredSfecClaim[]> {
  await ensureSfecClaimTables();
  const { rows } = await pool.query(`${CLAIM_SELECT} ORDER BY c.claim_id DESC`);
  return rows.map(toClaim);
}

/**
 * Add a claim, or update the one with the same claim ID. The trainee list is saved as given.
 * `mode: 'create'` refuses an existing claim ID, so a new claim never silently overwrites one.
 */
export async function saveSfecClaim(claim: SfecClaim, by: string | null, mode: 'create' | 'update'): Promise<StoredSfecClaim | { error: string }> {
  await ensureSfecClaimTables();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(`SELECT id FROM sfec_claim WHERE claim_id = $1 FOR UPDATE`, [claim.claimId]);
    if (mode === 'create' && existing.rowCount) {
      await client.query('ROLLBACK');
      return { error: `${claim.claimId} is already recorded. Open it from the list to change it.` };
    }
    if (mode === 'update' && !existing.rowCount) {
      await client.query('ROLLBACK');
      return { error: `${claim.claimId} was not found.` };
    }
    const values = [claim.claimId, claim.courseRunId, claim.courseCode, claim.courseTitle, claim.courseStartDate, claim.courseEndDate,
      claim.employerName, claim.employerUen, claim.offsetAmount, claim.availableForPayout, claim.amountDisbursed, claim.claimStatus,
      claim.lapseDate, claim.invoiceRef, claim.notes, by];
    const saved = existing.rowCount
      ? await client.query(
        `UPDATE sfec_claim SET course_run_id = $2, course_code = $3, course_title = $4, course_start_date = $5, course_end_date = $6,
           employer_name = $7, employer_uen = $8, offset_amount = $9, available_for_payout = $10, amount_disbursed = $11, claim_status = $12,
           lapse_date = $13, invoice_ref = $14, notes = $15, updated_by = $16, updated_at = NOW()
         WHERE claim_id = $1 RETURNING id`, values)
      : await client.query(
        `INSERT INTO sfec_claim (claim_id, course_run_id, course_code, course_title, course_start_date, course_end_date,
           employer_name, employer_uen, offset_amount, available_for_payout, amount_disbursed, claim_status, lapse_date, invoice_ref, notes,
           created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16) RETURNING id`, values);
    const id = saved.rows[0].id;
    await client.query(`DELETE FROM sfec_claim_trainee WHERE sfec_claim_id = $1 AND NOT (enrolment_id = ANY($2::text[]))`,
      [id, claim.trainees.map((t) => t.enrolmentId)]);
    for (let i = 0; i < claim.trainees.length; i++) {
      const t = claim.trainees[i];
      await client.query(
        `INSERT INTO sfec_claim_trainee (sfec_claim_id, enrolment_id, trainee_name, trainee_nric, claim_amount, claim_status, reason, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (sfec_claim_id, enrolment_id) DO UPDATE SET trainee_name = EXCLUDED.trainee_name, trainee_nric = EXCLUDED.trainee_nric,
           claim_amount = EXCLUDED.claim_amount, claim_status = EXCLUDED.claim_status, reason = EXCLUDED.reason, position = EXCLUDED.position`,
        [id, t.enrolmentId, t.traineeName, t.traineeNric, t.claimAmount, t.claimStatus, t.reason, i]);
    }
    // A company application carries the same two fields as a personal one (user rule, 2026-12-17):
    // skillsfuture_credit = the offset amount, skillsfuture_credit_claim_id = the SFC or SFEC claim ID.
    await client.query(
      `UPDATE public.company_application SET skillsfuture_credit = NULL, skillsfuture_credit_claim_id = NULL, updated_at = now()
        WHERE skillsfuture_credit_claim_id = $1 AND NOT (upper(trim(COALESCE(enrolment_id, ''))) = ANY($2::text[]))`,
      [claim.claimId, claim.trainees.map((t) => t.enrolmentId)]);
    for (const t of claim.trainees) {
      await client.query(
        `UPDATE public.company_application SET skillsfuture_credit = $1, skillsfuture_credit_claim_id = $2, updated_at = now()
          WHERE upper(trim(COALESCE(enrolment_id, ''))) = $3 AND ca_cancelled_at IS NULL`,
        [t.claimAmount, claim.claimId, t.enrolmentId]);
    }
    await client.query('COMMIT');
    const { rows } = await pool.query(`${CLAIM_SELECT} WHERE c.id = $1`, [id]);
    return toClaim(rows[0]);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { client.release(); }
}

export interface SfecEnrolmentLookup {
  enrolmentId: string;
  traineeName: string;
  traineeNric: string;
  courseRunId: string;
  courseCode: string;
  courseTitle: string;
  courseStartDate: string | null;
  courseEndDate: string | null;
  employerName: string;
  employerUen: string;
  sponsorshipType: string;
  /** SFEC claim IDs that already list this enrolment. */
  onClaims: string[];
}

/** The learner, course run and employer of an SSG enrolment, to fill the claim form. Null when the enrolment is not in the TMS. */
export async function lookupSfecEnrolment(enrolmentId: string): Promise<SfecEnrolmentLookup | null> {
  await ensureSfecClaimTables();
  const { rows } = await pool.query(
    `SELECT e.enrolment_id, e.trainee_name, e.trainee_nric, e.course_run_id, e.course_reference, e.course_title, e.sponsorship_type,
            e.raw_data->'course'->'run'->>'startDate' AS start_date, e.raw_data->'course'->'run'->>'endDate' AS end_date,
            e.raw_data->'trainee'->'employer'->>'name' AS employer_name, e.raw_data->'trainee'->'employer'->>'uen' AS employer_uen,
            ARRAY(SELECT c.claim_id FROM sfec_claim_trainee t JOIN sfec_claim c ON c.id = t.sfec_claim_id
                   WHERE t.enrolment_id = e.enrolment_id ORDER BY c.claim_id) AS on_claims
       FROM ssg_enrolments e WHERE upper(e.enrolment_id) = upper($1) LIMIT 1`, [enrolmentId]);
  const r = rows[0];
  if (!r) return null;
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  return {
    enrolmentId: r.enrolment_id, traineeName: r.trainee_name || '', traineeNric: r.trainee_nric || '',
    courseRunId: r.course_run_id || '', courseCode: r.course_reference || '', courseTitle: r.course_title || '',
    courseStartDate: day(r.start_date), courseEndDate: day(r.end_date),
    employerName: r.employer_name || '', employerUen: r.employer_uen || '', sponsorshipType: r.sponsorship_type || '',
    onClaims: r.on_claims || [],
  };
}

export async function getSfecClaim(claimId: string): Promise<StoredSfecClaim | null> {
  await ensureSfecClaimTables();
  const { rows } = await pool.query(`${CLAIM_SELECT} WHERE c.claim_id = $1`, [String(claimId || '').trim().toUpperCase()]);
  return rows[0] ? toClaim(rows[0]) : null;
}

/** Where the Enhanced SFEC invoice PDF is kept in Drive. */
export async function recordSfecInvoiceDrive(claimId: string, drive: { fileId: string; webViewLink: string }): Promise<void> {
  await pool.query(
    `UPDATE sfec_claim SET sfec_invoice_drive_file_id = $2, sfec_invoice_drive_web_view_link = $3, updated_at = NOW() WHERE claim_id = $1`,
    [claimId, drive.fileId, drive.webViewLink]);
}

export async function recordSfecInvoice(claimId: string, invoice: { invoiceId: string; docNumber: string }, result: unknown): Promise<void> {
  await pool.query(
    `UPDATE sfec_claim SET sfec_invoice_id = $2, sfec_invoice_doc_number = $3, sfec_invoice_at = COALESCE(sfec_invoice_at, NOW()),
            sfec_invoice_result = $4::jsonb, updated_at = NOW() WHERE claim_id = $1`,
    [claimId, invoice.invoiceId, invoice.docNumber, JSON.stringify(result ?? null)]);
}
