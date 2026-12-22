import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureCompanyApplicationsTable } from '../../../lib/companyApplicationsTable';
import {
  finaliseAutoEnrolStatus,
  processCompanyApplication,
  runOrderFlowFor,
  sweepGrantsByCourseRunForApplications,
} from '../../../lib/autoEnrolCompanyApplications';
import { generateInvoicesForApplications } from '../../../lib/quickbooks/createCompanyApplicationInvoice';
import { sendCompanyApplicationInvoiceEmails } from '../../../lib/quickbooks/sendCompanyApplicationInvoiceEmails';
import { escalateCompanyInvoiceFailures } from '../../../lib/orderIntake/orderIntake';
import { companyStopKeySql, notStoppedSql, withoutStoppedCompanyApplications } from '../../../lib/sop/workflowStop';

export const config = {
  maxDuration: 300,
  api: { responseLimit: false },
};

const DEFAULT_LIMIT = 25;
const STALE_AFTER_MINUTES = 30;
const LOCK_KEY = 'auto-resume-company-applications';

type ResumeResult = {
  success: boolean;
  considered: number;
  processed: number;
  enroled: number;
  granted: number;
  failed: number;
  invoice: {
    generated: number;
    skippedAlreadyInvoiced: number;
    skippedNotEnrolled: number;
    skippedAwaitingGrants: number;
    failed: number;
  } | null;
  email: {
    sent: number;
    skippedAlreadySent: number;
    skippedMissingEmail: number;
    skippedNoInvoice: number;
    skippedNotVerified: number;
    failed: number;
    toggleDisabled?: boolean;
  } | null;
  message?: string;
  errors: Array<{ id: string; error: string }>;
};

const globals = globalThis as unknown as { __caResumeRunning?: boolean };
if (globals.__caResumeRunning === undefined) globals.__caResumeRunning = false;

async function findStaleCompanyApplicationIds(limit: number): Promise<string[]> {
  await ensureCompanyApplicationsTable();

  const result = await pool.query(
    `SELECT id::text
      FROM public.company_application
      WHERE updated_at < now() - ($1::int * interval '1 minute')
        AND ca_cancelled_at IS NULL
        AND ${await notStoppedSql(companyStopKeySql('company_application'))}
        AND (
             LOWER(COALESCE(auto_enrol_status, '')) IN ('pending', 'pending_tpg_verification', 'enroled', 'grant_found')
          OR (LOWER(COALESCE(auto_enrol_status, '')) = 'failed' AND COALESCE(enrolment_id, '') <> '')
          -- "TGS-407 Course run not found" for a run that is brand new: SSG
          -- had not finished registering it (seen 17 Nov 2026 — run 1488902
          -- created 09:39, enrolment rejected 09:45, run fine in SSG later), or
          -- the learners were uploaded before the run existed at all.
          -- SSG's enrolment side only sees a new run the NEXT DAY: 1488902's
          -- learners all enrolled on 18 Nov, and run 1513627 (created 30 Nov
          -- 16:47) was still TGS-407 at 17:16. The old 2-hour window always
          -- closed before SSG caught up. So keep retrying while the run is
          -- under 3 days old and its class has not ended, at most once every
          -- 2 hours per row (each try is one SSG call). Older runs or finished
          -- classes wait for a human — there TGS-407 is a real problem.
          OR (
               LOWER(COALESCE(auto_enrol_status, '')) = 'failed'
           AND COALESCE(enrolment_id, '') = ''
           AND auto_enrol_error ILIKE '%TGS-407%'
           AND updated_at < now() - interval '2 hours'
           AND EXISTS (
                 SELECT 1 FROM public.course_run cr
                  WHERE cr.course_run_id::text = TRIM(company_application.course_run_id)
                    AND COALESCE(cr.is_deleted, false) = false
                    AND cr.created_at > now() - interval '3 days'
                    AND (cr.end_date IS NULL OR cr.end_date >= now() - interval '1 day')
               )
          )
        )
        AND (
             COALESCE(enrolment_id, '') = ''
          OR COALESCE(calendar_added, false) = false
          OR (
               COALESCE(enrolment_id, '') <> ''
           AND COALESCE(grant_id, '') = ''
           AND COALESCE(grant_ineligible, false) = false
             )
          OR COALESCE(invoice_id, '') = ''
          OR LOWER(COALESCE(auto_enrol_status, '')) IN ('pending', 'pending_tpg_verification', 'failed')
        )
      ORDER BY updated_at ASC
      LIMIT $2`,
    [STALE_AFTER_MINUTES, limit]
  );

  return result.rows.map((r: any) => String(r.id));
}

async function withResumeLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const client = await pool.connect();
  let locked = false;
  try {
    const lockRes = await client.query(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS locked`,
      [LOCK_KEY]
    );
    locked = !!lockRes.rows[0]?.locked;
    if (!locked) return null;
    return await fn();
  } finally {
    if (locked) {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [LOCK_KEY]).catch(() => {});
    }
    client.release();
  }
}

export async function runAutomation(limit = DEFAULT_LIMIT): Promise<ResumeResult> {
  if (globals.__caResumeRunning) {
    return {
      success: false,
      considered: 0,
      processed: 0,
      enroled: 0,
      granted: 0,
      failed: 0,
      invoice: null,
      email: null,
      message: 'Skipped: another company application resume run is already in progress.',
      errors: [],
    };
  }

  globals.__caResumeRunning = true;
  try {
    const result = await withResumeLock(async (): Promise<ResumeResult> => {
      const ids = await findStaleCompanyApplicationIds(Math.max(1, Math.min(limit, 100)));
      if (ids.length === 0) {
        return {
          success: true,
          considered: 0,
          processed: 0,
          enroled: 0,
          granted: 0,
          failed: 0,
          invoice: null,
          email: null,
          message: 'No stale company application rows found.',
          errors: [],
        };
      }

      console.log(`[ca-resume] Resuming ${ids.length} stale company application row(s): ${ids.join(', ')}`);

      const rowResults: Awaited<ReturnType<typeof processCompanyApplication>>[] = [];
      const errors: Array<{ id: string; error: string }> = [];

      for (const id of ids) {
        try {
          rowResults.push(await processCompanyApplication(id));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          errors.push({ id, error: message });
          rowResults.push({
            id,
            success: false,
            finalStatus: 'failed',
            error: message,
          });
        }
      }

      try {
        await sweepGrantsByCourseRunForApplications(ids);
      } catch (err) {
        console.warn('[ca-resume] Grant sweep failed after resume:', err instanceof Error ? err.message : err);
      }

      await runOrderFlowFor(ids, 'company application recovery');

      let invoice: ResumeResult['invoice'] = null;
      try {
        // Invoice whole classes, not just the rows this batch happened to pick.
        // The batch is capped (LIMIT), so one classmate can be picked while
        // another is not — and the invoice was cut for half the company, leaving
        // the other learner to get a SECOND invoice on a later pass (Paula's
        // Choice, run 1425027, 20 Nov 2026). Pull in every active, unbilled
        // classmate of the same employer + run; the invoice step still holds
        // the whole group if any of them is not ready.
        const classmates = await pool.query(
          `SELECT o.id::text AS id
             FROM public.company_application o
             JOIN public.company_application s
               ON LOWER(TRIM(o.employer_uen)) = LOWER(TRIM(s.employer_uen))
              AND TRIM(o.course_run_id)       = TRIM(s.course_run_id)
            WHERE s.id = ANY($1::uuid[])
              AND COALESCE(TRIM(s.employer_uen), '') <> ''
              AND COALESCE(TRIM(s.course_run_id), '') <> ''
              AND o.ca_cancelled_at IS NULL
              AND COALESCE(o.invoice_id, '') = ''
              AND COALESCE(o.billed_manually, false) = false`,
          [ids]
        );
        const invoiceIds = await withoutStoppedCompanyApplications(Array.from(new Set([...ids, ...classmates.rows.map((r: any) => String(r.id))])));
        const summary = await generateInvoicesForApplications(invoiceIds);
        invoice = {
          generated: summary.generated,
          skippedAlreadyInvoiced: summary.skippedAlreadyInvoiced,
          skippedNotEnrolled: summary.skippedNotEnrolled,
          skippedAwaitingGrants: summary.skippedAwaitingGrants,
          failed: summary.failed,
        };
        // A website order's learners: Needs attention, escalation E5 (Company Subflow → Invoices made? → No).
        if (summary.failed > 0) await escalateCompanyInvoiceFailures(invoiceIds, summary.errors);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[ca-resume] Invoice sweep crashed:', err);
        errors.push({ id: 'invoice_sweep', error: message });
      }

      let email: ResumeResult['email'] = null;
      try {
        const emailSummary = await sendCompanyApplicationInvoiceEmails(ids, { holdPendingSfec: true });
        email = {
          sent: emailSummary.sent,
          skippedAlreadySent: emailSummary.skippedAlreadySent,
          skippedMissingEmail: emailSummary.skippedMissingEmail,
          skippedNoInvoice: emailSummary.skippedNoInvoice,
          skippedNotVerified: emailSummary.skippedNotVerified,
          failed: emailSummary.failed,
          toggleDisabled: emailSummary.toggleDisabled,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[ca-resume] Invoice email sweep crashed:', err);
        errors.push({ id: 'email_sweep', error: message });
      }

      await finaliseAutoEnrolStatus(ids);

      const enroled = rowResults.filter(r => !!r.enrolmentId).length;
      const granted = rowResults.filter(r => !!r.grantId).length;
      const failed = rowResults.filter(r => !r.success).length + errors.filter(e => !ids.includes(e.id)).length;

      return {
        success: true,
        considered: ids.length,
        processed: rowResults.length,
        enroled,
        granted,
        failed,
        invoice,
        email,
        errors,
      };
    });

    if (result) return result;
    return {
      success: false,
      considered: 0,
      processed: 0,
      enroled: 0,
      granted: 0,
      failed: 0,
      invoice: null,
      email: null,
      message: 'Skipped: another process is already resuming company applications.',
      errors: [],
    };
  } finally {
    globals.__caResumeRunning = false;
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const expectedKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  const apiKey = req.headers['x-api-key'] || req.query.apiKey || req.body?.authKey;
  if (expectedKey && apiKey !== expectedKey && !req.headers['x-internal-scheduler']) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  try {
    const limit = Number(req.body?.limit ?? req.query.limit ?? DEFAULT_LIMIT);
    const result = await runAutomation(Number.isFinite(limit) ? limit : DEFAULT_LIMIT);
    return res.status(200).json(result);
  } catch (err) {
    console.error('[ca-resume] Fatal error:', err);
    return res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}
