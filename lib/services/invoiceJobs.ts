import pool from '../db';
import { isEnrolmentEligibleForAutoInvoice } from './invoiceEligibility';
import { safeDeleteInvoiceById, safeDeleteInvoiceByDocNumber } from './cancelInvoiceSafety';

export type InvoiceJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface EnqueueInvoiceJobInput {
  enrolmentId: string; // SSG ENR-...
  userId: string;
  learnerEmail: string;
  courseCode: string; // SKU / TGS-...
  batchId?: string | null;
}

export interface InvoiceJobRow {
  id: string;
  batch_id: string | null;
  status: InvoiceJobStatus;
  enrolment_id: string;
  user_id: string;
  learner_email: string;
  course_code: string;
  attempts: number;
  last_error: string | null;
  qbo_invoice_id: string | null;
  qbo_doc_number: string | null;
  invoice_no: string | null;
  drive_file_id: string | null;
  drive_web_view_link: string | null;
  invoice_sent_at?: string | null;
  invoice_sent_to?: string | null;
  grn_doc_number?: string | null;
  grn_drive_file_id?: string | null;
  grn_drive_web_view_link?: string | null;
  created_at: string;
  updated_at: string;
  last_attempt_at: string | null;
}

const gEnsure = globalThis as unknown as { __invoiceJobsTableEnsured?: Promise<void> };

/**
 * Runs the schema guard once per process. `ALTER TABLE … ADD COLUMN IF NOT EXISTS` still takes an
 * ACCESS EXCLUSIVE lock even when the column exists, so running it on every request made each
 * caller queue behind any long query on invoice_jobs — and every later read queue behind it.
 */
export function ensureInvoiceJobsTable(): Promise<void> {
  if (!gEnsure.__invoiceJobsTableEnsured) {
    gEnsure.__invoiceJobsTableEnsured = ensureInvoiceJobsTableNow().catch((e) => {
      gEnsure.__invoiceJobsTableEnsured = undefined;
      throw e;
    });
  }
  return gEnsure.__invoiceJobsTableEnsured;
}

async function ensureInvoiceJobsTableNow(): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS public.invoice_jobs (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      batch_id text NULL,
      status text NOT NULL DEFAULT 'queued',
      enrolment_id varchar(100) NOT NULL,
      user_id uuid NOT NULL,
      learner_email text NOT NULL,
      course_code text NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      last_error text NULL,
      qbo_invoice_id varchar(100) NULL,
      qbo_doc_number varchar(100) NULL,
      invoice_no varchar(64) NULL,
      drive_file_id text NULL,
      drive_web_view_link text NULL,
      last_attempt_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );`
  );

  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS invoice_jobs_unique_enrolment
     ON public.invoice_jobs(enrolment_id);`
  );

  await pool.query(
    `CREATE INDEX IF NOT EXISTS invoice_jobs_status_created
     ON public.invoice_jobs(status, created_at);`
  );

  await pool.query(
    `CREATE INDEX IF NOT EXISTS invoice_jobs_batch
     ON public.invoice_jobs(batch_id);`
  );

  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS invoice_no varchar(64) NULL`
  );
  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS invoice_sent_at timestamptz NULL`
  );
  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS invoice_sent_to text NULL`
  );
  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS grn_doc_number text NULL`
  );
  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS grn_drive_file_id text NULL`
  );
  await pool.query(
    `ALTER TABLE public.invoice_jobs ADD COLUMN IF NOT EXISTS grn_drive_web_view_link text NULL`
  );
  try {
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS invoice_jobs_invoice_no_unique
       ON public.invoice_jobs(invoice_no)
       WHERE invoice_no IS NOT NULL`
    );
  } catch (e) {
    console.warn('[invoice_jobs] invoice_no unique index (non-fatal):', e instanceof Error ? e.message : e);
  }
}

export interface EnqueueInvoiceJobOptions {
  /**
   * When true, immediately runs the job after queuing it. Default is false —
   * queuing never processes on its own; only an explicit admin action (the
   * Consolidated Finance page's own "Generate Invoice" flow) processes the
   * queue, so an invoice is never created as a side effect of enrolling.
   */
  autoProcess?: boolean;
  /**
   * Bypass {@link isQboAutoInvoiceAfterEnrolmentEnabled} (e.g. future admin-only enqueue). Omit for normal enrolment flows.
   */
  force?: boolean;
}

/** When false, `enqueueInvoiceJob` no-ops — no row inserted, no runner (stops QBO after enrolment / SSG sync). */
export function isQboAutoInvoiceAfterEnrolmentEnabled(): boolean {
  const v = process.env.QBO_AUTO_INVOICE_AFTER_ENROLMENT?.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

export async function enqueueInvoiceJob(
  input: EnqueueInvoiceJobInput,
  options?: EnqueueInvoiceJobOptions
): Promise<{ id: string; status: InvoiceJobStatus }> {
  await ensureInvoiceJobsTable();
  if (!options?.force && !isQboAutoInvoiceAfterEnrolmentEnabled()) {
    console.log(
      '[invoice_jobs] enqueue skipped — set QBO_AUTO_INVOICE_AFTER_ENROLMENT=true to auto-create QBO invoices after enrolment'
    );
    const existing = await getInvoiceJobByEnrolmentId(input.enrolmentId);
    return {
      id: existing?.id ?? '',
      status: (existing?.status as InvoiceJobStatus) ?? 'queued',
    };
  }
  const r = await pool.query(
    `INSERT INTO public.invoice_jobs (batch_id, status, enrolment_id, user_id, learner_email, course_code)
     VALUES ($1, 'queued', $2, $3, $4, $5)
     ON CONFLICT (enrolment_id) DO UPDATE SET
       batch_id = COALESCE(EXCLUDED.batch_id, public.invoice_jobs.batch_id),
       user_id = EXCLUDED.user_id,
       learner_email = EXCLUDED.learner_email,
       course_code = EXCLUDED.course_code,
       status = CASE WHEN public.invoice_jobs.status = 'done' THEN public.invoice_jobs.status ELSE 'queued' END,
       last_error = CASE WHEN public.invoice_jobs.status = 'done' THEN public.invoice_jobs.last_error ELSE NULL END,
       updated_at = now()
     RETURNING id, status`,
    [input.batchId ?? null, input.enrolmentId, input.userId, input.learnerEmail, input.courseCode]
  );
  const out = { id: r.rows[0].id, status: r.rows[0].status as InvoiceJobStatus };
  // Safe-by-default: queuing a job never processes it on its own. Only the
  // explicit "Generate Invoice" flow opts in via autoProcess, so an invoice
  // can never be created as a side effect of enrolling or syncing.
  if (options?.autoProcess) {
    void import('./invoiceJobsRunner')
      .then(({ runPendingInvoiceJobs }) => runPendingInvoiceJobs(5))
      .catch((e: unknown) =>
        console.warn('[invoice_jobs] auto-run after enqueue failed:', e instanceof Error ? e.message : e)
      );
  }
  return out;
}

export async function getInvoiceJobByEnrolmentId(enrolmentId: string): Promise<InvoiceJobRow | null> {
  await ensureInvoiceJobsTable();
  const r = await pool.query(
    `SELECT * FROM public.invoice_jobs WHERE enrolment_id = $1 LIMIT 1`,
    [enrolmentId]
  );
  return r.rows[0] ?? null;
}

function traineeEmailFromSsgRecord(record: any): string | null {
  const t = record?.trainee;
  if (!t) return null;
  const e = t.email;
  if (typeof e === 'string') return e.trim() || null;
  if (e && typeof e === 'object' && typeof e.full === 'string') return e.full.trim() || null;
  return null;
}

function traineeFullNameFromSsgRecord(record: any): string | null {
  const t = record?.trainee;
  if (!t) return null;
  if (typeof t.fullName === 'string' && t.fullName.trim()) return t.fullName.trim();
  return null;
}

function traineeNricFromSsgRecord(record: any): string | null {
  const t = record?.trainee;
  if (!t) return null;
  if (typeof t.id === 'string' && t.id.trim()) return t.id.trim();
  if (typeof t.idNumber === 'string' && t.idNumber.trim()) return t.idNumber.trim();
  return null;
}

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  return local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Look up an existing learner by email (case-insensitive), or create a fresh
 * `app_user` + `learner_profile` + `user_role_map` for an SSG-only enrolment.
 *
 * Returns the `app_user.id` or `null` if email is missing or provisioning fails.
 *
 * Why this exists: enrolments that arrive via SSG sync (TPGateway, Magento direct, etc.)
 * never went through `runPostSsgEnrolSync`, so no LMS user exists for them — and the
 * QBO invoice queue can't proceed without `user_id`. This mirrors the user-creation
 * portion of `runPostSsgEnrolSync` (see lib/services/postSsgEnrolSync.ts).
 */
async function ensureLearnerUserFromSsgRecord(input: {
  email: string;
  fullName?: string | null;
  nric?: string | null;
}): Promise<string | null> {
  const email = (input.email || '').trim();
  if (!email) return null;

  const existing = await pool.query(
    `SELECT id FROM app_user WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) LIMIT 1`,
    [email]
  );
  if (existing.rows[0]?.id) return existing.rows[0].id as string;

  const fullName = (input.fullName || '').trim() || nameFromEmail(email);
  const nric = (input.nric || '').trim() || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const recheck = await client.query(
      `SELECT id FROM app_user WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) LIMIT 1`,
      [email]
    );
    let userId: string;
    if (recheck.rows[0]?.id) {
      userId = recheck.rows[0].id;
    } else {
      const placeholderPwd = `ssg_import_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ins = await client.query(
        `INSERT INTO app_user (email, password, password_hash, full_name)
         VALUES ($1, $2, $2, $3)
         RETURNING id`,
        [email, placeholderPwd, fullName]
      );
      userId = ins.rows[0].id;

      await client.query(
        `INSERT INTO learner_profile (user_id, tel, nric)
         VALUES ($1, '', $2)
         ON CONFLICT (user_id) DO NOTHING`,
        [userId, nric]
      );

      await client.query(
        `INSERT INTO user_role_map (user_id, role)
         VALUES ($1, 'Learner')
         ON CONFLICT (user_id, role) DO NOTHING`,
        [userId]
      );
    }

    await client.query('COMMIT');
    console.log(`[invoice_jobs] provisioned app_user for SSG-only learner: ${email} (${userId})`);
    return userId;
  } catch (err) {
    await client.query('ROLLBACK');
    console.warn(
      '[invoice_jobs] ensureLearnerUserFromSsgRecord failed:',
      err instanceof Error ? err.message : err
    );
    return null;
  } finally {
    client.release();
  }
}

/**
 * After SSG sync upserts `ssg_enrolments`, enqueue QBO invoice if Confirmed and a learner exists.
 * Covers rows that never went through `runPostSsgEnrolSync` (local enrollment + enqueue).
 */
export interface EnqueueFromConsolidatedRowResult {
  enrolmentId: string;
  ok: boolean;
  jobId?: string;
  reason?: string;
}

/**
 * Queue QBO invoice jobs from Consolidated Finance (selected ENRs).
 * Resolves learner/course via local enrollment; the worker reads fee snapshot the same way as other QBO invoice jobs.
 */
export async function enqueueInvoiceJobsFromConsolidatedFinance(
  enrolmentIds: string[],
  options?: { skipAutoProcess?: boolean }
): Promise<EnqueueFromConsolidatedRowResult[]> {
  await ensureInvoiceJobsTable();
  const unique = [...new Set(enrolmentIds.map((id) => id.trim()).filter(Boolean))];
  const results: EnqueueFromConsolidatedRowResult[] = [];

  for (const enrolmentId of unique) {
    // Prefer `ssg_enrolments` (source for Consolidated Finance list)
    const ssg = await pool.query(
      `SELECT enrolment_id::text AS enrolment_id,
              enrolment_status::text AS enrolment_status,
              course_reference::text AS course_reference,
              raw_data
       FROM ssg_enrolments
       WHERE LOWER(TRIM(COALESCE(enrolment_id::text, ''))) = LOWER(TRIM($1::text))
       LIMIT 1`,
      [enrolmentId]
    );
    const se = ssg.rows[0] as
      | { enrolment_id?: string; enrolment_status?: string | null; course_reference?: string | null; raw_data?: any }
      | undefined;

    const ssgStatus = (se?.enrolment_status || '').trim();
    if (se && !isEnrolmentEligibleForAutoInvoice(ssgStatus)) {
      results.push({ enrolmentId, ok: false, reason: `Enrolment is not Confirmed (SSG status: ${ssgStatus || '—'})` });
      continue;
    }

    let courseCode = String(se?.course_reference || '').trim();
    if (!courseCode) courseCode = String(se?.raw_data?.course?.referenceNumber ?? '').trim();
    if (!courseCode) courseCode = String(se?.raw_data?.course?.reference_number ?? '').trim();

    let learnerEmail = String(se?.raw_data?.trainee?.email?.full ?? '').trim();
    if (!learnerEmail) learnerEmail = String(se?.raw_data?.trainee?.email ?? '').trim();
    if (!learnerEmail) learnerEmail = traineeEmailFromSsgRecord(se?.raw_data) || '';

    // Fallback to local enrollment row when available
    const fromEnr = await pool.query(
      `SELECT e.user_id, u.email::text AS learner_email, e.course_reference::text AS course_ref
       FROM enrollment e
       INNER JOIN app_user u ON u.id = e.user_id
       WHERE LOWER(TRIM(COALESCE(e.enrolment_id::text, ''))) = LOWER(TRIM($1::text))
       LIMIT 1`,
      [enrolmentId]
    );
    const en = fromEnr.rows[0] as { user_id: string; learner_email: string; course_ref: string | null } | undefined;

    let userId: string | undefined = en?.user_id;
    if (en?.learner_email?.trim()) learnerEmail = learnerEmail || en.learner_email.trim();
    if (!courseCode && en?.course_ref?.trim()) courseCode = en.course_ref.trim();

    if (!userId && learnerEmail) {
      const ur = await pool.query(`SELECT id FROM app_user WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) LIMIT 1`, [
        learnerEmail,
      ]);
      userId = ur.rows[0]?.id as string | undefined;
    }

    if (!userId && learnerEmail) {
      const provisioned = await ensureLearnerUserFromSsgRecord({
        email: learnerEmail,
        fullName: traineeFullNameFromSsgRecord(se?.raw_data),
        nric: traineeNricFromSsgRecord(se?.raw_data),
      });
      if (provisioned) userId = provisioned;
    }

    if (!courseCode) {
      results.push({ enrolmentId, ok: false, reason: 'Missing course code (TGS) for this enrolment' });
      continue;
    }
    if (!learnerEmail) {
      results.push({ enrolmentId, ok: false, reason: 'Missing learner email for this enrolment' });
      continue;
    }
    if (!userId) {
      results.push({ enrolmentId, ok: false, reason: 'Learner user not found (email not in app_user)' });
      continue;
    }

    const existing = await getInvoiceJobByEnrolmentId(enrolmentId);
    if (existing?.status === 'done') {
      results.push({ enrolmentId, ok: false, reason: 'Invoice job already completed for this enrolment' });
      continue;
    }

    try {
      const out = await enqueueInvoiceJob(
        {
          enrolmentId: (se?.enrolment_id || enrolmentId).trim(),
          userId,
          learnerEmail: learnerEmail.trim(),
          courseCode,
          batchId: 'consolidated_finance',
        },
        { force: true }
      );
      results.push({ enrolmentId, ok: true, jobId: out.id });
    } catch (e) {
      results.push({
        enrolmentId,
        ok: false,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const anyQueued = results.some((r) => r.ok);
  if (anyQueued && !options?.skipAutoProcess) {
    const n = Math.min(10, Math.max(3, results.filter((r) => r.ok).length));
    void import('./invoiceJobsRunner')
      .then(({ runPendingInvoiceJobs }) => runPendingInvoiceJobs(n))
      .catch((e: unknown) =>
        console.warn('[invoice_jobs] run after consolidated enqueue failed:', e instanceof Error ? e.message : e)
      );
  }

  return results;
}

export async function tryEnqueueInvoiceFromSsgRecord(record: any): Promise<void> {
  const enrolmentId = String(record?.referenceNumber ?? '').trim();
  if (!enrolmentId) return;
  const status = record?.status as string | undefined;
  if (!isEnrolmentEligibleForAutoInvoice(status)) return;

  let courseCode = String(record?.course?.referenceNumber ?? '').trim();
  let learnerEmail = traineeEmailFromSsgRecord(record);

  // Prefer local `enrollment` row (created at enrolment time) — SSG view payload email can differ from app_user.
  const fromEnr = await pool.query(
    `SELECT e.user_id, u.email::text AS learner_email, e.course_reference::text AS course_ref
     FROM enrollment e
     INNER JOIN app_user u ON u.id = e.user_id
     WHERE LOWER(TRIM(COALESCE(e.enrolment_id, ''))) = LOWER(TRIM($1))
     LIMIT 1`,
    [enrolmentId]
  );
  const en = fromEnr.rows[0] as { user_id: string; learner_email: string; course_ref: string | null } | undefined;

  let userId: string | undefined = en?.user_id;
  if (en?.learner_email?.trim()) {
    learnerEmail = learnerEmail || en.learner_email.trim();
  }
  if (!courseCode && en?.course_ref?.trim()) {
    courseCode = en.course_ref.trim();
  }

  if (!userId && learnerEmail) {
    const ur = await pool.query(
      `SELECT id FROM app_user WHERE LOWER(TRIM(email)) = LOWER(TRIM($1)) LIMIT 1`,
      [learnerEmail]
    );
    userId = ur.rows[0]?.id as string | undefined;
  }

  if (!userId && learnerEmail) {
    const provisioned = await ensureLearnerUserFromSsgRecord({
      email: learnerEmail,
      fullName: traineeFullNameFromSsgRecord(record),
      nric: traineeNricFromSsgRecord(record),
    });
    if (provisioned) userId = provisioned;
  }

  if (!courseCode || !learnerEmail || !userId) {
    console.warn('[invoice_jobs] skip enqueue after SSG upsert — need course code, learner email, and user', {
      enrolmentId,
      hasCourse: !!courseCode,
      hasEmail: !!learnerEmail,
      hasUser: !!userId,
    });
    return;
  }

  const existing = await getInvoiceJobByEnrolmentId(enrolmentId);
  if (existing?.status === 'done') return;

  try {
    await enqueueInvoiceJob({
      enrolmentId,
      userId,
      learnerEmail,
      courseCode,
      batchId: null,
    });
  } catch (e) {
    console.warn('[invoice_jobs] tryEnqueueInvoiceFromSsgRecord failed:', e);
  }
}

/** Course run id of an enrolment — TC invoices cite it ("Course Run: 1433997"), the enrolment id they don't. */
let sfcColumnsReady = false;

/** Adds the SFC-line columns to invoice_jobs once (migration database/migrations/invoice_job_sfc_line.sql). */
export async function ensureInvoiceJobSfcColumns(): Promise<void> {
  if (sfcColumnsReady) return;
  // Columns are usually there already: check first, so ALTER TABLE (which takes a
  // strong lock even when it changes nothing) runs only when a column is missing.
  const have = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'invoice_jobs'
        AND column_name IN ('sfc_line_kind', 'sfc_line_amount', 'sfc_line_checked_at')`
  );
  if (have.rows.length < 3) {
    const client = await pool.connect();
    try {
      // Give up quickly rather than queue every invoice query behind a long one.
      await client.query(`SET lock_timeout = '3s'`);
      await client.query(`ALTER TABLE public.invoice_jobs
        ADD COLUMN IF NOT EXISTS sfc_line_kind text,
        ADD COLUMN IF NOT EXISTS sfc_line_amount numeric,
        ADD COLUMN IF NOT EXISTS sfc_line_checked_at timestamptz`);
    } finally {
      client.release();
    }
  }
  sfcColumnsReady = true;
}

export async function courseRunIdForEnrolment(enrolmentId: string): Promise<string | null> {
  const r = await pool.query(
    `SELECT COALESCE(
       (SELECT NULLIF(TRIM(course_run_id::text), '') FROM public.ssg_enrolments
         WHERE enrolment_id = $1 AND COALESCE(TRIM(course_run_id::text), '') <> '' ORDER BY imported_at DESC LIMIT 1),
       (SELECT NULLIF(TRIM(cr.course_run_id::text), '') FROM public.enrollment e JOIN public.course_run cr ON cr.id = e.course_run_id
         WHERE e.enrolment_id = $1 LIMIT 1)
     ) AS run`,
    [enrolmentId]
  );
  return r.rows[0]?.run ?? null;
}

/**
 * Called when a non-DA enrolment is cancelled.
 * Deletes the main QB invoice and every GRN invoice of the enrolment's grants, then marks the job cancelled.
 * Each delete goes through safeDeleteInvoice*: an invoice with a payment/credit, a group invoice, or one that
 * doesn't belong to this enrolment is left alone and reported. References are cleared only for invoices
 * confirmed gone, so whatever is left stays traceable.
 * Non-fatal — errors are returned as warnings and never block the cancellation itself.
 */
export async function cancelInvoiceJobOnEnrolmentCancelled(enrolmentId: string): Promise<{ qbDeleted: boolean; warnings: string[]; deletedGrantInvoices?: string[] }> {
  let job: InvoiceJobRow | null = null;
  try {
    job = await getInvoiceJobByEnrolmentId(enrolmentId);
  } catch (e) {
    console.warn('[invoice_jobs] cancelInvoiceJobOnEnrolmentCancelled — lookup failed:', e instanceof Error ? e.message : e);
    return { qbDeleted: false, warnings: ['DB lookup failed'] };
  }

  // No job at all — nothing to clean up
  if (!job) return { qbDeleted: false, warnings: [] };

  // If the job has no QB references and isn't done, nothing to delete in QB
  if (!job.qbo_invoice_id && !job.grn_doc_number && job.status !== 'done') {
    return { qbDeleted: false, warnings: [] };
  }

  const warnings: string[] = [];
  const courseRunId = await courseRunIdForEnrolment(enrolmentId).catch(() => null);

  // Main customer invoice: must be this job's TC, cite this course run, and not be shared with another live enrolment.
  let mainCleared = !job.qbo_invoice_id;
  if (job.qbo_invoice_id) {
    const shared = await pool.query(
      `SELECT enrolment_id FROM public.invoice_jobs
       WHERE qbo_invoice_id = $1 AND id <> $2 AND status <> 'cancelled' LIMIT 3`,
      [job.qbo_invoice_id, job.id]
    );
    if (shared.rows.length) {
      warnings.push(`customer invoice ${job.qbo_doc_number || job.qbo_invoice_id}: also billed for ${shared.rows.map((r) => r.enrolment_id).join(', ')} — not deleted`);
    } else if (!courseRunId) {
      warnings.push(`customer invoice ${job.qbo_doc_number || job.qbo_invoice_id}: course run of ${enrolmentId} unknown, cannot confirm the invoice is its own — not deleted`);
    } else {
      const r = await safeDeleteInvoiceById(job.qbo_invoice_id, 'customer invoice', { docNumber: job.qbo_doc_number, courseRunId });
      if (r.status === 'deleted' || r.status === 'gone') mainCleared = true;
      else if (r.message) warnings.push(r.message);
    }
  }

  // GRN invoices: one per grant (DocNumber = grant id). An enrolment can have several grants, so take
  // every grant on ssg_grants plus the job's own grn_doc_number.
  const grnDocNumbers = new Set<string>();
  if (job.grn_doc_number) grnDocNumbers.add(String(job.grn_doc_number).trim());
  try {
    const grantRows = await pool.query(
      `SELECT grant_id::text AS grant_id
       FROM public.ssg_grants
       WHERE LOWER(TRIM(COALESCE(enrollment_id::text, ''))) = LOWER(TRIM($1::text))
         AND grant_id IS NOT NULL AND TRIM(COALESCE(grant_id::text, '')) <> ''`,
      [enrolmentId]
    );
    for (const gr of grantRows.rows) if (gr.grant_id) grnDocNumbers.add(String(gr.grant_id).trim());
  } catch (e) {
    console.warn('[invoice_jobs] cancel — ssg_grants lookup failed:', e instanceof Error ? e.message : e);
    warnings.push('ssg_grants lookup failed — GRN invoices not checked');
  }

  let grnCleared = true;
  const deletedGrantInvoices: string[] = [];
  for (const docNum of grnDocNumbers) {
    const r = await safeDeleteInvoiceByDocNumber(docNum, `GRN ${docNum}`, { wsgCustomer: true });
    if (r.status === 'deleted') deletedGrantInvoices.push(docNum);
    if (r.status !== 'deleted' && r.status !== 'gone') {
      grnCleared = false;
      if (r.message) warnings.push(r.message);
    }
  }

  const qbDeleted = warnings.length === 0;
  const note = qbDeleted
    ? 'Invoice deleted — enrolment cancelled'
    : `Enrolment cancelled; QB delete warning: ${warnings.join('; ')}`;
  if (!qbDeleted) console.warn('[invoice_jobs] cancel —', enrolmentId, note);

  try {
    await pool.query(
      `UPDATE public.invoice_jobs
       SET status              = 'cancelled',
           qbo_invoice_id      = CASE WHEN $3 THEN NULL ELSE qbo_invoice_id END,
           qbo_doc_number      = CASE WHEN $3 THEN NULL ELSE qbo_doc_number END,
           invoice_no          = CASE WHEN $3 THEN NULL ELSE invoice_no END,
           drive_file_id       = CASE WHEN $3 THEN NULL ELSE drive_file_id END,
           drive_web_view_link = CASE WHEN $3 THEN NULL ELSE drive_web_view_link END,
           invoice_sent_at     = CASE WHEN $3 THEN NULL ELSE invoice_sent_at END,
           invoice_sent_to     = CASE WHEN $3 THEN NULL ELSE invoice_sent_to END,
           grn_doc_number      = CASE WHEN $4 THEN NULL ELSE grn_doc_number END,
           grn_drive_file_id   = CASE WHEN $4 THEN NULL ELSE grn_drive_file_id END,
           grn_drive_web_view_link = CASE WHEN $4 THEN NULL ELSE grn_drive_web_view_link END,
           last_error          = $2,
           updated_at          = now()
       WHERE id = $1`,
      [job.id, note, mainCleared, grnCleared]
    );
  } catch (e) {
    console.warn('[invoice_jobs] cancelInvoiceJobOnEnrolmentCancelled — DB update failed:', e instanceof Error ? e.message : e);
    warnings.push('DB clear failed');
  }

  return { qbDeleted, warnings, deletedGrantInvoices };
}

