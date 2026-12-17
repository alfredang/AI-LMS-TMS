import { createHmac, timingSafeEqual } from 'crypto';
import pool from '../db';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { isIbfCourseType } from '../forms/ibfFormRule';
import { fetchProformaEstimatePdf, upsertProformaEstimate } from './proformaEstimate';
import { proformaNumber, type ProformaAmounts } from './proformaRule';

/**
 * The Proforma Invoice Subflow's service (rule: ./proformaRule.ts). The SWDA / IBF Personal form is the only
 * caller (source personal_form, one per learner and class; user rule 2026-12-18: the proforma is only for the
 * SkillsFuture Credit claim, so no job, enrolment or Finance button makes one). The proforma is a QuickBooks
 * Estimate (./proformaEstimate.ts); QuickBooks' PDF of it is kept in `proforma_invoice` and opened by a signed
 * link (/api/public/proforma/<id>?k=…), shown on the form, in the staff form email and on Billing History.
 * Rows with source 'enrolment' are older enrolment proformas, still listed on Billing History.
 */

/** Twin of database/migrations/proforma_invoice.sql: change both together. */
const PROFORMA_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS proforma_invoice (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proforma_no          TEXT NOT NULL UNIQUE,
  source               TEXT NOT NULL,             -- personal_form | enrolment
  course_run_uuid      UUID,
  enrollment_id        UUID,
  user_id              UUID,
  learner_name         TEXT,
  learner_email        TEXT,
  nric                 TEXT,
  course_code          TEXT,
  course_title         TEXT,
  course_run_id        TEXT,
  fee                  NUMERIC(12,2),
  grant_amount         NUMERIC(12,2),
  gst                  NUMERIC(12,2),
  net_fee              NUMERIC(12,2),
  funding_level        TEXT,
  pdf                  BYTEA,
  sfc_claim_id         TEXT,
  sfc_claim_status     TEXT,
  sfc_claim_amount     NUMERIC(12,2),
  sfc_claim_verified   BOOLEAN,
  sfc_claim_note       TEXT,
  sfc_claim_checked_at TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_proforma_form_learner
  ON proforma_invoice (course_run_uuid, nric) WHERE source = 'personal_form';
CREATE UNIQUE INDEX IF NOT EXISTS uq_proforma_enrolment
  ON proforma_invoice (enrollment_id) WHERE source = 'enrolment';
CREATE INDEX IF NOT EXISTS idx_proforma_user ON proforma_invoice (user_id);
CREATE INDEX IF NOT EXISTS idx_proforma_email ON proforma_invoice (lower(learner_email));
ALTER TABLE proforma_invoice ADD COLUMN IF NOT EXISTS qbo_estimate_id TEXT;
ALTER TABLE proforma_invoice ADD COLUMN IF NOT EXISTS qbo_synced_at TIMESTAMPTZ;`;

let ensured: Promise<void> | null = null;
export function ensureProformaInvoiceTable(): Promise<void> {
  if (!ensured) ensured = pool.query(PROFORMA_TABLE_SQL).then(() => undefined).catch((e) => { ensured = null; throw e; });
  return ensured;
}

/** The server secret proforma links are signed with (the same chain as the calendar feed). */
function proformaSecret(): string {
  const key = process.env.JWT_SECRET || process.env.AI_OAUTH_ENCRYPTION_KEY || process.env.SCHEDULER_SECRET
    || process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!key) throw new Error('No server secret for proforma links (JWT_SECRET)');
  return key;
}
export function proformaSignature(id: string): string {
  return createHmac('sha256', proformaSecret()).update(`proforma.${id.toLowerCase()}`).digest('base64url').slice(0, 32);
}
export function proformaSignatureValid(id: unknown, sig: unknown): boolean {
  if (typeof id !== 'string' || typeof sig !== 'string' || !sig) return false;
  const want = Buffer.from(proformaSignature(id));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
/** The PDF's link: absolute when the site URL is set (emails), else relative (pages). */
export function proformaLink(id: string): string {
  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  return `${site}/api/public/proforma/${id}?k=${proformaSignature(id)}`;
}

interface ClassFacts {
  run_uuid: string; course_run_id: string | null; start_date: string | null; end_date: string | null;
  title: string; course_code: string | null; course_type: string | null;
  course_fees_exclude_gst: string | null; tax_percent: string | null; after_normal_funding: string | null; after_mces_funding: string | null;
}

async function classFacts(runUuid: string): Promise<ClassFacts | null> {
  const r = await pool.query(
    `SELECT cr.id::text AS run_uuid, cr.course_run_id::text, cr.start_date::date::text AS start_date, cr.end_date::date::text AS end_date,
            c.title, ${currentCourseCodeSql('c')} AS course_code, c.course_type::text AS course_type,
            c.course_fees_exclude_gst::text, c.tax_percent::text, c.after_normal_funding::text, c.after_mces_funding::text
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1`,
    [runUuid]
  );
  return r.rows[0] ?? null;
}

/** The tenant's GST rate (Company Settings), used when the course has none. */
async function tenantGstRate(): Promise<string | null> {
  const r = await pool.query(`SELECT gst_rate::text FROM training_provider WHERE uen IS NOT NULL LIMIT 1`);
  return r.rows[0]?.gst_rate ?? null;
}

export interface ProformaLearner {
  name: string;
  email: string | null;
  nric: string | null;
  nationality?: string | null;
  dateOfBirth?: string | null;
}

export interface CreatedProforma {
  id: string;
  number: string;
  url: string;
  amounts: ProformaAmounts;
  courseCode: string | null;
  /** The QuickBooks Estimate the proforma is. */
  estimateId: string;
}

/** Serialise the QuickBooks step per learner and class (a Postgres advisory lock; waits up to 60 s). */
async function withProformaLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const key = `proforma:${lockKey}`;
  let held = false;
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if ((await client.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS ok`, [key])).rows[0]?.ok) { held = true; break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!held) throw new Error('This proforma is being made already. Try again in a moment.');
    return await fn();
  } finally {
    if (held) await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [key]).catch(() => {});
    client.release();
  }
}

/**
 * Make (or remake) the learner's proforma from the SWDA / IBF Personal Form, the only place a proforma is made
 * (user rule, 2026-12-18: "When learner enter the details on the SWDA and IBF personal form, then this is the
 * only time to trigger the proforma invoice"). One per learner and class: a second call updates the same
 * QuickBooks Estimate and keeps the number.
 */
export async function createProforma(opts: { courseRunUuid: string; learner: ProformaLearner }): Promise<CreatedProforma> {
  await ensureProformaInvoiceTable();
  const facts = await classFacts(opts.courseRunUuid);
  if (!facts) throw new Error('Class not found for the proforma');
  const nric = opts.learner.nric ? opts.learner.nric.trim().toUpperCase() : null;
  const email = opts.learner.email ? opts.learner.email.trim().toLowerCase() : null;
  const tenantRate = await tenantGstRate();

  // One proforma at a time per learner and class, so two quick presses on the form never make two Estimates.
  return withProformaLock(`form:${facts.run_uuid}:${nric}`, async () => {
    const existing = await pool.query(
      `SELECT id::text, proforma_no, qbo_estimate_id FROM proforma_invoice WHERE source = 'personal_form' AND course_run_uuid = $1 AND nric = $2`,
      [facts.run_uuid, nric]
    );
    const id: string = existing.rows[0]?.id ?? (await pool.query(`SELECT gen_random_uuid()::text AS id`)).rows[0].id;
    const number: string = existing.rows[0]?.proforma_no ?? proformaNumber(id);

    // The QuickBooks Estimate function works out the fee and makes the Estimate and its PDF.
    const made = await upsertProformaEstimate({
      number, proformaId: id, existingEstimateId: existing.rows[0]?.qbo_estimate_id ?? null,
      learner: { name: opts.learner.name, email, nric, nationality: opts.learner.nationality, dateOfBirth: opts.learner.dateOfBirth },
      course: {
        title: facts.title, code: facts.course_code, runId: facts.course_run_id, startDate: facts.start_date, endDate: facts.end_date,
        ibf: isIbfCourseType(facts.course_type),
      },
      fee: {
        feeExGst: facts.course_fees_exclude_gst, taxPercent: facts.tax_percent, tenantGstRate: tenantRate,
        afterNormal: facts.after_normal_funding, afterMces: facts.after_mces_funding,
      },
    });
    const a = made.amounts;

    await pool.query(
      `INSERT INTO proforma_invoice
         (id, proforma_no, source, course_run_uuid, learner_name, learner_email, nric, course_code, course_title, course_run_id,
          fee, grant_amount, gst, net_fee, funding_level, pdf, qbo_estimate_id, qbo_synced_at)
       VALUES ($1::uuid, $2, 'personal_form', $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW())
       ON CONFLICT (id) DO UPDATE SET
         learner_name = EXCLUDED.learner_name, learner_email = EXCLUDED.learner_email, course_code = EXCLUDED.course_code,
         course_title = EXCLUDED.course_title, course_run_id = EXCLUDED.course_run_id, fee = EXCLUDED.fee,
         grant_amount = EXCLUDED.grant_amount, gst = EXCLUDED.gst, net_fee = EXCLUDED.net_fee, funding_level = EXCLUDED.funding_level,
         pdf = EXCLUDED.pdf, qbo_estimate_id = EXCLUDED.qbo_estimate_id, qbo_synced_at = NOW(), updated_at = NOW()`,
      [
        id, number, facts.run_uuid, opts.learner.name, email, nric, facts.course_code, facts.title, facts.course_run_id,
        a.fee, a.grant, a.gst, a.netFee, a.level, made.pdf, made.estimate.id,
      ]
    );
    return { id, number, url: proformaLink(id), amounts: a, courseCode: facts.course_code, estimateId: made.estimate.id };
  });
}

/** The form's proforma of a learner on a class, with the claim recorded on it. */
export async function formProformaFor(courseRunUuid: string, nric: string) {
  await ensureProformaInvoiceTable();
  const r = await pool.query(
    `SELECT id::text, proforma_no, net_fee::float8 AS net_fee, course_code, sfc_claim_id, sfc_claim_status,
            sfc_claim_amount::float8 AS sfc_claim_amount, sfc_claim_verified
       FROM proforma_invoice WHERE source = 'personal_form' AND course_run_uuid = $1 AND nric = $2`,
    [courseRunUuid, String(nric || '').trim().toUpperCase()]
  );
  return r.rows[0] ?? null;
}

/** Record the learner's SkillsFuture Credit claim (checked with SSG, or unverified when SSG could not answer). */
export async function recordProformaClaim(id: string, claim: {
  claimId: string; status: string | null; amount: number | null; verified: boolean; note: string | null;
}): Promise<void> {
  await pool.query(
    `UPDATE proforma_invoice SET sfc_claim_id = $2, sfc_claim_status = $3, sfc_claim_amount = $4, sfc_claim_verified = $5,
            sfc_claim_note = $6, sfc_claim_checked_at = NOW(), updated_at = NOW()
      WHERE id = $1::uuid`,
    [id, claim.claimId, claim.status, claim.amount, claim.verified, claim.note]
  );
}

/** Tie a form proforma to the learner's account once the form has registered them. */
export async function linkProformaToUser(courseRunUuid: string, nric: string, userId: string): Promise<void> {
  await ensureProformaInvoiceTable();
  await pool.query(
    `UPDATE proforma_invoice SET user_id = $3::uuid, updated_at = NOW()
      WHERE source = 'personal_form' AND course_run_uuid = $1::uuid AND nric = $2 AND user_id IS DISTINCT FROM $3::uuid`,
    [courseRunUuid, String(nric || '').trim().toUpperCase(), userId]
  );
}

/** QuickBooks' PDF of the proforma: the stored copy, else read again from the Estimate and kept. */
export async function readProformaPdf(id: string): Promise<{ number: string; pdf: Buffer } | null> {
  await ensureProformaInvoiceTable();
  const r = await pool.query(`SELECT proforma_no, pdf, qbo_estimate_id FROM proforma_invoice WHERE id = $1::uuid`, [id]);
  const row = r.rows[0];
  if (!row) return null;
  if (row.pdf) return { number: row.proforma_no, pdf: row.pdf };
  if (!row.qbo_estimate_id) return null;
  const pdf = await fetchProformaEstimatePdf(row.qbo_estimate_id);
  await pool.query(`UPDATE proforma_invoice SET pdf = $2, qbo_synced_at = NOW() WHERE id = $1::uuid`, [id, pdf]);
  return { number: row.proforma_no, pdf };
}

/** Every proforma of a learner (the Proforma History on Billing History): by account, else by any of their emails. */
export async function proformasForUser(userId: string) {
  await ensureProformaInvoiceTable();
  const r = await pool.query(
    `SELECT p.id::text, p.proforma_no, p.course_title, p.course_code, p.course_run_id, p.net_fee::float8 AS net_fee,
            p.sfc_claim_id, p.created_at, p.enrollment_id::text
       FROM proforma_invoice p
       JOIN app_user u ON u.id = $1::uuid
      WHERE p.user_id = u.id
         OR (p.user_id IS NULL AND p.learner_email IS NOT NULL AND (
               lower(p.learner_email) = lower(u.email::text)
            OR lower(p.learner_email) = lower(COALESCE(u.secondary_email::text, ''))
            OR lower(p.learner_email) = ANY (SELECT lower(x) FROM unnest(COALESCE(u.additional_emails, ARRAY[]::text[])) x)))
      ORDER BY p.created_at DESC`,
    [userId]
  );
  return r.rows as Array<{ id: string; proforma_no: string; course_title: string | null; course_code: string | null; course_run_id: string | null;
    net_fee: number | null; sfc_claim_id: string | null; created_at: string; enrollment_id: string | null }>;
}
