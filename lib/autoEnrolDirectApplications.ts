/**
 * Auto-Enrol Direct Applications pipeline.
 *
 * Runs the end-to-end flow for a direct application row:
 *   1. Load row from da_application (skip if not in "Confirm application" state)
 *   2. Submit SSG enrolment via /tpg/enrolments → save enrolment_id
 *   3. Search SSG grants by enrolment reference → save grant_id (non-fatal)
 *   3b. Refresh grants into ssg_grants (BL + Non-BL for invoices / FMS; non-fatal)
 *   4. (If enabled) Create QuickBooks invoice → save invoice_id
 *   5. (If enabled) Send invoice email (non-fatal)
 *   6. Before any invoicing: the learner's email on the TMS class's Google Calendar event, always,
 *      also when the enrolment waits for details or is refused (user rule, 2026-12-21; non-fatal;
 *      never an event of its own), then the enrolment, grant and SkillsFuture Credit result to
 *      the Finance and Operations teams
 *
 * Called from:
 *   - pages/api/admin/upload-da-applications.ts (fire-and-forget after upload)
 *   - pages/api/admin/auto-enrol-direct-applications.ts (manual batch / retry)
 */

import crypto from 'crypto';
import { reportDaEnrolmentResult } from './directApplicationEnrolmentResult';
import { daEnrolmentOutcome, daEnrolmentResultIsNew } from './directApplicationEnrolmentResultRule';
import pool from './db';
import { realApplicationId } from './daApplicationId';
import { getSSGCredentialsService } from './ssg/services/credentials-service';
import { HttpClient, HTTPRequestBuilder, HttpMethod } from './ssg/utils/http-utils';
import { getTrainingPartnerIdentifiers } from './trainingPartnerIdentifiers';
import { buildEnrolmentPayload } from './ssg/buildEnrolmentPayload';
import { searchEnrolment } from './ssg/services/enrolment-service';
import { isEnrollableDaStatus } from './da-status';
import {
  createDirectApplicationInvoice,
  repairDirectApplicationInvoiceDescriptions,
  type DaApplicationForInvoice,
} from './quickbooks/createDirectApplicationInvoice';
import {
  buildDaGrantInvoicePdfFileName,
  createDirectApplicationGrantInvoice,
} from './quickbooks/createDirectApplicationGrantInvoice';
import {
  buildDaSfcInvoicePdfFileName,
  createDirectApplicationSfcInvoice,
} from './quickbooks/createDirectApplicationSfcInvoice';
import { buildPurchaseOrderInvoiceFields } from './quickbooks/directApplicationInvoiceFields';
import { refreshGrantsForEnrolments } from './services/billingSync';
import { loadSplitGrantDeductionsFromDb } from './services/daInvoiceGrantLines';
import { driveFileExists, uploadInvoicePdfToDrive } from './services/invoiceDriveUpload';
import { ensureInvoiceJobsTable } from './services/invoiceJobs';
import { qboFetchInvoicePdf, qboReadInvoice, qboSendInvoice, qboSparseUpdateInvoice } from './services/qboInvoiceService';
import { shouldSendQboInvoiceEmailFromQuickBooks } from './services/qboInvoiceEmailPolicy';
import { toDateOnlyIso } from './utils/dateOnly';
import { google } from 'googleapis';
import { getGoogleCredentials } from './google-auth/googleAuth';
import { calendarWritesAllowed, calendarSkipReason } from './calendar/calendarGuard';
import { getLocalYMD } from './dateHelpers';
import { addDaLearnerToCalendar } from './google-calendar/da-calendar-sync';
import { daIdentityError, daMissingEnrolmentDetails } from './directApplicationIdentityRule';
import { STOPPED_REASON, isStopped, runStopRequested } from './sop/workflowStop';

export type AutoEnrolStatus =
  | 'pending'
  | 'pending_identity'
  | 'enroled'
  | 'grant_found'
  | 'invoiced'
  | 'cancelled'
  | 'failed';

export interface DaPipelineResult {
  skipped?: boolean;
  id: string;
  applicationId: string;
  success: boolean;
  finalStatus: AutoEnrolStatus;
  enrolmentId?: string;
  grantId?: string;
  invoiceId?: string;
  error?: string;
  failedStep?: string;
}

const IV = Buffer.from('SSGAPIInitVector', 'utf8');
const BATCH_SIZE = 5;

function buildDaInvoicePdfFileName(docNumber: string | null | undefined, invoiceId: string): string {
  const raw = String(docNumber || invoiceId || '').trim() || 'invoice';
  return `DA_QB_invoice_${raw}`;
}

function hasIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isManualMarker(value: unknown): boolean {
  return String(value || '').trim().toUpperCase() === 'MANUAL';
}

function hasRealInvoiceId(value: unknown): value is string {
  return hasIdentifier(value) && !isManualMarker(value);
}

function toMoney(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function isQboObjectNotFoundError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err || '');
  return /\bObject Not Found\b/i.test(message) || /\(code 610\)/i.test(message) || /\berror 610\b/i.test(message);
}

function isRealSsgEnrolmentId(value: unknown): value is string {
  return /^ENR-/i.test(String(value || '').trim());
}

/**
 * `driveFileExists` returns false for a 404 (deleted / never existed) but
 * PROPAGATES anything else — an expired token, a 5xx, a socket hang-up. Several
 * call sites below await it outside any try, so one transient Drive error used
 * to abort the entire pipeline run mid-way.
 *
 * On an unexpected error we answer "yes, it's still there": that skips the
 * re-upload and lets the run continue to the supplemental invoices and the
 * email step. Answering "no" would be worse — it would re-upload a PDF we have
 * no evidence is missing, on the strength of an error that says nothing about
 * the file.
 */
async function driveFileStillPresent(fileId: string | null | undefined): Promise<boolean> {
  if (!hasIdentifier(fileId)) return false;
  try {
    return await driveFileExists(fileId);
  } catch (err) {
    console.warn(
      `⚠️  Drive existence check failed for ${fileId} — assuming the file is still present:`,
      err instanceof Error ? err.message : err
    );
    return true;
  }
}

function isMainInvoiceDocNumber(value: unknown): value is string {
  return /^TC\d{2}-\d{4}-\d{6}$/i.test(String(value || '').trim());
}

async function ensureQboInvoicePurchaseOrder(
  invoiceId: string,
  desiredPoNumber: string | null | undefined,
  label: 'grant' | 'sfc'
): Promise<void> {
  const desiredPo = String(desiredPoNumber || '').trim();
  if (!invoiceId || !desiredPo) return;

  const invoice = await qboReadInvoice(undefined, invoiceId);
  if (!invoice.syncToken) {
    throw new Error(`Cannot update ${label} invoice ${invoiceId} PO#: QuickBooks did not return a SyncToken`);
  }

  await qboSparseUpdateInvoice(
    undefined,
    invoiceId,
    invoice.syncToken,
    await buildPurchaseOrderInvoiceFields(desiredPo, invoice.raw)
  );
  console.log(`[QBO ${label} invoice] Set PO# ${desiredPo} on invoice ${invoiceId}`);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function updateRow(
  id: string,
  fields: Record<string, string | boolean | null>
): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await pool.query(
    `UPDATE da_application SET ${setClause}, updated_at = NOW() WHERE id = $1`,
    [id, ...keys.map(k => fields[k])]
  );
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The grant or SkillsFuture Credit invoice number of an application, kept in the TMS. Never throws. */
async function recordDaInvoiceNumber(appId: string, enrolmentId: string | null | undefined, kind: 'grant' | 'sfc', docNumber: string | null | undefined): Promise<void> {
  const { saveDaInvoiceNumber } = await import('./directApplicationInvoiceNumbers');
  await saveDaInvoiceNumber({ applicationRowId: appId, enrolmentId, kind, docNumber })
    .catch((e) => console.warn(`[da-invoice-numbers] ${kind} invoice number not saved (non-fatal):`, e instanceof Error ? e.message : e));
}

/**
 * Backoff between enrolment retries, one entry per retry.
 *
 * Front-loaded: SSG usually only needs a few seconds, so a flat 20s made every
 * single-application run pay 20s it rarely needed. Later steps stay long for the
 * genuinely slow cases. A batch run barely notices either way — by the time the
 * last application is confirmed, the first has had minutes to propagate.
 */
const ENROLMENT_RETRY_DELAYS_MS = [8_000, 20_000, 40_000];
const ENROLMENT_RETRY_ATTEMPTS = ENROLMENT_RETRY_DELAYS_MS.length;

/**
 * Is this SSG enrolment rejection worth retrying?
 *
 * Enrolling seconds after confirming on TPGateway routinely comes back
 * "TGS-403 - Please verify particulars of this trainee" or "System is unable to
 * process the request at this time", then succeeds unchanged a minute later —
 * SSG simply hasn't propagated the trainee yet. Observed on every application
 * confirmed through the TPGateway automation.
 *
 * Deliberately narrow: only explicit SSG *rejections*, where nothing was
 * created. Timeouts and network errors are excluded — SSG may have created the
 * enrolment despite the error, so those keep the existing recover-then-fail
 * path rather than risking a second create.
 */
function isRetryableSsgEnrolmentError(message: string): boolean {
  const m = (message || '').toLowerCase();
  return (
    m.includes('tgs-403') ||
    m.includes('verify particulars') ||
    m.includes('unable to process the request') ||
    m.includes('try again later')
  );
}

/**
 * Record a failed pipeline step.
 *
 * Only 1 of the ~12 steps that call this IS the enrolment; the rest (invoice,
 * Drive upload, grant/SFC invoice, billing sync) run *after* the learner is
 * already enrolled with SSG. Stamping the row 'failed' for those said "not
 * enrolled" about someone who demonstrably was — and because two pipelines can
 * process the same row, a straggler's failure could also overwrite the status
 * the winner had already set to 'enroled'.
 *
 * So the error is always recorded, but the status is only downgraded when the
 * row has no real SSG enrolment reference. A post-enrolment failure keeps its
 * status and surfaces through auto_enrol_error instead.
 */
async function markFailed(
  id: string,
  step: string,
  err: unknown
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await pool.query(
    `UPDATE da_application
        SET auto_enrol_error = $2,
            auto_enrol_status = CASE
              WHEN NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NOT NULL
               AND UPPER(TRIM(COALESCE(enrolment_id, ''))) <> ALL(ARRAY['N/A','NA','-','MANUAL','NONE'])
              THEN auto_enrol_status
              ELSE 'failed'
            END,
            updated_at = NOW()
      WHERE id = $1`,
    [id, `${step}: ${message}`.slice(0, 1000)]
  );
}

async function createNativeEnrolmentForPipeline(appId: string): Promise<void> {
  const updatedRowRes = await pool.query(`SELECT * FROM da_application WHERE id = $1`, [appId]);
  if (updatedRowRes.rows[0]) {
    await createNativeEnrolmentFromDA(updatedRowRes.rows[0], pool);
  }
}

/**
 * Put an SSG-enrolled DA learner in the TMS class, so the class shows on the Admin Calendar.
 *
 * 1. Store the SSG enrolment record the 3-hourly Sync SSG Enrolments job would store
 *    (ssg_enrolment_record, same raw_data shape `{ enrolment }`, ON CONFLICT DO NOTHING like
 *    that job). A TGS class is on the Admin Calendar only with an active SSG enrolment
 *    (calendarHasLearnersSql), and the table's trigger confirms a Pending class.
 * 2. Find the class by the application's course run ID; when the TMS has none, create it from
 *    TPGateway with that course run ID (ensureDaClassInTms in ./directApplicationClass.ts).
 * 3. Create the learner's TMS enrolment (class member) on that class: an existing class gets the
 *    new learner, never a second class.
 * All non-fatal: a miss is caught by the 3-hourly sync and by the escalation (class_missing).
 * Returns the TMS class's id (null when the class is not in the TMS), for the Google event step.
 */
async function placeDaLearnerInClass(row: any, appId: string, applicationId: string, sharedCtx?: SSGContext): Promise<string | null> {
  try {
    const present = (await pool.query(`SELECT to_regclass('public.ssg_enrolment_record') IS NOT NULL AS ok`)).rows[0]?.ok;
    const fresh = (await pool.query(`SELECT enrolment_id FROM da_application WHERE id = $1`, [appId])).rows[0];
    if (present && isRealSsgEnrolmentId(fresh?.enrolment_id)) {
      const ref = String(fresh.enrolment_id).trim();
      const known = (await pool.query(`SELECT 1 FROM ssg_enrolment_record WHERE enrolment_reference = $1`, [ref])).rowCount;
      if (!known) {
        const ctx = sharedCtx || (await loadSsgContext());
        const p = buildEnrolmentPayload(row, ctx.uen, ctx.tpCode) as any;
        const found = await searchEnrolment({
          enrolment: { course: p.enrolment.course, trainee: p.enrolment.trainee, trainingPartner: p.enrolment.trainingPartner },
          parameters: { page: 0, pageSize: 10 },
        } as any);
        const enr = found.success && found.referenceNumber === ref ? found.enrolmentData : null;
        if (enr) {
          const ymd = (v: unknown): string | null => {
            const s = String(v ?? '');
            if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
            return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
          };
          await pool.query(
            `INSERT INTO ssg_enrolment_record
              (enrolment_reference, enrolment_date, learner_name, learner_nric, learner_email,
               course_title, course_ref_code, course_run_id, start_date, status, raw_data)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             ON CONFLICT (enrolment_reference) DO NOTHING`,
            [
              ref,
              ymd(enr?.trainee?.enrolmentDate) || toDateOnlyIso(new Date()),
              enr?.trainee?.fullName || enr?.trainee?.name || row.trainee_name || null,
              enr?.trainee?.id || row.trainee_id || null,
              enr?.trainee?.email?.full || enr?.trainee?.email || row.trainee_email || null,
              enr?.course?.title || row.course_title || null,
              enr?.course?.referenceNumber || row.course_reference_number || null,
              enr?.course?.run?.id || row.course_run_id || null,
              ymd(enr?.course?.run?.startDate) || toDateOnlyIso(row.course_start_date),
              enr?.status || 'Confirmed',
              JSON.stringify({ enrolment: enr }),
            ]
          );
        } else {
          console.log(`ℹ️  auto-enrol [${applicationId}] SSG record ${ref} not listed yet; Sync SSG Enrolments will store it`);
        }
      }
    }
  } catch (err) {
    console.warn(`⚠️  auto-enrol [${applicationId}] SSG enrolment record (non-fatal):`, err instanceof Error ? err.message : err);
  }
  let classUuid: string | null = null;
  try {
    const { ensureDaClassInTms } = await import('./directApplicationClass');
    const cls = await ensureDaClassInTms(String(row.course_run_id || ''));
    if (cls.status === 'found') classUuid = cls.courseRunUuid;
    if (cls.status === 'found' && cls.how === 'imported') console.log(`✅ auto-enrol [${applicationId}] class created in the TMS from TPGateway run ${row.course_run_id}`);
    if (cls.status === 'failed') console.warn(`⚠️  auto-enrol [${applicationId}] class not in the TMS: ${cls.reason}`);
  } catch (err) {
    console.warn(`⚠️  auto-enrol [${applicationId}] class import (non-fatal):`, err instanceof Error ? err.message : err);
  }
  try {
    await createNativeEnrolmentForPipeline(appId);
  } catch (err) {
    console.warn(`⚠️  auto-enrol [${applicationId}] class enrolment (non-fatal):`, err instanceof Error ? err.message : err);
  }
  // A class with a learner and no trainer invites its next approved trainer at once
  // (user rule, 2026-12-17; lib/trainers/trainerInvitationTriggerRule.ts).
  if (classUuid) {
    const { inviteTrainerForClassSoon } = await import('./trainers/trainerInvitationTrigger');
    inviteTrainerForClassSoon(classUuid, `direct application ${applicationId}`);
  }
  return classUuid;
}

async function syncDaMainInvoiceToBillingHistory(appId: string): Promise<void> {
  await ensureInvoiceJobsTable();

  const result = await pool.query(
    `SELECT
        da.enrolment_id,
        da.trainee_email,
        da.course_reference_number,
        da.invoice_id,
        da.invoice_doc_number,
        da.invoice_drive_file_id,
        da.invoice_drive_web_view_link,
        da.trainee_id,
        da.trainee_name,
        e.user_id AS user_id,
        COALESCE(c.course_code, da.course_reference_number) AS course_code
     FROM da_application da
     LEFT JOIN app_user u
       ON LOWER(TRIM(u.email::text)) = LOWER(TRIM(da.trainee_email::text))
       OR LOWER(TRIM(COALESCE(u.secondary_email::text, ''))) = LOWER(TRIM(da.trainee_email::text))
     LEFT JOIN course_run cr
       ON cr.id::text = da.course_run_id::text
       OR cr.course_run_id::text = da.course_run_id::text
     LEFT JOIN course c ON c.id = cr.course_id
     LEFT JOIN enrollment e
       ON e.user_id = u.id
      AND e.course_run_id = cr.id
     WHERE da.id = $1
     ORDER BY e.updated_at DESC NULLS LAST
     LIMIT 1`,
    [appId]
  );

  const row = result.rows[0];
  if (!row?.enrolment_id || !isRealSsgEnrolmentId(row.enrolment_id) || !hasRealInvoiceId(row.invoice_id)) {
    return;
  }

  let learnerUserId = row.user_id || null;
  if (!learnerUserId && row.trainee_email) {
    const email = String(row.trainee_email).trim().toLowerCase();
    const existingUser = await pool.query(
      `SELECT id
         FROM app_user
        WHERE LOWER(TRIM(email::text)) = LOWER(TRIM($1::text))
           OR LOWER(TRIM(COALESCE(secondary_email::text, ''))) = LOWER(TRIM($1::text))
        ORDER BY updated_at DESC NULLS LAST
        LIMIT 1`,
      [email]
    );

    learnerUserId = existingUser.rows[0]?.id || null;
    if (!learnerUserId) {
      const createdUser = await pool.query(
        `INSERT INTO app_user (id, email, full_name, password_hash, account_status, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, '', 'active', NOW(), NOW())
         RETURNING id`,
        [email, row.trainee_name || email]
      );
      learnerUserId = createdUser.rows[0]?.id || null;
    }

    if (learnerUserId) {
      await pool.query(
        `INSERT INTO user_role_map (user_id, role)
         VALUES ($1, 'Learner')
         ON CONFLICT DO NOTHING`,
        [learnerUserId]
      );
      await pool.query(
        `INSERT INTO learner_profile (user_id, nric, tel)
         VALUES ($1, $2, '')
         ON CONFLICT (user_id) DO UPDATE SET
           nric = COALESCE(learner_profile.nric, EXCLUDED.nric)`,
        [learnerUserId, row.trainee_id || null]
      );
    }
  }

  if (!learnerUserId || !row.trainee_email || !row.course_code) {
    const missing = [
      !learnerUserId && 'learner user account',
      !row.trainee_email && 'trainee_email',
      !row.course_code && 'course_code',
    ].filter(Boolean).join(', ');
    throw new Error(`Cannot sync invoice to learner billing history: missing ${missing}`);
  }

  await pool.query(
    `INSERT INTO public.invoice_jobs (
        batch_id,
        status,
        enrolment_id,
        user_id,
        learner_email,
        course_code,
        attempts,
        qbo_invoice_id,
        qbo_doc_number,
        invoice_no,
        drive_file_id,
        drive_web_view_link,
        last_attempt_at,
        updated_at
     )
     VALUES (
        'direct_application',
        'done',
        $1,
        $2,
        $3,
        $4,
        1,
        $5,
        $6,
        $6,
        $7,
        $8,
        now(),
        now()
     )
     ON CONFLICT (enrolment_id) DO UPDATE SET
       batch_id = COALESCE(public.invoice_jobs.batch_id, EXCLUDED.batch_id),
       status = 'done',
       user_id = EXCLUDED.user_id,
       learner_email = EXCLUDED.learner_email,
       course_code = EXCLUDED.course_code,
       attempts = GREATEST(public.invoice_jobs.attempts, 1),
       last_error = NULL,
       qbo_invoice_id = EXCLUDED.qbo_invoice_id,
       qbo_doc_number = EXCLUDED.qbo_doc_number,
       invoice_no = COALESCE(public.invoice_jobs.invoice_no, EXCLUDED.invoice_no),
       drive_file_id = EXCLUDED.drive_file_id,
       drive_web_view_link = EXCLUDED.drive_web_view_link,
       last_attempt_at = now(),
       updated_at = now()`,
    [
      String(row.enrolment_id).trim(),
      learnerUserId,
      String(row.trainee_email).trim(),
      String(row.course_code).trim(),
      String(row.invoice_id).trim(),
      row.invoice_doc_number ? String(row.invoice_doc_number).trim() : null,
      row.invoice_drive_file_id || null,
      row.invoice_drive_web_view_link || null,
    ]
  );
}

interface SsgCredentialLike {
  encryptionKey: string;
  certificateContent?: string;
  privateKeyContent?: string;
  uen?: string;
  ssgApiBaseUrl?: string;
}

interface SSGContext {
  encKey: Buffer;
  ssgBaseUrl: string;
  httpClient: HttpClient;
  credentials: SsgCredentialLike;
  uen: string;
  tpCode: string;
}

async function loadSsgContext(): Promise<SSGContext> {
  const credentials = await getSSGCredentialsService().getSSGCredentials();
  if (!credentials) {
    throw new Error('SSG credentials not configured');
  }
  const ssgBaseUrl = credentials.ssgApiBaseUrl || process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
  const encKey = Buffer.from(credentials.encryptionKey, 'base64');
  const tp = await getTrainingPartnerIdentifiers();
  const httpClient = new HttpClient(ssgBaseUrl, {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  });
  return {
    encKey,
    ssgBaseUrl,
    httpClient,
    credentials,
    uen: credentials.uen || tp.uen,
    tpCode: tp.code,
  };
}

async function ssgEncryptedPost(
  ctx: SSGContext,
  path: string,
  payload: unknown,
  timeoutMs?: number
): Promise<any> {
  const cipher = crypto.createCipheriv('aes-256-cbc', ctx.encKey, IV);
  let encrypted = cipher.update(JSON.stringify(payload), 'utf8', 'base64');
  encrypted += cipher.final('base64');

  const builder = new HTTPRequestBuilder()
    .withEndpoint(ctx.ssgBaseUrl, path)
    .withMethod(HttpMethod.POST)
    .withBody(encrypted);

  // Override the default 30s cap for slow endpoints (e.g. create-enrolment).
  if (timeoutMs) builder.withTimeout(timeoutMs);

  if (ctx.credentials?.certificateContent && ctx.credentials?.privateKeyContent) {
    builder.withCertificate(ctx.credentials.certificateContent, ctx.credentials.privateKeyContent);
  }

  const httpResponse = await ctx.httpClient.request(builder.build());

  const isError = httpResponse.status !== 200 && httpResponse.status !== 201 && httpResponse.status !== 400;
  if (isError) {
    throw new Error(`SSG ${path} returned ${httpResponse.status}`);
  }

  let rawBody = '';
  if (httpResponse.data) {
    rawBody = typeof httpResponse.data === 'string'
      ? httpResponse.data
      : JSON.stringify(httpResponse.data);
  } else if (httpResponse.status === 400) {
    throw new Error(`SSG ${path} returned 400 with no body`);
  }

  if (rawBody && rawBody.trim() !== '') {
    try {
      // Handle wrapped error JSON from SSG Gateway (common on 400 errors)
      let toDecrypt = rawBody;
      if (rawBody.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawBody);
          if (parsed.error && typeof parsed.error === 'string') {
            toDecrypt = parsed.error;
          }
        } catch { /* not valid JSON, treat as raw */ }
      }

      const decipher = crypto.createDecipheriv('aes-256-cbc', ctx.encKey, IV);
      let decrypted = decipher.update(toDecrypt, 'base64', 'utf8');
      decrypted += decipher.final('utf8');
      return JSON.parse(decrypted);
    } catch (err) {
      if (httpResponse.status === 400) {
        throw new Error(`SSG ${path} returned 400 (failed to decrypt body: ${err instanceof Error ? err.message : 'Unknown error'})`);
      }
      // If it's a 200/201 but decryption fails
      throw new Error(`Failed to decrypt SSG response: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  }

  if (httpResponse.status === 400) {
    throw new Error(`SSG ${path} returned 400 with empty body`);
  }

  return {};
}

function extractEnrolmentReference(parsed: any): string | null {
  return (
    parsed?.data?.enrolment?.referenceNumber ||
    parsed?.enrolment?.referenceNumber ||
    parsed?.data?.referenceNumber ||
    parsed?.referenceNumber ||
    null
  );
}

function hasSsgError(parsed: any): string | null {
  const err = parsed?.error;
  if (!err) return null;
  if (err.code || err.message || (err.details && err.details.length > 0)) {
    return err.details?.[0]?.message || err.message || err.code || 'SSG error';
  }
  return null;
}

async function callInvoiceSend(invoiceId: string, email: string): Promise<void> {
  await qboSendInvoice(undefined, invoiceId, email);
}

// ---------------------------------------------------------------------------
// Google Calendar: add learner email to matching event
// ---------------------------------------------------------------------------

function stripCalendarPrefixes(title: string): string {
  return (title || '')
    .replace(/^\s*\[?(WSQ|VIRTUAL|EXTERNAL|HYBRID)\]?\s*/gi, '')
    .replace(/^\s*\[?(WSQ|VIRTUAL|EXTERNAL|HYBRID)\]?\s*/gi, '')
    .trim();
}

/**
 * Add a DA learner to their course-run calendar events.
 *
 * Uses addDaLearnerToCalendar — the same function the Add to Calendar button,
 * da-enrol, enrolment-actions and the Excel upload all use. This pipeline was
 * the only caller of a private title+date matcher, so an automatic add behaved
 * differently from a manual one on the very same row. Now they agree, and the
 * pipeline gains per-session matching.
 *
 * THE PAST-RUN GUARD IS NOT OPTIONAL. Unlike the old matcher, which could only
 * find an existing event, addDaLearnerToCalendar CREATES a missing one
 * (da-calendar-sync.ts events.insert). Without this check the nightly cron would
 * create calendar events for course runs that finished long ago.
 *
 * Note the comparison: the equivalent guard in upload-da-applications.ts does
 * `new Date(startDate) < getLocalYMD(...)`, comparing a Date to a
 * 'YYYY-MM-DD' string. That coerces to NaN and is ALWAYS false, so that guard
 * has never fired. Compare YMD strings on both sides instead.
 */
export async function addDaLearnerToCalendarGuarded(
  row: Record<string, any>,
  appId: string,
  applicationId: string,
  classUuid?: string | null
): Promise<void> {
  if (!row.trainee_email) return;

  // The learner of a confirmed application always goes on the class's event (user rule, 2026-12-21),
  // enrolled or not; there is no event of the application's own (lib/calendar/applicantGuestRule.ts).
  const { daCalendarReadiness } = await import('./calendar/applicationCalendar');
  const ready = await daCalendarReadiness(appId, classUuid);
  if (ready.wait || !ready.classUuid) {
    console.log(`⏭️  auto-enrol [${applicationId}] calendar waits: ${ready.wait}`);
    return;
  }
  const crRes = await pool.query(`SELECT id, start_date FROM course_run WHERE id = $1 LIMIT 1`, [ready.classUuid]);
  if (!crRes.rows[0]) return;
  const courseRunUuid = crRes.rows[0].id;
  const startDate = crRes.rows[0].start_date ?? row.course_start_date;

  const runYmd = getLocalYMD(startDate);
  const todayYmd = getLocalYMD(new Date());
  if (runYmd && todayYmd && runYmd < todayYmd) {
    console.log(
      `⏭️  auto-enrol [${applicationId}] skipping calendar — course run ${row.course_run_id} started ${runYmd}`
    );
    return;
  }

  const res = await addDaLearnerToCalendar(
    row.trainee_email,
    String(courseRunUuid),
    row.course_title || '',
    row.course_start_date,
    row.course_reference_number,
    row.course_run_id
  );
  if (res.addedTo > 0) {
    console.log(
      `📅 auto-enrol [${applicationId}] added ${row.trainee_email} to ${res.addedTo}/${res.totalSessions} session(s)`
    );
    await updateRow(appId, { calendar_added: true });
  }
}


/**
 * Add a trainer to ALL calendar events for a course run.
 *
 * Strategy: find the first event by title + date,
 * extract the recurring event base ID, then fetch all sibling events with the same
 * base ID and patch them all.
 *
 * Falls back to single-event patch if no recurring base ID found.
 */
export async function addTrainerToCalendarEvent(
  trainerEmail: string,
  courseTitle: string,
  courseStartDate: string | Date | null
): Promise<{ found: number; added: number }> {
  const result = { found: 0, added: 0 };
  if (!trainerEmail || !courseTitle) return result;

  const tpRes = await pool.query(
    `SELECT sync_google_calendar, google_calendar_url FROM training_provider LIMIT 1`
  );
  const tpRow = tpRes.rows[0];
  const removeSkip = calendarSkipReason(tpRow?.sync_google_calendar);
  if (removeSkip) {
    console.log(`📅 [calendar-remove] skipping — ${removeSkip}`);
    return result;
  }

  const credentials = await getGoogleCredentials(pool);

  let calendarId = 'primary';
  const calUrl = tpRow.google_calendar_url || '';
  if (calUrl) {
    const cidMatch = calUrl.match(/[?&]cid=([^&]+)/);
    if (cidMatch) {
      try { calendarId = Buffer.from(cidMatch[1], 'base64').toString('utf-8'); }
      catch { calendarId = cidMatch[1]; }
    } else if (calUrl.includes('@')) { calendarId = calUrl; }
  }

  const oauth2Client = new google.auth.OAuth2(
    credentials.clientId,
    credentials.clientSecret,
    'https://developers.google.com/oauthplayground'
  );
  oauth2Client.setCredentials({ refresh_token: credentials.refreshToken });
  const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

  // Step 1: Find first event by title + date
  let startDateIso: string;
  if (!courseStartDate) return result;
  if (courseStartDate instanceof Date) {
    startDateIso = getLocalYMD(courseStartDate);
  } else {
    startDateIso = String(courseStartDate).slice(0, 10);
  }

  const dayBefore = new Date(startDateIso);
  dayBefore.setDate(dayBefore.getDate() - 1);
  const dayAfter = new Date(startDateIso);
  dayAfter.setDate(dayAfter.getDate() + 2);

  const firstSearch = await calendar.events.list({
    calendarId,
    timeMin: dayBefore.toISOString(),
    timeMax: dayAfter.toISOString(),
    singleEvents: true,
    maxResults: 200,
  });

  const strippedCourseTitle = stripCalendarPrefixes(courseTitle).toLowerCase();
  const matchedEvent = (firstSearch.data.items || []).find(evt => {
    const evtSummary = stripCalendarPrefixes(evt.summary || '').toLowerCase();
    const titleMatch = evtSummary.includes(strippedCourseTitle) || strippedCourseTitle.includes(evtSummary);
    if (!titleMatch) return false;
    const evtDate = (evt.start?.dateTime?.slice(0, 10) || evt.start?.date || '');
    return evtDate === startDateIso;
  });

  if (!matchedEvent || !matchedEvent.id) {
    console.log(`📅 [addTrainerToCalendar] No matching event for "${courseTitle}" on ${startDateIso}`);
    return result;
  }

  // Step 2: Extract recurring base ID
  // Google event IDs for recurring instances: "baseId_20260415T013000Z"
  // Non-recurring events just have a plain ID with no underscore+timestamp
  const baseId = matchedEvent.id.includes('_')
    ? matchedEvent.id.split('_')[0]
    : null;

  let eventsToUpdate: Array<{ id: string; attendees: any[] }> = [];

  if (baseId) {
    // Fetch all events in a wide range to find all siblings
    const wideStart = new Date(startDateIso);
    wideStart.setDate(wideStart.getDate() - 7);
    const wideEnd = new Date(startDateIso);
    wideEnd.setDate(wideEnd.getDate() + 60); // up to 2 months ahead

    const allEvents = await calendar.events.list({
      calendarId,
      timeMin: wideStart.toISOString(),
      timeMax: wideEnd.toISOString(),
      singleEvents: true,
      maxResults: 2500,
    });

    // Find all events sharing the same base ID
    eventsToUpdate = (allEvents.data.items || [])
      .filter(evt => evt.id && evt.id.startsWith(baseId + '_'))
      .map(evt => ({ id: evt.id!, attendees: evt.attendees || [] }));

    console.log(`📅 [addTrainerToCalendar] Found ${eventsToUpdate.length} recurring events with base ID ${baseId}`);
  }

  // Fallback: if no recurring ID or no siblings found, just patch the single matched event
  if (eventsToUpdate.length === 0) {
    eventsToUpdate = [{ id: matchedEvent.id, attendees: matchedEvent.attendees || [] }];
  }

  result.found = eventsToUpdate.length;
  const emailLower = trainerEmail.trim().toLowerCase();

  // Step 3: Patch all events
  for (const evt of eventsToUpdate) {
    const alreadyPresent = evt.attendees.some(a => (a.email || '').toLowerCase() === emailLower);
    if (alreadyPresent) {
      result.added++;
      continue;
    }

    try {
      await calendar.events.patch({
        calendarId,
        eventId: evt.id,
        requestBody: {
          attendees: [
            ...evt.attendees,
            { email: trainerEmail, responseStatus: 'needsAction' },
          ],
        },
        sendUpdates: 'none',
      });
      result.added++;
    } catch (err) {
      console.error(`❌ [addTrainerToCalendar] Patch failed for event ${evt.id}:`, err);
    }
  }

  console.log(`📅 [addTrainerToCalendar] Added ${trainerEmail} to ${result.added}/${result.found} events for "${courseTitle}"`);
  return result;
}

// ---------------------------------------------------------------------------
// Single-row pipeline
// ---------------------------------------------------------------------------

async function processDirectApplicationUnlocked(
  appId: string,
  sharedCtx?: SSGContext,
  options?: {
    forceInvoice?: boolean;
    suppressInvoiceEmail?: boolean;
    sendInvoiceEmail?: boolean;
    /** Enrol, sync grant + calendar, but never touch invoicing — used at enrolment
     *  time so a QBO invoice is only ever created by an explicit admin action
     *  (tick a row + "Generate Invoice" on the Consolidated Finance page). */
    skipInvoicing?: boolean;
    /** Scheduled runs must re-check under the lock: a manual run may have just finished. */
    onlyUnenrolled?: boolean;
  },
  /** Called once the learner is enrolled and on both calendars, before any invoicing. */
  onEnrolled?: (result: DaPipelineResult) => Promise<void>,
): Promise<DaPipelineResult> {
  const rowRes = await pool.query(
    `SELECT
        da.*,
        sg.bl_grant_id,
        sg.bl_amount,
        sg.other_grant_id,
        sg.other_scheme_code,
        sg.other_amount,
        sg.tg_amount
     FROM da_application da
     LEFT JOIN (
        SELECT
            LOWER(TRIM(enrollment_id)) AS enrolment_key,
            MAX(CASE WHEN UPPER(COALESCE(funding_scheme_code,'')) IN ('BL','BASELINE')
                     OR  UPPER(COALESCE(funding_scheme_code,'')) LIKE '%BASELINE%'
                THEN grant_id END) AS bl_grant_id,
            MAX(CASE WHEN UPPER(COALESCE(funding_scheme_code,'')) IN ('BL','BASELINE')
                     OR  UPPER(COALESCE(funding_scheme_code,'')) LIKE '%BASELINE%'
                THEN CASE WHEN COALESCE(approved_grant_amount,0) > 0 THEN approved_grant_amount
                          ELSE COALESCE(estimated_grant_amount,0) END END) AS bl_amount,
            MAX(CASE WHEN UPPER(COALESCE(funding_scheme_code,'')) NOT IN ('BL','BASELINE')
                     AND UPPER(COALESCE(funding_scheme_code,'')) NOT LIKE '%BASELINE%'
                     AND funding_scheme_code IS NOT NULL
                THEN grant_id END) AS other_grant_id,
            MAX(CASE WHEN UPPER(COALESCE(funding_scheme_code,'')) NOT IN ('BL','BASELINE')
                     AND UPPER(COALESCE(funding_scheme_code,'')) NOT LIKE '%BASELINE%'
                     AND funding_scheme_code IS NOT NULL
                THEN funding_scheme_code END) AS other_scheme_code,
            MAX(CASE WHEN UPPER(COALESCE(funding_scheme_code,'')) NOT IN ('BL','BASELINE')
                     AND UPPER(COALESCE(funding_scheme_code,'')) NOT LIKE '%BASELINE%'
                     AND funding_scheme_code IS NOT NULL
                THEN CASE WHEN COALESCE(approved_grant_amount,0) > 0 THEN approved_grant_amount
                          ELSE COALESCE(estimated_grant_amount,0) END END) AS other_amount,
            SUM(CASE WHEN COALESCE(approved_grant_amount,0) > 0 THEN approved_grant_amount
                     ELSE COALESCE(estimated_grant_amount,0) END) AS tg_amount
        FROM ssg_grants
        GROUP BY LOWER(TRIM(enrollment_id))
     ) sg ON sg.enrolment_key = LOWER(TRIM(da.enrolment_id))
     WHERE da.id = $1`,
    [appId]
  );
  const row = rowRes.rows[0];
  if (!row) {
    return {
      id: appId,
      applicationId: '',
      success: false,
      finalStatus: 'failed',
      error: 'row not found',
      failedStep: 'load',
    };
  }

  const applicationId: string = row.application_id || '';

  const currentStatus = (row.application_status || '').toLowerCase();
  if (!isEnrollableDaStatus(currentStatus) && !options?.forceInvoice) {
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: (row.auto_enrol_status as AutoEnrolStatus) || 'pending',
      error: `skipped: application_status is ${row.application_status}`,
      failedStep: 'load',
    };
  }

  // New active applications reopen their class on receipt. A cancellation still
  // present here (e.g. staff cancelled after receipt) must survive pipeline retries.
  if (!row.enrolment_id && !options?.forceInvoice) {
    const cancelledClass = (await pool.query(
      `SELECT 1 FROM course_run cr WHERE (cr.course_run_id = $1 OR cr.id::text = $1)
         AND (cr.is_deleted IS TRUE OR COALESCE(cr.class_status::text, '') = 'Cancelled')
         AND NOT EXISTS (SELECT 1 FROM course_run l WHERE (l.course_run_id = $1 OR l.id::text = $1)
           AND l.is_deleted IS NOT TRUE AND COALESCE(l.class_status::text, '') <> 'Cancelled')
       LIMIT 1`,
      [String(row.course_run_id || '').trim()],
    )).rowCount;
    if (cancelledClass) {
      const error = 'Class is cancelled in the TMS: not enrolled. Staff to move the learner to another run or cancel the application.';
      await updateRow(appId, { auto_enrol_status: 'failed', auto_enrol_error: error });
      return { id: appId, applicationId, success: false, finalStatus: 'failed', error, failedStep: 'class_cancelled' };
    }
  }
  const tpRes = await pool.query(
    `SELECT auto_generate_qb_invoice, auto_add_learner_to_calendar, auto_send_invoice_email FROM training_provider LIMIT 1`
  );
  const autoInvoice: boolean = !!tpRes.rows[0]?.auto_generate_qb_invoice;
  const autoCalendar: boolean = !!tpRes.rows[0]?.auto_add_learner_to_calendar;
  const autoSendInvoiceEmail: boolean = !!tpRes.rows[0]?.auto_send_invoice_email;

  // Whatever the enrolment, the grant or the invoice does, the learner's email goes on the class: the
  // Admin Calendar lists a confirmed applicant once the class is in the TMS, and this puts them on its
  // Google event (user rule, 2026-12-21: "must always add"). Called on every way out below; never fatal.
  const keepOnCalendar = async (classUuid?: string | null): Promise<void> => {
    if (!autoCalendar || !row.trainee_email) return;
    try {
      const startYmd = getLocalYMD(row.course_start_date);
      if (!classUuid && startYmd && startYmd >= (getLocalYMD(new Date()) || '')) {
        const { ensureDaClassInTms } = await import('./directApplicationClass');
        const cls = await ensureDaClassInTms(String(row.course_run_id || ''));
        classUuid = cls.status === 'found' ? cls.courseRunUuid : null;
      }
      await addDaLearnerToCalendarGuarded(row, appId, applicationId, classUuid);
    } catch (err) {
      console.warn(`⚠️  auto-enrol [${applicationId}] calendar attendee failed (non-fatal):`, err instanceof Error ? err.message : err);
    }
  };

  // Everything TPGateway's enrolment needs from the learner is checked, not the NRIC alone (user rule, 2026-12-16).
  const details = daMissingEnrolmentDetails({ ...row, trainee_id: hasIdentifier(row.trainee_id) ? row.trainee_id : '' });
  // No ID always waits; a missing name or email waits only while the learner is not enrolled yet.
  if (!options?.forceInvoice && (!hasIdentifier(row.trainee_id) || (details.blocks && !row.enrolment_id))) {
    const error = daIdentityError(details.missing);
    await updateRow(appId, {
      auto_enrol_status: 'pending_identity',
      auto_enrol_error: error,
    });
    await keepOnCalendar();
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: 'pending_identity',
      error,
      failedStep: 'identity',
    };
  }

  await updateRow(appId, { auto_enrol_status: 'pending', auto_enrol_error: null });

  // Step 1: SSG enrolment (skip if already enrolled)
  let enrolmentReference: string | null = row.enrolment_id || null;
  if (!enrolmentReference) {
    const ctx = sharedCtx || (await loadSsgContext());
    const payload = buildEnrolmentPayload(row, ctx.uen, ctx.tpCode);

    // Search SSG for an enrolment that may already exist for this trainee+run.
    // Recovers BOTH the "duplicate" response and the timeout/orphan case where
    // SSG created the enrolment but the create response was slow/lost. A dead
    // (cancelled/withdrawn/rejected) enrolment is not adopted as a fresh success.
    const recoverExistingEnrolment = async (): Promise<string | null> => {
      try {
        const p = payload as any;
        const searchResult = await searchEnrolment({
          enrolment: {
            course: p.enrolment.course,
            trainee: p.enrolment.trainee,
            trainingPartner: p.enrolment.trainingPartner,
          },
          parameters: { page: 0, pageSize: 10 },
        } as any);
        const dead = ['cancelled', 'withdrawn', 'rejected'];
        // Adopt only an enrolment on THIS run (2026-12-22): a learner may have one on another run of the same course.
        const foundRun = String((searchResult.enrolmentData as any)?.course?.run?.id ?? '').trim();
        const thisRun = String(p.enrolment.course.run?.id ?? '').trim();
        if (
          searchResult.success &&
          searchResult.referenceNumber &&
          foundRun !== '' && foundRun === thisRun &&
          !dead.includes(String(searchResult.enrolmentStatus || '').toLowerCase())
        ) {
          return searchResult.referenceNumber;
        }
      } catch (searchErr) {
        console.warn(`⚠️  auto-enrol [${applicationId}]: recovery search failed:`, searchErr instanceof Error ? searchErr.message : searchErr);
      }
      return null;
    };

    // Retry loop for SSG's propagation lag after a TPGateway confirmation. Only
    // explicit rejections are retried (see isRetryableSsgEnrolmentError); every
    // other outcome falls straight through to the recovery path below, exactly
    // as before.
    // Look before creating (user request, 2026-12-22): a create that timed out on an earlier run may still have
    // been made by SSG. If SSG already has this learner's enrolment for the run, adopt it; never create a second.
    let enrolErr: unknown = null;
    const alreadyAtSsg = await recoverExistingEnrolment();
    if (alreadyAtSsg) {
      console.log(`✅ auto-enrol [${applicationId}]: found the enrolment already at SSG: ${alreadyAtSsg}`);
      enrolmentReference = alreadyAtSsg;
      await updateRow(appId, {
        enrolment_id: alreadyAtSsg,
        enrolment_status: 'Confirmed',
        auto_enrol_status: 'enroled',
        auto_enrol_error: null,
      });
    }
    for (let attempt = 1; !enrolmentReference && attempt <= ENROLMENT_RETRY_ATTEMPTS + 1; attempt++) {
      try {
        // SSG create-enrolment routinely takes well over a minute (2026-12-22: three confirmed learners timed out at
        // 60s on the 12:00 run). Give it 150s, as the create itself is not retried on a timeout (it may be made).
        const parsed = await ssgEncryptedPost(ctx, '/tpg/enrolments', payload, 150000);
        console.log(`📦 auto-enrol [${applicationId}]:`, JSON.stringify(parsed));

        const errMsg = hasSsgError(parsed);
        if (errMsg) {
          if (errMsg.toLowerCase().includes('duplicate')) {
            console.log(`ℹ️  auto-enrol [${applicationId}]: Duplicate detected in SSG, searching for existing enrolment...`);
            const recovered = await recoverExistingEnrolment();
            if (recovered) {
              console.log(`✅ auto-enrol [${applicationId}]: Recovered duplicate enrolment reference: ${recovered}`);
              enrolmentReference = recovered;
            } else {
              throw new Error(`Duplicate record found, but search failed to recover reference`);
            }
          } else {
            throw new Error(errMsg);
          }
        } else {
          enrolmentReference = extractEnrolmentReference(parsed);
        }

        if (!enrolmentReference) {
          throw new Error('no enrolment reference in SSG response');
        }

        await updateRow(appId, {
          enrolment_id: enrolmentReference,
          enrolment_status: 'Confirmed',
          auto_enrol_status: 'enroled',
          // The retries above routinely record a TGS-403 from SSG before it is
          // ready. Once the enrolment succeeds that message is history, and
          // leaving it behind marks a completed row as needing attention.
          auto_enrol_error: null,
        });
        enrolErr = null;
        break;
      } catch (err) {
        enrolErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt <= ENROLMENT_RETRY_ATTEMPTS && isRetryableSsgEnrolmentError(msg)) {
          const delay = ENROLMENT_RETRY_DELAYS_MS[attempt - 1];
          console.log(
            `⏳ auto-enrol [${applicationId}] attempt ${attempt}/${ENROLMENT_RETRY_ATTEMPTS + 1} — SSG not ready yet (${msg}); retrying in ${delay / 1000}s`
          );
          await sleep(delay);
          continue;
        }
        break;
      }
    }

    if (enrolErr) {
      const err = enrolErr;
      // Timeout / network / 5xx — SSG may have created the enrolment anyway.
      // Recover it before giving up so we don't orphan a live enrolment and so
      // the downstream calendar/invoice/email steps still run.
      const recovered = await recoverExistingEnrolment();
      if (recovered) {
        console.log(`✅ auto-enrol [${applicationId}]: Recovered enrolment after failed create: ${recovered}`);
        enrolmentReference = recovered;
        await updateRow(appId, {
          enrolment_id: enrolmentReference,
          enrolment_status: 'Confirmed',
          auto_enrol_status: 'enroled',
          // Recovered after a failed create — the enrolment exists, so the
          // error that led us here is no longer the row's state.
          auto_enrol_error: null,
        });
      } else if (details.missing.length) {
        // SSG refused and a learner detail (the date of birth) is missing: ask the learner for it
        // (SWDA form) instead of leaving a failed enrolment for staff to work out.
        const error = daIdentityError(details.missing, err instanceof Error ? err.message : String(err));
        await updateRow(appId, { auto_enrol_status: 'pending_identity', auto_enrol_error: error });
        await keepOnCalendar();
        return { id: appId, applicationId, success: false, finalStatus: 'pending_identity', error, failedStep: 'identity' };
      } else {
        await markFailed(appId, 'enrolment', err);
        await keepOnCalendar();
        return {
          id: appId,
          applicationId,
          success: false,
          finalStatus: 'failed',
          error: err instanceof Error ? err.message : String(err),
          failedStep: 'enrolment',
        };
      }
    }
  } else {
    console.log(`ℹ️  auto-enrol [${applicationId}] enrolment already exists: ${enrolmentReference}`);
  }
  // Every path above either has the SSG enrolment reference or has returned; this makes it explicit,
  // so nothing after this line (class place, invoice) can run for a learner not enrolled.
  if (!enrolmentReference) {
    await markFailed(appId, 'enrolment', new Error('no enrolment reference'));
    await keepOnCalendar();
    return { id: appId, applicationId, success: false, finalStatus: 'failed', error: 'no enrolment reference', failedStep: 'enrolment' };
  }

  // Step 2: Grant search (skip if already found; non-fatal)
  let grantId: string | null = row.grant_id || null;
  if (!grantId) {
    try {
      const ctx = sharedCtx || (await loadSsgContext());
      const grantPayload = {
        grants: {
          enrolment: { referenceNumber: enrolmentReference },
          trainingPartner: { uen: ctx.uen, code: ctx.tpCode },
        },
        parameters: { page: 0, pageSize: 10 },
      };
      const parsed = await ssgEncryptedPost(ctx, '/tpg/grants/search', grantPayload);
      const errMsg = hasSsgError(parsed);
      if (errMsg) {
        console.warn(`⚠️  auto-enrol [${applicationId}] grant search warning:`, errMsg);
      } else {
        const grants = Array.isArray(parsed?.data) ? parsed.data : [];
        console.log(`📋 auto-enrol [${applicationId}] grant search returned ${grants.length} record(s):`, JSON.stringify(grants));
        const first = grants[0] ?? null;
        grantId = first?.referenceNumber || null;
        if (grantId) {
          await updateRow(appId, {
            grant_id: grantId,
            auto_enrol_status: 'grant_found',
          });
        } else {
          console.log(`ℹ️  auto-enrol [${applicationId}] grant not yet available — SSG has not created a grant for enrolment ${enrolmentReference} yet`);
        }
      }
    } catch (err) {
      console.warn(
        `⚠️  auto-enrol [${applicationId}] grant search failed (non-fatal):`,
        err instanceof Error ? err.message : err
      );
    }
  } else {
    console.log(`ℹ️  auto-enrol [${applicationId}] grant already exists: ${grantId}`);
  }

  if (enrolmentReference) {
    try {
      await refreshGrantsForEnrolments([enrolmentReference]);
    } catch (err) {
      console.warn(
        `⚠️  auto-enrol [${applicationId}] refreshGrantsForEnrolments (non-fatal):`,
        err instanceof Error ? err.message : err
      );
    }
  }

  // The class first, the Google Calendar event second (user rule, 2026-12-15): put the learner
  // in the TMS class (so the class shows on the Admin Calendar now, not at the next 3-hourly
  // Sync SSG Enrolments), then the calendar step builds the Google event from that class.
  let placedClassUuid: string | null = null;
  if (enrolmentReference) {
    placedClassUuid = await placeDaLearnerInClass(row, appId, applicationId, sharedCtx);
  }

  // Add the learner to the calendar BEFORE any invoicing.
  //
  // Ordering is load-bearing. Every invoice step below can bail out with an
  // early `return` (invoice, invoice_drive, invoice_lookup), and the calendar
  // step used to sit after all of them — so a QuickBooks problem silently cost
  // the learner their calendar invite too. The two are unrelated concerns: a
  // missing course fee or a QBO outage is no reason to leave someone off their
  // own class. Calendar first, non-fatal, then invoicing.
  await keepOnCalendar(placedClassUuid);

  // Enrolment, grant and SkillsFuture Credit to the Finance and Operations teams, before the invoice (user rule, 2026-12-21).
  await onEnrolled?.({ id: appId, applicationId, success: true, finalStatus: grantId ? 'grant_found' : 'enroled',
    enrolmentId: enrolmentReference, grantId: grantId || undefined });

  // Step 3: QuickBooks invoice
  if (options?.skipInvoicing || (!autoInvoice && !options?.forceInvoice)) {
    try {
      await createNativeEnrolmentForPipeline(appId);
    } catch (err) {
      console.warn(
        `⚠️  auto-enrol [${applicationId}] native enrolment creation failed (non-fatal):`,
        err instanceof Error ? err.message : err
      );
    }
    // Invoicing is off for this tenant, so enrolment (plus grant) IS the finished
    // state — clear any message from a step that was recovered along the way,
    // for the same reason as the completed path below.
    await updateRow(appId, { auto_enrol_error: null });

    return {
      id: appId,
      applicationId,
      success: true,
      finalStatus: grantId ? 'grant_found' : 'enroled',
      enrolmentId: enrolmentReference,
      grantId: grantId || undefined,
    };
  }

  let invoiceId: string | null = hasRealInvoiceId(row.invoice_id) ? row.invoice_id : null;
  // Prefer the cached DocNumber on the DA row — avoids a qboReadInvoice hop on
  // every re-run and is reliable enough that pipeline steps depending on it
  // (supplemental grant/SFC PO#, Drive filename) don't need to fall back to
  // QBO. Set at create time below; older rows may be null and will be
  // backfilled via the lookup block further down.
  let invoiceDocNumber: string | null = row.invoice_doc_number || null;
  if (!invoiceDocNumber && isMainInvoiceDocNumber(invoiceId)) {
    invoiceDocNumber = String(invoiceId).trim();
  }
  // Track the QB customer ref across the pipeline — `row` is an in-memory
  // snapshot and doesn't pick up the UPDATE we issue after the main invoice
  // create, so the supplemental grant/SFC steps need this local copy.
  let customerRef: string | null = row.qb_customer_ref || null;
  let mainInvoiceDriveFileId: string | null = row.invoice_drive_file_id || null;
  try {
    if (invoiceId) {
      try {
        await qboReadInvoice(undefined, invoiceId);
      } catch (err) {
        if (!isQboObjectNotFoundError(err)) throw err;
        console.warn(
          `auto-enrol [${applicationId}] main invoice id ${invoiceId} is stale in QBO; clearing and regenerating`
        );
        invoiceId = null;
        invoiceDocNumber = null;
        mainInvoiceDriveFileId = null;
        await updateRow(appId, {
          invoice_id: null,
          invoice_doc_number: null,
          invoice_drive_file_id: null,
          invoice_drive_web_view_link: null,
        });
      }
    }

    const forInvoice: DaApplicationForInvoice & { enrolment_id?: string } = {
        id: row.id,
        trainee_name: row.trainee_name,
        trainee_email: row.trainee_email,
        course_title: row.course_title,
        course_reference_number: row.course_reference_number,
        course_start_date: toDateOnlyIso(row.course_start_date),
        full_course_fee: row.full_course_fee,
        gst: row.gst,
        skillsfuture_subsidy: row.skillsfuture_subsidy,
        skillsfuture_credit: row.skillsfuture_credit,
        skillsfuture_credit_claim_id: hasIdentifier(row.skillsfuture_credit_claim_id) ? row.skillsfuture_credit_claim_id : null,
        qb_customer_ref: row.qb_customer_ref,
        // Add missing fields with fallback to null or appropriate value
        trainee_id: row.trainee_id ?? null,
        // Decides whether a missing grant means "not yet issued" or "never will be".
        trainee_id_type: row.trainee_id_type ?? null,
        course_end_date: toDateOnlyIso(row.course_end_date),
        course_run_id: row.course_run_id ?? null,
        grant_id: grantId ?? null,
        application_id: row.application_id ?? null,
        bl_grant_id: null,
        bl_amount: null,
        other_grant_id: null,
        other_scheme_code: null,
        other_amount: null,
      enrolment_id: enrolmentReference ?? undefined,
    };

    if (!invoiceId) {
      if (invoiceDocNumber || mainInvoiceDriveFileId || row.invoice_drive_web_view_link) {
        invoiceDocNumber = null;
        mainInvoiceDriveFileId = null;
        await updateRow(appId, {
          invoice_doc_number: null,
          invoice_drive_file_id: null,
          invoice_drive_web_view_link: null,
        });
      }

      // No override here on purpose: forceInvoice bypasses the status and NRIC
      // gates, but it must not be able to bill a WSQ learner the full fee.
      const created = await createDirectApplicationInvoice(forInvoice);
      invoiceId = created.invoiceId;
      invoiceDocNumber = created.docNumber || null;
      customerRef = created.customerRef;
      mainInvoiceDriveFileId = null;

      await updateRow(appId, {
        invoice_id: created.invoiceId,
        invoice_doc_number: invoiceDocNumber,
        qb_customer_ref: created.customerRef,
        auto_enrol_status: 'invoiced',
      });
    } else {
      console.log(`auto-enrol [${applicationId}] reusing existing invoice: ${invoiceId}`);
      // Heal an invoice cut before the row carried its final details — above all
      // one whose SFC line still cites the internal `MANUAL-…` placeholder as an
      // Application ID. Non-blocking: a stale description must not fail the run.
      try {
        const repaired = await repairDirectApplicationInvoiceDescriptions(invoiceId, forInvoice);
        if (repaired) {
          // QuickBooks is corrected; the PDF already archived in Drive is not.
          // uploadInvoicePdfToDrive dedups by filename, so re-uploading would
          // just re-link the stale copy — replacing it is a separate step.
          console.log(
            `auto-enrol [${applicationId}] corrected line descriptions on invoice ${invoiceId} (Drive PDF copy still shows the old text)`
          );
        }
      } catch (e) {
        console.warn(
          `auto-enrol [${applicationId}] could not refresh invoice ${invoiceId} descriptions (non-blocking):`,
          e instanceof Error ? e.message : e
        );
      }
    }
  } catch (err) {
    await markFailed(appId, 'invoice', err);
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: 'failed',
      enrolmentId: enrolmentReference,
      grantId: grantId || undefined,
      error: err instanceof Error ? err.message : String(err),
      failedStep: 'invoice',
    };
  }

  // Upload main invoice PDF to Drive if we haven't yet — or if the previously
  // stored Drive file is missing (deleted/trashed/moved). `driveFileExists`
  // lets the pipeline self-heal stale `invoice_drive_file_id` values.
  const mainDriveFileOk = await driveFileStillPresent(mainInvoiceDriveFileId);
  if (invoiceId && !mainDriveFileOk) {
    try {
      if (!invoiceDocNumber) {
        const existingInvoice = await qboReadInvoice(undefined, invoiceId);
        invoiceDocNumber = existingInvoice.docNumber || null;
        if (invoiceDocNumber) {
          await updateRow(appId, { invoice_doc_number: invoiceDocNumber });
        }
      }

      const pdf = await qboFetchInvoicePdf(undefined, invoiceId);
      const driveUpload = await uploadInvoicePdfToDrive({
        pdf,
        fileName: buildDaInvoicePdfFileName(invoiceDocNumber, invoiceId),
        // Overwrite an older PDF kept under the same invoice number (a re-made invoice).
        overwriteExisting: true,
      });

      await updateRow(appId, {
        invoice_drive_file_id: driveUpload.fileId,
        invoice_drive_web_view_link: driveUpload.webViewLink,
      });
    } catch (err) {
      await markFailed(appId, 'invoice_drive', err);
      return {
        id: appId,
        applicationId,
        success: false,
        finalStatus: 'failed',
        enrolmentId: enrolmentReference,
        grantId: grantId || undefined,
        invoiceId,
        error: err instanceof Error ? err.message : String(err),
        failedStep: 'invoice_drive',
      };
    }
  }

  // Step 4: Send invoice email via QBO proxy (non-fatal; off by default — same as invoice jobs)
  // Only the split grant rows tied to this enrolment should trigger the
  // supplemental Grant invoice. This matches the visible "Grant ID (BL)" and
  // "Grant ID" columns in the admin table, instead of the legacy single
  // da_application.grant_id field.
  const { lines: effectiveGrantLines } = await loadSplitGrantDeductionsFromDb(enrolmentReference);
  const effectiveGrantId = effectiveGrantLines[0]?.grantId?.trim() || '';
  const fallbackGrantId =
    effectiveGrantId ||
    (hasIdentifier(row.bl_grant_id) ? row.bl_grant_id : '') ||
    (hasIdentifier(row.other_grant_id) ? row.other_grant_id : '') ||
    (hasIdentifier(row.grant_id) ? row.grant_id : '');
  const hasVisibleGrantData =
    hasIdentifier(row.bl_grant_id) ||
    toMoney(row.bl_amount) > 0 ||
    hasIdentifier(row.other_grant_id) ||
    hasIdentifier(row.other_scheme_code) ||
    toMoney(row.other_amount) > 0 ||
    toMoney(row.tg_amount) > 0 ||
    (hasIdentifier(row.grant_id) && (toMoney(row.grant_amount) > 0 || toMoney(row.skillsfuture_subsidy) > 0));
  const shouldGenerateGrantInvoice = effectiveGrantLines.length > 0 || hasVisibleGrantData;
  const effectiveSfcClaimId = hasIdentifier(row.skillsfuture_credit_claim_id) ? row.skillsfuture_credit_claim_id : '';
  const shouldGenerateSfcInvoice = hasIdentifier(row.skillsfuture_credit_claim_id) || toMoney(row.skillsfuture_credit) > 0;
  // Names the SFC invoice PDF in Drive — the synthetic `MANUAL-…` placeholder
  // is an internal key, not a reference anyone should see on a filename.
  const sfcReferenceId = effectiveSfcClaimId || realApplicationId(row.application_id) || '';
  const supplementalErrors: { step: string; message: string }[] = [];
  let existingGrantInvoiceId = hasIdentifier(row.grant_invoice_id) ? row.grant_invoice_id : '';
  let existingGrantDriveFileId = hasIdentifier(row.grant_invoice_drive_file_id) ? row.grant_invoice_drive_file_id : '';
  let existingSfcInvoiceId = hasIdentifier(row.sfc_invoice_id) ? row.sfc_invoice_id : '';
  let existingSfcDriveFileId = hasIdentifier(row.sfc_invoice_drive_file_id) ? row.sfc_invoice_drive_file_id : '';

  if (shouldGenerateGrantInvoice && existingGrantInvoiceId) {
    try {
      await qboReadInvoice(undefined, existingGrantInvoiceId);
    } catch (err) {
      // Only a confirmed "Object Not Found" means the stored id is stale. Any
      // other QBO error (auth, 5xx, timeout) tells us nothing about the
      // invoice, so keep the id and carry on — rethrowing here aborted the
      // whole pipeline run, main invoice and email included.
      if (!isQboObjectNotFoundError(err)) {
        console.warn(
          `auto-enrol [${applicationId}] could not verify grant invoice ${existingGrantInvoiceId} in QBO; keeping it:`,
          err instanceof Error ? err.message : err
        );
      } else {
        console.warn(
          `auto-enrol [${applicationId}] grant invoice id ${existingGrantInvoiceId} is stale in QBO; clearing and regenerating`
        );
        existingGrantInvoiceId = '';
        existingGrantDriveFileId = '';
        await updateRow(appId, {
          grant_invoice_id: null,
          grant_invoice_drive_file_id: null,
          grant_invoice_drive_web_view_link: null,
        });
      }
    }
  }

  if (shouldGenerateSfcInvoice && existingSfcInvoiceId) {
    try {
      await qboReadInvoice(undefined, existingSfcInvoiceId);
    } catch (err) {
      // Same reasoning as the grant-invoice check above: only a confirmed
      // "Object Not Found" clears the stored id.
      if (!isQboObjectNotFoundError(err)) {
        console.warn(
          `auto-enrol [${applicationId}] could not verify sfc invoice ${existingSfcInvoiceId} in QBO; keeping it:`,
          err instanceof Error ? err.message : err
        );
      } else {
        console.warn(`auto-enrol [${applicationId}] sfc invoice id ${existingSfcInvoiceId} is stale in QBO; clearing and regenerating`);
        existingSfcInvoiceId = '';
        existingSfcDriveFileId = '';
        await updateRow(appId, {
          sfc_invoice_id: null,
          sfc_invoice_drive_file_id: null,
          sfc_invoice_drive_web_view_link: null,
        });
      }
    }
  }

  // Resolve main invoice DocNumber so we can pass it as PO# on the supplemental
  // grant and SFC invoices. Skipped if neither supplemental invoice is needed
  // or if we already know the DocNumber from the create step above.
  if (
    invoiceId &&
    !invoiceDocNumber &&
    (shouldGenerateGrantInvoice || shouldGenerateSfcInvoice)
  ) {
    try {
      const existingInvoice = await qboReadInvoice(undefined, invoiceId);
      invoiceDocNumber = existingInvoice.docNumber || null;
      if (invoiceDocNumber) {
        await updateRow(appId, { invoice_doc_number: invoiceDocNumber });
      }
    } catch (err) {
      await markFailed(appId, 'invoice_lookup', err);
      return {
        id: appId,
        applicationId,
        success: false,
        finalStatus: 'failed',
        enrolmentId: enrolmentReference,
        grantId: grantId || undefined,
        invoiceId,
        error: err instanceof Error ? err.message : String(err),
        failedStep: 'invoice_lookup',
      };
    }
  }

  if ((shouldGenerateGrantInvoice || shouldGenerateSfcInvoice) && !invoiceDocNumber) {
    const err = new Error(
      `Cannot create or update Grant/SFC invoices without the main tax invoice number. ` +
      `Expected a TC invoice number like TC26-0430-119707 for DA application ${applicationId}.`
    );
    await markFailed(appId, 'invoice_lookup', err);
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: 'failed',
      enrolmentId: enrolmentReference,
      grantId: grantId || undefined,
      invoiceId: invoiceId || undefined,
      error: err.message,
      failedStep: 'invoice_lookup',
    };
  }

  if (invoiceDocNumber && shouldGenerateGrantInvoice && existingGrantInvoiceId) {
    try {
      await ensureQboInvoicePurchaseOrder(existingGrantInvoiceId, invoiceDocNumber, 'grant');
    } catch (err) {
      await markFailed(appId, 'grant_invoice_po', err);
      supplementalErrors.push({
        step: 'grant_invoice_po',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (invoiceDocNumber && shouldGenerateSfcInvoice && existingSfcInvoiceId) {
    try {
      await ensureQboInvoicePurchaseOrder(existingSfcInvoiceId, invoiceDocNumber, 'sfc');
    } catch (err) {
      await markFailed(appId, 'sfc_invoice_po', err);
      supplementalErrors.push({
        step: 'sfc_invoice_po',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Step 4a: Supplemental Grant invoice in QuickBooks (staff-only, not emailed).
  //   DocNumber = Baseline grant_id from ssg_grants. Line items = one per grant
  //   scheme (BL + Non-BL), positive amounts, OOS tax. PO# references back to
  //   the main tax invoice.
  if (shouldGenerateGrantInvoice && !existingGrantInvoiceId) {
    try {
      const grantInvoice = await createDirectApplicationGrantInvoice({
        enrolmentId: enrolmentReference,
        mainInvoiceDocNumber: invoiceDocNumber,
        courseReferenceNumber: row.course_reference_number ?? null,
        fallbackGrantId: fallbackGrantId || null,
        fallbackTotalAmount: toMoney(row.tg_amount) || toMoney(row.grant_amount) || toMoney(row.skillsfuture_subsidy),
        fallbackBlGrantId: hasIdentifier(row.bl_grant_id) ? row.bl_grant_id : null,
        fallbackBlAmount: toMoney(row.bl_amount),
        fallbackOtherGrantId: hasIdentifier(row.other_grant_id) ? row.other_grant_id : null,
        fallbackOtherSchemeCode: hasIdentifier(row.other_scheme_code) ? row.other_scheme_code : null,
        fallbackOtherAmount: toMoney(row.other_amount),
      });

      if (grantInvoice) {
        await updateRow(appId, { grant_invoice_id: grantInvoice.invoiceId });
        // Its number too, on the application and on the billing row Finance's All Course Runs reads.
        await recordDaInvoiceNumber(appId, enrolmentReference, 'grant', grantInvoice.docNumber);
        existingGrantInvoiceId = grantInvoice.invoiceId;

        const grantDriveFileOk = await driveFileStillPresent(existingGrantDriveFileId);
        if (!grantDriveFileOk) {
          const grantPdf = await qboFetchInvoicePdf(undefined, grantInvoice.invoiceId);
          const grantDriveUpload = await uploadInvoicePdfToDrive({
            pdf: grantPdf,
            fileName: buildDaGrantInvoicePdfFileName(grantInvoice.docNumber),
          });
          await updateRow(appId, {
            grant_invoice_drive_file_id: grantDriveUpload.fileId,
            grant_invoice_drive_web_view_link: grantDriveUpload.webViewLink,
          });
          existingGrantDriveFileId = grantDriveUpload.fileId;
        }
      }
    } catch (err) {
      await markFailed(appId, 'grant_invoice', err);
      supplementalErrors.push({
        step: 'grant_invoice',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (
    shouldGenerateGrantInvoice &&
    existingGrantInvoiceId &&
    !(await driveFileStillPresent(existingGrantDriveFileId))
  ) {
    // Recovery path — QB invoice already exists but Drive upload never ran.
    try {
      const grantPdf = await qboFetchInvoicePdf(undefined, existingGrantInvoiceId);
      const grantDriveUpload = await uploadInvoicePdfToDrive({
        pdf: grantPdf,
        fileName: buildDaGrantInvoicePdfFileName(fallbackGrantId || row.grant_id || 'grant'),
      });
      await updateRow(appId, {
        grant_invoice_drive_file_id: grantDriveUpload.fileId,
        grant_invoice_drive_web_view_link: grantDriveUpload.webViewLink,
      });
      existingGrantDriveFileId = grantDriveUpload.fileId;
    } catch (err) {
      await markFailed(appId, 'grant_invoice_drive', err);
      supplementalErrors.push({
        step: 'grant_invoice_drive',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Step 4b: Supplemental SFC invoice in QuickBooks (staff-only, not emailed).
  //   DocNumber = SSG claim id. Single positive line, OOS tax.
  //   Terms = none; DueDate = course end + 30 days. PO# = main invoice DocNumber.
  if (shouldGenerateSfcInvoice && !existingSfcInvoiceId) {
    try {
      const sfcInvoice = await createDirectApplicationSfcInvoice({
        enrolmentId: enrolmentReference,
        mainInvoiceDocNumber: invoiceDocNumber,
        sfcClaimId: effectiveSfcClaimId,
        applicationId: row.application_id ?? null,
        fallbackAmount: toMoney(row.skillsfuture_credit),
      });

      if (sfcInvoice) {
        await updateRow(appId, { sfc_invoice_id: sfcInvoice.invoiceId });
        await recordDaInvoiceNumber(appId, enrolmentReference, 'sfc', sfcInvoice.docNumber);
        existingSfcInvoiceId = sfcInvoice.invoiceId;

        const sfcDriveFileOk = await driveFileStillPresent(existingSfcDriveFileId);
        if (!sfcDriveFileOk) {
          const sfcPdf = await qboFetchInvoicePdf(undefined, sfcInvoice.invoiceId);
          const sfcDriveUpload = await uploadInvoicePdfToDrive({
            pdf: sfcPdf,
            fileName: buildDaSfcInvoicePdfFileName(sfcInvoice.docNumber),
          });
          await updateRow(appId, {
            sfc_invoice_drive_file_id: sfcDriveUpload.fileId,
            sfc_invoice_drive_web_view_link: sfcDriveUpload.webViewLink,
          });
          existingSfcDriveFileId = sfcDriveUpload.fileId;
        }
      }
    } catch (err) {
      await markFailed(appId, 'sfc_invoice', err);
      supplementalErrors.push({
        step: 'sfc_invoice',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (
    shouldGenerateSfcInvoice &&
    existingSfcInvoiceId &&
    !(await driveFileStillPresent(existingSfcDriveFileId))
  ) {
    // Recovery path — QB invoice already exists but Drive upload never ran.
    try {
      const sfcPdf = await qboFetchInvoicePdf(undefined, existingSfcInvoiceId);
      const sfcDriveUpload = await uploadInvoicePdfToDrive({
        pdf: sfcPdf,
        fileName: buildDaSfcInvoicePdfFileName(sfcReferenceId || 'sfc'),
      });
      await updateRow(appId, {
        sfc_invoice_drive_file_id: sfcDriveUpload.fileId,
        sfc_invoice_drive_web_view_link: sfcDriveUpload.webViewLink,
      });
      existingSfcDriveFileId = sfcDriveUpload.fileId;
    } catch (err) {
      await markFailed(appId, 'sfc_invoice_drive', err);
      supplementalErrors.push({
        step: 'sfc_invoice_drive',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // (Calendar now runs before the invoice block above, so that an invoice
  // failure can no longer cost the learner their calendar invite.)

  // Step 6: Create Native Enrolment in the LMS
  try {
    await createNativeEnrolmentForPipeline(appId);
  } catch (err) {
    console.warn(
      `⚠️  auto-enrol [${applicationId}] native enrolment creation failed (non-fatal):`,
      err instanceof Error ? err.message : err
    );
  }

  try {
    await syncDaMainInvoiceToBillingHistory(appId);
  } catch (err) {
    await markFailed(appId, 'billing_history_sync', err);
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: 'failed',
      enrolmentId: enrolmentReference,
      grantId: grantId || undefined,
      invoiceId: invoiceId || undefined,
      error: err instanceof Error ? err.message : String(err),
      failedStep: 'billing_history_sync',
    };
  }

  // Send the main tax invoice email AFTER the invoice_jobs row exists, so
  // the UPDATE that stamps invoice_sent_at actually finds its row.
  // Why: syncDaMainInvoiceToBillingHistory is what first inserts the
  // invoice_jobs row keyed by qbo_invoice_id; sending earlier means the
  // UPDATE matches 0 rows and the EMAIL column in the DA admin view stays
  // greyed out even though QBO did deliver the email.
  if (row.trainee_email && invoiceId) {
    // While the TMS emails the invoice itself (lib/directApplicationInvoiceEmailRule.ts: once the claim ID
    // is checked, Cc the Finance team), QuickBooks must not send a second copy.
    const tmsEmailsInvoice = await import('./orderIntake/orderIntakeSettings')
      .then((m) => m.loadOrderIntakeSettings()).then((s) => s.daInvoiceEmailEnabled).catch(() => false);
    const shouldSend =
      !tmsEmailsInvoice &&
      !options?.suppressInvoiceEmail &&
      autoSendInvoiceEmail &&
      (options?.sendInvoiceEmail || shouldSendQboInvoiceEmailFromQuickBooks());
    if (shouldSend) {
      try {
        await callInvoiceSend(invoiceId, row.trainee_email);
        await pool.query(
          `UPDATE public.invoice_jobs
              SET invoice_sent_at = COALESCE(invoice_sent_at, now()),
                  invoice_sent_to = COALESCE(invoice_sent_to, $2),
                  updated_at = now()
            WHERE qbo_invoice_id = $1`,
          [String(invoiceId).trim(), String(row.trainee_email).trim()]
        ).catch(() => {});
      } catch (err) {
        console.warn(
          `⚠️  auto-enrol [${applicationId}] invoice send failed (non-fatal):`,
          err instanceof Error ? err.message : err
        );
      }
    } else {
      const reason = tmsEmailsInvoice
        ? '(the TMS emails it after the run: Order Enrolment Emails → Invoice to Learner)'
        : options?.suppressInvoiceEmail
        ? '(suppressed for manual generate / cron sweep)'
        : !autoSendInvoiceEmail
          ? '(auto_send_invoice_email toggle is OFF in DA admin view)'
          : '— set QBO_SEND_INVOICE_EMAIL=true to send';
      console.log(`ℹ️  auto-enrol [${applicationId}] skipping invoice email ${reason}`);
    }
  }

  if (supplementalErrors.length > 0) {
    return {
      id: appId,
      applicationId,
      success: false,
      finalStatus: 'failed',
      enrolmentId: enrolmentReference,
      grantId: grantId || undefined,
      invoiceId,
      error: supplementalErrors.map(e => `${e.step}: ${e.message}`).join(' | '),
      failedStep: supplementalErrors[0]?.step,
    };
  }

  // Everything the pipeline set out to do is done. Any message left over from a
  // step that was later recovered — an SSG TGS-403 during the retries, a QBO
  // hiccup on a first attempt — describes history, not this row's state, and
  // leaving it behind marks a finished application as needing attention. That
  // is why nearly every completed row was showing "see note".
  await updateRow(appId, { auto_enrol_error: null });

  return {
    id: appId,
    applicationId,
    success: true,
    finalStatus: 'invoiced',
    enrolmentId: enrolmentReference,
    grantId: grantId || undefined,
    invoiceId,
  };
}

// ---------------------------------------------------------------------------
// Bulk pipeline
// ---------------------------------------------------------------------------

/** Shared by manual, scheduled and invoice flows; prevents overlapping SSG/QBO writes. */
export async function processDirectApplication(
  appId: string,
  sharedCtx?: SSGContext,
  options?: Parameters<typeof processDirectApplicationUnlocked>[2]
): Promise<DaPipelineResult> {
  const { withDaLock } = await import('./daAutomationLock');
  const result = await withDaLock(pool, `application:${appId}`, async () => {
    try {
      // Stopped on the Execution tab: nothing is sent and the row is left as it is, until Resume.
      if (await isStopped(`da:${appId}`)) {
        return { id: appId, applicationId: '', success: false, skipped: true, finalStatus: 'pending' as const, error: STOPPED_REASON, failedStep: 'stopped' };
      }
      if (options?.onlyUnenrolled) {
        const existing = await pool.query('SELECT application_id, enrolment_id FROM da_application WHERE id = $1', [appId]);
        if (String(existing.rows[0]?.enrolment_id || '').trim()) {
          return { id: appId, applicationId: existing.rows[0].application_id, success: true, skipped: true,
            finalStatus: 'enroled' as const, enrolmentId: existing.rows[0].enrolment_id, failedStep: 'already_enrolled' };
        }
      }
      const before = (await pool.query(
        `SELECT enrolment_id, auto_enrol_status::text AS status, auto_enrol_error AS error FROM da_application WHERE id = $1`, [appId],
      ).catch(() => ({ rows: [] as any[] }))).rows[0] ?? null;
      // Every enrolment result goes to Finance to check (user rule, 2026-12-17), once, when this run changed it.
      let reported = false;
      const report = async (result: DaPipelineResult) => {
        const outcome = daEnrolmentOutcome(result);
        if (reported || !outcome || !daEnrolmentResultIsNew(
          before && { enrolmentId: isRealSsgEnrolmentId(before.enrolment_id) ? before.enrolment_id : null, status: before.status, error: before.error },
          result, outcome)) return;
        reported = true;
        const sent = await reportDaEnrolmentResult(appId, result);
        // Not sent (no Finance address, Gmail not set up, or the send failed): leave it open so the next call tries again
        // (the final call below in this run, then the next run). A sent or already-sent result is closed.
        if (sent.email.startsWith('skipped') || sent.email.startsWith('failed')) {
          reported = false;
          console.warn(`[da-enrolment-result] ${appId} not sent yet: ${sent.email}`);
        }
      };
      const result = await processDirectApplicationUnlocked(appId, sharedCtx, options, report);
      // Every exit path must persist its real final status, not leave 'pending'.
      if (result.failedStep !== 'load') {
        await updateRow(appId, { auto_enrol_status: result.finalStatus });
      }
      await report(result);
      return result;
    } catch (error) {
      await markFailed(appId, 'unexpected', error);
      return { id: appId, applicationId: '', success: false, finalStatus: 'failed' as const,
        error: error instanceof Error ? error.message : String(error), failedStep: 'unexpected' };
    }
  });
  return result ?? { id: appId, applicationId: '', success: false, skipped: true,
    finalStatus: 'pending', error: 'Already processing in another manual or automatic run', failedStep: 'busy' };
}

export async function bulkProcessDirectApplications(
  appIds: string[], options?: { onlyUnenrolled?: boolean }
): Promise<DaPipelineResult[]> {
  const results: DaPipelineResult[] = [];
  appIds = [...new Set(appIds)];
  if (appIds.length === 0) return results;

  let sharedCtx: SSGContext | undefined;
  try {
    sharedCtx = await loadSsgContext();
  } catch (err) {
    console.error('❌ auto-enrol: failed to load SSG context, falling back to per-row loads:', err);
  }

  for (let i = 0; i < appIds.length; i += BATCH_SIZE) {
    const batch = appIds.slice(i, i + BATCH_SIZE);
    for (const appId of batch) {
      if (await runStopRequested()) return results;   // this run was stopped: the rest waits for the next one
      try {
        const result = await processDirectApplication(appId, sharedCtx, { sendInvoiceEmail: true, ...options });
        results.push(result);
      } catch (err) {
        console.error(`❌ auto-enrol [${appId}] unexpected error:`, err);
        results.push({
          id: appId,
          applicationId: '',
          success: false,
          finalStatus: 'failed',
          error: err instanceof Error ? err.message : String(err),
          failedStep: 'unknown',
        });
      }
    }
  }

  const succeeded = results.filter(r => r.success).length;
  console.log(`✅ auto-enrol batch complete: ${succeeded}/${results.length} succeeded`);

  return results;
}

/**
 * Creates Native Enrolment (enrollment and app_user) records inside the LMS from a DA application.
 */
export async function createNativeEnrolmentFromDA(record: any, dbPool: any) {
  if (!record.course_run_id || !record.trainee_id || !record.trainee_email) return null;
  try {
    // Look up the course_id from course_run
    // DA record.course_run_id often contains the external string ID (e.g. TGS-...)
    // rather than the internal UUID. We check both.
    const runRes = await dbPool.query(
      `SELECT id as internal_id, course_id FROM course_run 
       WHERE (id::text = $1 OR course_run_id = $1) AND is_deleted IS NOT TRUE LIMIT 1`,
      [record.course_run_id]
    );

    const internalRunId = runRes.rows[0]?.internal_id;
    const courseId = runRes.rows[0]?.course_id;
    if (!courseId || !internalRunId) {
      console.warn(`⚠️ [DA] Could not find course_run for ID: ${record.course_run_id}`);
      return null;
    }

    // We must ensure the user has an app_user and learner_profile
    // Look up by email first
    const existingUser = await dbPool.query(
      `SELECT id FROM app_user WHERE LOWER(email) = LOWER($1) OR LOWER(secondary_email) = LOWER($1) LIMIT 1`,
      [record.trainee_email]
    );

    let userId = existingUser.rows[0]?.id;

    if (!userId) {
      // Create user if they don't exist, using empty password hash, we can let them reset it
      const newUser = await dbPool.query(
        `INSERT INTO app_user (id, email, full_name, password_hash, account_status, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, '', 'active', NOW(), NOW())
         RETURNING id`,
        [record.trainee_email.toLowerCase(), record.trainee_name || '']
      );
      userId = newUser.rows[0].id;

      await dbPool.query(`INSERT INTO user_role_map (user_id, role) VALUES ($1, 'Learner') ON CONFLICT DO NOTHING`, [userId]);
      await dbPool.query(`INSERT INTO learner_profile (user_id, nric, tel) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [userId, record.trainee_id, record.trainee_phone || '']
      );
    }

    const ssgEnrolmentReference = isRealSsgEnrolmentId(record.enrolment_id)
      ? String(record.enrolment_id).trim()
      : null;

    const { rows } = await dbPool.query(
      `INSERT INTO enrollment (
          id, user_id, course_id, course_run_id, progress_percent, payment_status, 
          assessment_status, enrolment_status, enrolment_date, email, nric,
          enrolment_id, course_reference, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, $3, 0, 'Unpaid', 'Pending', 'Confirmed', CURRENT_DATE, $4, $5, $6, $7, NOW(), NOW())
       ON CONFLICT (user_id, course_run_id) DO UPDATE SET
          enrolment_status = 'Confirmed',
          enrolment_id = COALESCE(EXCLUDED.enrolment_id, enrollment.enrolment_id),
          email = COALESCE(EXCLUDED.email, enrollment.email),
          nric = COALESCE(EXCLUDED.nric, enrollment.nric),
          course_reference = COALESCE(EXCLUDED.course_reference, enrollment.course_reference),
          updated_at = NOW()
       RETURNING id`,
      [
        userId,
        courseId,
        internalRunId,
        record.trainee_email,
        record.trainee_id,
        ssgEnrolmentReference,
        record.course_reference_number || null
      ]
    );

    const enrolmentId = rows[0]?.id;

    // Preserve the real SSG ENR-... reference on the DA row if we already
    // have one. `MANUAL` is only a fallback marker for manual/native-only
    // rows that do not have an SSG enrolment reference to keep.
    if (record.application_id) {
      let preservedEnrolmentId = ssgEnrolmentReference;

      if (!preservedEnrolmentId) {
        const currentDaRes = await dbPool.query(
          `SELECT enrolment_id FROM da_application WHERE application_id = $1 LIMIT 1`,
          [record.application_id]
        );
        const currentDaEnrolmentId = currentDaRes.rows[0]?.enrolment_id;
        if (isRealSsgEnrolmentId(currentDaEnrolmentId)) {
          preservedEnrolmentId = String(currentDaEnrolmentId).trim();
        }
      }

      await dbPool.query(
        `UPDATE da_application
         SET enrolment_status = 'Confirmed',
             enrolment_id = COALESCE(NULLIF(enrolment_id, ''), $1)
         WHERE application_id = $2`,
        [preservedEnrolmentId || (enrolmentId ? 'MANUAL' : null), record.application_id]
      );
    }

    return enrolmentId || true;
  } catch (err) {
    console.error(`❌ createNativeEnrolmentFromDA failed:`, err);
    return null;
  }
}
