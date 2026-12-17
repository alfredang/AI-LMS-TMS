import { createHmac, timingSafeEqual } from 'crypto';
import pool from '../db';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { isIbfCourseType } from '../forms/ibfFormRule';
import { buildProformaPdf } from './proformaPdf';
import { fundingLevel, proformaAmounts, proformaNumber, type ProformaAmounts } from './proformaRule';

/**
 * The Proforma Invoice Subflow's service (rule: ./proformaRule.ts). One function makes a proforma for
 * every caller: the SWDA / IBF Personal form (source personal_form, one per learner and class) and an
 * enrolment (source enrolment: Assign Learners, Auto Create Learners, the 4 AM sweep, Finance → Generate).
 * The PDF is kept in `proforma_invoice` and opened by a signed link (/api/public/proforma/<id>?k=…),
 * which goes on the enrolment (pro_forma_url), in emails and on the learner's Billing History.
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
CREATE INDEX IF NOT EXISTS idx_proforma_email ON proforma_invoice (lower(learner_email));`;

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

export const maskNric = (nric: string | null | undefined) => {
  const n = String(nric ?? '').trim().toUpperCase();
  return n.length >= 5 ? `${n[0]}XXXX${n.slice(-4)}` : '';
};
const fmtDay = (ymd: string | null | undefined) => {
  const s = String(ymd ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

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

async function provider() {
  const r = await pool.query(
    `SELECT company_name, uen, company_address, company_email, company_website, gst_register, gst_registration_number, gst_rate::text
       FROM training_provider WHERE uen IS NOT NULL LIMIT 1`
  );
  const p = r.rows[0] ?? {};
  return {
    name: p.company_name || '', uen: p.uen || '', address: p.company_address || '', email: p.company_email || '',
    website: String(p.company_website || '').replace(/^https?:\/\//, '').replace(/\/+$/, ''),
    gstNo: p.gst_register ? (p.gst_registration_number || p.uen || null) : null,
    gstRate: p.gst_rate ?? null,
  };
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
}

/**
 * Make (or remake) the proforma and keep its PDF. A form proforma is one per learner and class, an
 * enrolment proforma one per enrolment: a second call replaces the PDF and figures and keeps the number.
 */
export async function createProforma(opts: {
  source: 'personal_form' | 'enrolment';
  courseRunUuid: string;
  learner: ProformaLearner;
  enrollmentId?: string | null;
  userId?: string | null;
  /** A grant SSG has already given (ssg_grants), used instead of the estimate. */
  knownGrant?: { amount: number; label: string | null } | null;
}): Promise<CreatedProforma> {
  await ensureProformaInvoiceTable();
  const facts = await classFacts(opts.courseRunUuid);
  if (!facts) throw new Error('Class not found for the proforma');
  const tp = await provider();
  const ibf = isIbfCourseType(facts.course_type);
  const level = fundingLevel({
    nric: opts.learner.nric, nationality: opts.learner.nationality, dateOfBirth: opts.learner.dateOfBirth, courseStart: facts.start_date,
  });
  const amounts = proformaAmounts({
    feeExGst: facts.course_fees_exclude_gst, taxPercent: facts.tax_percent, tenantGstRate: tp.gstRate,
    afterNormal: facts.after_normal_funding, afterMces: facts.after_mces_funding, level, ibf,
    knownGrant: opts.knownGrant?.amount ?? null, knownGrantLabel: opts.knownGrant?.label ?? null,
  });
  if (!(amounts.fee > 0)) throw new Error(`Course ${facts.course_code || facts.title} has no course fee`);

  const nric = opts.learner.nric ? opts.learner.nric.trim().toUpperCase() : null;
  const email = opts.learner.email ? opts.learner.email.trim().toLowerCase() : null;
  const existing = opts.source === 'personal_form'
    ? await pool.query(`SELECT id::text, proforma_no FROM proforma_invoice WHERE source = 'personal_form' AND course_run_uuid = $1 AND nric = $2`, [facts.run_uuid, nric])
    : await pool.query(`SELECT id::text, proforma_no FROM proforma_invoice WHERE source = 'enrolment' AND enrollment_id = $1`, [opts.enrollmentId]);
  const id: string = existing.rows[0]?.id
    ?? (await pool.query(`SELECT gen_random_uuid()::text AS id`)).rows[0].id;
  const number: string = existing.rows[0]?.proforma_no ?? proformaNumber(id);

  const now = new Date();
  const valid = new Date(now.getTime() + 25 * 86400000);
  const dates = [fmtDay(facts.start_date), fmtDay(facts.end_date)].filter(Boolean).filter((d, i, a) => a.indexOf(d) === i).join(' - ');
  const pdf = await buildProformaPdf({
    number,
    issuedOn: fmtDay(now.toISOString()), validUntil: fmtDay(valid.toISOString()),
    provider: tp,
    learner: { name: opts.learner.name, email: email || '', nricMasked: maskNric(nric) },
    course: { title: facts.title, code: facts.course_code || '', runId: facts.course_run_id || '', dates },
    amounts,
    notes: [
      opts.knownGrant?.amount
        ? 'The grant is the amount SSG has given for this enrolment.'
        : `The ${ibf ? 'IBF-STS funding' : 'grant'} is an estimate from your residency and age; SSG confirms it when you are enrolled.`,
      'To pay with SkillsFuture Credit, submit the claim on MySkillsFuture for this course and class, for up to the net fee payable.',
      'Do not pay the amount you claim with SkillsFuture Credit.',
    ],
  });

  await pool.query(
    `INSERT INTO proforma_invoice
       (id, proforma_no, source, course_run_uuid, enrollment_id, user_id, learner_name, learner_email, nric,
        course_code, course_title, course_run_id, fee, grant_amount, gst, net_fee, funding_level, pdf)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (id) DO UPDATE SET
       user_id = COALESCE(EXCLUDED.user_id, proforma_invoice.user_id), learner_name = EXCLUDED.learner_name,
       learner_email = EXCLUDED.learner_email, course_code = EXCLUDED.course_code, course_title = EXCLUDED.course_title,
       course_run_id = EXCLUDED.course_run_id, fee = EXCLUDED.fee, grant_amount = EXCLUDED.grant_amount, gst = EXCLUDED.gst,
       net_fee = EXCLUDED.net_fee, funding_level = EXCLUDED.funding_level, pdf = EXCLUDED.pdf, updated_at = NOW()`,
    [
      id, number, opts.source, facts.run_uuid, opts.enrollmentId ?? null, opts.userId ?? null, opts.learner.name, email, nric,
      facts.course_code, facts.title, facts.course_run_id, amounts.fee, amounts.grant, amounts.gst, amounts.netFee, amounts.level, pdf,
    ]
  );
  return { id, number, url: proformaLink(id), amounts, courseCode: facts.course_code };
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

export async function readProformaPdf(id: string): Promise<{ number: string; pdf: Buffer } | null> {
  await ensureProformaInvoiceTable();
  const r = await pool.query(`SELECT proforma_no, pdf FROM proforma_invoice WHERE id = $1::uuid AND pdf IS NOT NULL`, [id]);
  return r.rows[0] ? { number: r.rows[0].proforma_no, pdf: r.rows[0].pdf } : null;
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
