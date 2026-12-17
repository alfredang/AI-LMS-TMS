import { isServiceRequest } from '@lib/auth/serviceKey';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import crypto from 'crypto';
import { CertificateIssueError, issueCertificate } from '../../../lib/services/certificateDelivery';
import { getCertificateAttendanceThreshold } from '../../../lib/services/certificateIssuance';
import { REGISTERED_LEARNER_JOIN_SQL } from '../../../lib/learner/registeredLearner';

// Fail closed: accept server-side secrets only. NEXT_PUBLIC_* values are baked
// into the public JS bundle and must never act as an API key; with no key
// configured, a per-boot random UUID makes every comparison fail.
const SCHEDULER_SECRET =
  process.env.SCHEDULER_SECRET ||
  process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT ||
  globalThis.crypto.randomUUID();


// ── Global in-flight lock ─────────────────────────────────────────────────────
// Prevents two concurrent runAutomation() calls (e.g. cron + manual "Run Now",
// or two Turbopack module instances) from processing the same learners.
// Hoisted onto globalThis so all module instances share the same flag.
const g = globalThis as unknown as { __certAutomationRunning?: boolean };
if (g.__certAutomationRunning === undefined) g.__certAutomationRunning = false;

/**
 * Ensures the auto_create_certificates_log table exists.
 */
async function ensureLogTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS auto_create_certificates_log (
            id SERIAL PRIMARY KEY,
            run_id TEXT NOT NULL,
            course_run_id TEXT,
            course_title TEXT,
            course_code TEXT,
            learner_name TEXT,
            learner_email TEXT,
            nric TEXT,
            certificate_url TEXT,
            status TEXT NOT NULL,
            error_message TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        )
    `);
    // Ensure learner_email column exists for older tables
    await pool.query(`ALTER TABLE auto_create_certificates_log ADD COLUMN IF NOT EXISTS learner_email TEXT`);
}

/**
 * Logs an entry to the database.
 */
async function logResult(
    runId: string,
    status: 'created' | 'skipped' | 'error',
    details: {
        courseRunId?: string;
        courseTitle?: string;
        courseCode?: string;
        learnerName?: string;
        learnerEmail?: string;
        nric?: string;
        certificateUrl?: string;
        errorMessage?: string;
    }
) {
    await pool.query(`
        INSERT INTO auto_create_certificates_log
        (run_id, course_run_id, course_title, course_code, learner_name, learner_email, nric, certificate_url, status, error_message)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `, [
        runId,
        details.courseRunId || null,
        details.courseTitle || null,
        details.courseCode || null,
        details.learnerName || null,
        details.learnerEmail || null,
        details.nric || null,
        details.certificateUrl || null,
        status,
        details.errorMessage || null
    ]);
}

export async function runAutomation(targetDate?: string) {
    // ── Duplicate-run guard ────────────────────────────────────────────────
    // If another invocation is already in progress, bail out immediately.
    if (g.__certAutomationRunning) {
        console.warn('[auto-create-certificates] Another run is already in progress — skipping this invocation to prevent duplicate emails.');
        return { success: false, message: 'Skipped — another run is already in progress' };
    }
    g.__certAutomationRunning = true;

    try {
    return await _runAutomationInner(targetDate);
    } finally {
        g.__certAutomationRunning = false;
    }
}

/**
 * Certificate Subflow (user rule, 2026-12-17: "send the Certificate of Achievement as long as the learner
 * meets 60% of the attendance, ignore assessment, for all classes ended on the day"). Daily at 6:30 PM SGT:
 * every class member of a funded (TGS) class whose last day is today (or `targetDate`), not Cancelled, who
 * attended at least the minimum share of the sessions where attendance was taken (Company Settings, default
 * 60%) and has no certificate yet gets the Certificate of Achievement (the Company Settings template) and the
 * Congratulations and Certificate email. Assessment is not checked. The chart: CERTIFICATE_SUBFLOW_PHASES.
 */
async function _runAutomationInner(targetDate?: string) {
    await ensureLogTable();
    await ensureClassMembershipTables();

    const runId = crypto.randomUUID();
    const threshold = await getCertificateAttendanceThreshold();
    const day = targetDate || null;
    console.log(`[auto-create-certificates] Run ${runId} for classes ending ${day || 'today'}, attendance minimum ${threshold}%`);

    try {
        // One row per class member without a certificate, with their share of the sessions where
        // attendance was taken (a session nobody was marked on does not count against anyone).
        const { rows } = await pool.query(`
            WITH runs AS (
                SELECT cr.id, cr.course_run_id, c.title AS course_title,
                       COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code
                  FROM course_run cr
                  JOIN course c ON c.id = cr.course_id
                 WHERE cr.end_date = COALESCE($1::date, (NOW() AT TIME ZONE 'Asia/Singapore')::date)
                   AND COALESCE(NULLIF(c.new_course_code, ''), c.course_code) LIKE 'TGS-%'
                   AND COALESCE(cr.class_status::text, '') NOT ILIKE 'cancelled'
                   AND cr.is_deleted IS NOT TRUE
            ),
            taken AS (
                SELECT cs.id, cs.course_run_id
                  FROM course_session cs
                  JOIN runs r ON r.id = cs.course_run_id
                 WHERE cs.deleted IS NOT TRUE
                   AND EXISTS (SELECT 1 FROM course_attendance ca WHERE ca.session_id = cs.id)
            )
            SELECT r.course_run_id, r.course_title, r.course_code,
                   e.id AS enrolment_id, e.nric,
                   COALESCE(reg.ssg_name, NULLIF(BTRIM(au.full_name), ''), 'Learner') AS learner_name,
                   COALESCE(NULLIF(BTRIM(au.email), ''), NULLIF(BTRIM(e.email), ''), reg.ssg_email) AS learner_email,
                   (SELECT COUNT(*) FROM taken t WHERE t.course_run_id = r.id) AS sessions_taken,
                   (SELECT COUNT(DISTINCT ca.session_id) FROM course_attendance ca
                     JOIN taken t ON t.id = ca.session_id AND t.course_run_id = r.id
                    WHERE ca.is_present = true
                      AND (ca.nric = e.nric OR (e.user_id IS NOT NULL AND ca.user_id = e.user_id))) AS attended
              FROM runs r
              JOIN enrollment e ON e.course_run_id = r.id
              JOIN course_run cr ON cr.id = e.course_run_id
              LEFT JOIN app_user au ON au.id = e.user_id
              ${REGISTERED_LEARNER_JOIN_SQL}
             WHERE ${classMemberSql('e')}
               AND (e.certificate IS NULL OR BTRIM(e.certificate) = '')
        `, [day]);

        let totalGenerated = 0;
        let totalSkipped = 0;
        let totalErrors = 0;

        for (const learner of rows) {
            const sessions = Number(learner.sessions_taken) || 0;
            const percent = sessions > 0 ? Math.round((Number(learner.attended) / sessions) * 100) : 0;
            const context = {
                courseRunId: learner.course_run_id,
                courseTitle: learner.course_title,
                courseCode: learner.course_code,
                nric: learner.nric,
                learnerName: learner.learner_name,
                learnerEmail: learner.learner_email || undefined,
            };
            if (percent < threshold) {
                await logResult(runId, 'skipped', { ...context, errorMessage: `Attendance ${percent}% (minimum ${threshold}%)` });
                totalSkipped++;
                continue;
            }

            try {
                // The attendance minimum is checked above, so the issue call only keeps the
                // cancelled-class/enrolment guard (eligibility 'manual' skips a second attendance pass).
                const outcome = await issueCertificate({
                    enrollmentId: learner.enrolment_id,
                    sendEmail: Boolean(learner.learner_email),
                    resend: false,
                    dryRun: false,
                    eligibilityMode: 'manual',
                    requestSource: 'scheduler:auto-create-certificates',
                    requestReason: `Automatic issue: ${percent}% attendance on the class's last day`,
                });
                if (outcome.status === 'already_sent') {
                    await logResult(runId, 'skipped', { ...context, certificateUrl: outcome.certificateUrl || undefined, errorMessage: 'Certificate email already sent' });
                    totalSkipped++;
                } else if (outcome.status === 'email_failed') {
                    await logResult(runId, 'error', { ...context, certificateUrl: outcome.certificateUrl || undefined, errorMessage: outcome.error || 'Certificate made but the email failed' });
                    totalErrors++;
                } else {
                    await logResult(runId, 'created', { ...context, certificateUrl: outcome.certificateUrl || undefined });
                    totalGenerated++;
                }
            } catch (err: any) {
                const skip = err instanceof CertificateIssueError
                    && ['ineligible', 'generation_in_progress', 'delivery_in_progress'].includes(err.code);
                await logResult(runId, skip ? 'skipped' : 'error', { ...context, errorMessage: err.message });
                if (skip) totalSkipped++; else totalErrors++;
            }
        }

        console.log(`[auto-create-certificates] Run ${runId}: ${totalGenerated} sent, ${totalSkipped} skipped, ${totalErrors} errors.`);
        return { success: true, runId, stats: { totalGenerated, totalSkipped, totalErrors } };
    } catch (error: any) {
        console.error('[auto-create-certificates] Fatal Error:', error);
        return { success: false, message: 'Internal processing error', error: error.message };
    }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, message: 'Method not allowed' });
    }

    const { authKey, date } = req.body;
    if (authKey !== SCHEDULER_SECRET && !isServiceRequest(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const result = await runAutomation(date);
    if (result.success) {
        return res.status(200).json(result);
    } else {
        return res.status(500).json(result);
    }
}
