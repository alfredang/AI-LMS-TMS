import { isServiceRequest } from '@lib/auth/serviceKey';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import crypto from 'crypto';
import { CertificateIssueError, issueCertificate } from '../../../lib/services/certificateDelivery';
import { getCertificateAttendanceThreshold } from '../../../lib/services/certificateIssuance';
import { REGISTERED_LEARNER_JOIN_SQL } from '../../../lib/learner/registeredLearner';
import { ensureEnrolmentDetailRequestTable } from '../../../lib/learner/enrolmentDetailRequest';
import { processOpenCertificateRequests } from '../../../lib/certificates/certificateRequests';
import { runStopRequested } from '../../../lib/sop/workflowStop';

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

/**
 * The classes and attendance sessions of one certificate run ($1 = the class end date, NULL = today
 * SGT): funded TGS classes ending that day, not Cancelled, not deleted, and the sessions where
 * attendance was taken (a session nobody was marked on does not count against anyone).
 */
const CERTIFICATE_RUNS_CTE = `
            runs AS (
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
            )`;

/** Two upper-cased, trimmed NRICs are the same person: equal, or (one masked) same first letter and last four. */
function nricMatchSql(a: string, b: string): string {
    return `(${a} IS NOT NULL AND ${b} IS NOT NULL AND (${a} = ${b}
        OR ((${a} LIKE '%*%' OR ${a} ~* '^[A-Z]X' OR ${b} LIKE '%*%' OR ${b} ~* '^[A-Z]X')
            AND LEFT(${a}, 1) = LEFT(${b}, 1) AND RIGHT(${a}, 4) = RIGHT(${b}, 4))))`;
}

/**
 * Class members of the certificate run's classes who have NO `enrollment` row for the class.
 * A learner joins a class through any of three sources (lib/enrolment/classMembership.ts):
 * self-registration, digital attendance or an SWDA (TPGateway) enrolment. `classMemberSql` reads
 * the `enrollment` row those sources normally create, and the certificate (issueCertificate) is
 * made on and stored in that row, so a member known only from an SSG enrolment record, a
 * self-registration request or a present mark cannot be issued one here. The job does not create
 * accounts or enrolments (that is the learner import and check-in's work, with their own emails),
 * so these members are reported in auto_create_certificates_log as skipped, with the reason and
 * their attendance, rather than missed in silence. One row per person (by TMS account, else NRIC,
 * else email); a person with any `enrollment` row on the class, whatever its status, is not here
 * (a member was processed above; Admin Removed / Withdrawn was a staff decision). The class's
 * trainers, and present marks on any trainer's NRIC, are left out. Needs ensureClassMembershipTables() first.
 */
const CLASS_MEMBERS_WITHOUT_ENROLMENT_SQL = `
            WITH ${CERTIFICATE_RUNS_CTE},
            candidates AS (
                -- SWDA (TPGateway) enrolment
                SELECT r.id AS run_id, 'SSG enrolment' AS source, NULL::uuid AS user_id,
                       NULLIF(UPPER(BTRIM(s.learner_nric)), '') AS nric,
                       NULLIF(BTRIM(s.learner_name), '') AS name,
                       NULLIF(LOWER(BTRIM(s.learner_email)), '') AS email
                  FROM runs r
                  JOIN ssg_enrolment_record s ON s.course_run_id = r.course_run_id::text
                 WHERE LOWER(COALESCE(s.status, '')) NOT IN ('cancelled', 'withdrawn')
                UNION ALL
                -- self-registration: SWDA Enrolment QR form
                SELECT r.id, 'Self-registration (SWDA form)', q.user_id,
                       NULLIF(UPPER(BTRIM(q.nric)), ''), NULLIF(BTRIM(q.trainee_name), ''),
                       NULLIF(LOWER(BTRIM(q.email)), '')
                  FROM runs r
                  JOIN enrolment_detail_request q ON q.course_run_uuid = r.id
                 WHERE q.status <> 'dismissed'
                UNION ALL
                -- self-registration: sign-in help form
                SELECT r.id, 'Self-registration (sign-in help)', NULL::uuid, NULL,
                       NULLIF(BTRIM(h.full_name), ''), NULLIF(LOWER(BTRIM(h.email)), '')
                  FROM runs r
                  JOIN signin_help_request h ON h.course_run_uuid = r.id
                 WHERE h.status <> 'dismissed'
                UNION ALL
                -- digital attendance: marked present in a session of the class
                SELECT DISTINCT r.id, 'Digital attendance', ca.user_id,
                       NULLIF(UPPER(BTRIM(ca.nric)), ''), NULLIF(BTRIM(au.full_name), ''),
                       NULLIF(LOWER(BTRIM(au.email)), '')
                  FROM runs r
                  JOIN course_session cs ON cs.course_run_id = r.id AND cs.deleted IS NOT TRUE
                  JOIN course_attendance ca ON ca.session_id = cs.id AND ca.is_present
                  LEFT JOIN app_user au ON au.id = ca.user_id
                 WHERE ca.user_id IS NOT NULL OR NULLIF(BTRIM(ca.nric), '') IS NOT NULL
            ),
            with_account AS (
                SELECT c.*, COALESCE(c.user_id, acct.id) AS account_id
                  FROM candidates c
                  LEFT JOIN LATERAL (
                      SELECT u.id FROM app_user u
                       WHERE c.user_id IS NULL AND c.email IS NOT NULL
                         AND (LOWER(u.email) = c.email OR LOWER(u.secondary_email) = c.email
                              OR c.email = ANY (SELECT LOWER(BTRIM(x)) FROM unnest(COALESCE(u.additional_emails, '{}')) AS x))
                       ORDER BY (LOWER(u.email) = c.email) DESC
                       LIMIT 1
                  ) acct ON true
            ),
            enrolled AS (
                SELECT e.course_run_id AS run_id, e.user_id, NULLIF(UPPER(BTRIM(e.nric)), '') AS nric,
                       ARRAY_REMOVE(ARRAY[
                           NULLIF(LOWER(BTRIM(e.email)), ''), NULLIF(LOWER(BTRIM(au.email)), ''),
                           NULLIF(LOWER(BTRIM(au.secondary_email)), '')
                       ] || COALESCE(ARRAY(SELECT LOWER(BTRIM(x)) FROM unnest(au.additional_emails) AS x), '{}'), NULL) AS emails
                  FROM enrollment e
                  JOIN runs r ON r.id = e.course_run_id
                  LEFT JOIN app_user au ON au.id = e.user_id
            ),
            trainer_links AS (
                SELECT t.course_run_id AS run_id, t.trainer_id AS user_id, NULLIF(LOWER(BTRIM(t.trainer_email)), '') AS email
                  FROM course_run_trainer t JOIN runs r ON r.id = t.course_run_id
                UNION ALL
                SELECT cr.id, cr.assigned_trainer_id, NULL
                  FROM course_run cr JOIN runs r ON r.id = cr.id
                UNION ALL
                SELECT cr.id, cr.tpg_assigned_trainer_id, NULLIF(LOWER(BTRIM(cr.tpg_assigned_trainer_email)), '')
                  FROM course_run cr JOIN runs r ON r.id = cr.id
            ),
            trainers AS (
                SELECT tl.run_id, tl.user_id,
                       COALESCE(tl.email, NULLIF(LOWER(BTRIM(au.email)), '')) AS email,
                       NULLIF(UPPER(BTRIM(tp.nric)), '') AS nric
                  FROM trainer_links tl
                  LEFT JOIN app_user au ON au.id = tl.user_id
                  LEFT JOIN trainer_profile tp ON tp.user_id = tl.user_id
                 WHERE tl.user_id IS NOT NULL OR tl.email IS NOT NULL
            ),
            orphans AS (
                SELECT w.*, COALESCE(w.account_id::text, w.nric, w.email) AS person_key
                  FROM with_account w
                 WHERE COALESCE(w.account_id::text, w.nric, w.email) IS NOT NULL
                   AND NOT EXISTS (
                       SELECT 1 FROM enrolled en
                        WHERE en.run_id = w.run_id
                          AND ((w.account_id IS NOT NULL AND en.user_id = w.account_id)
                               OR ${nricMatchSql('en.nric', 'w.nric')}
                               OR (w.email IS NOT NULL AND w.email = ANY (en.emails)))
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM trainers tr
                        WHERE tr.run_id = w.run_id
                          AND ((w.account_id IS NOT NULL AND tr.user_id = w.account_id)
                               OR (w.email IS NOT NULL AND tr.email = w.email)
                               OR (w.nric IS NOT NULL AND tr.nric = w.nric))
                   )
                   -- A present mark on a trainer's NRIC is the trainer's own SSG e-attendance, which
                   -- older SSG syncs stored with the learners' marks: not a learner.
                   AND NOT (w.source = 'Digital attendance' AND w.nric IS NOT NULL AND EXISTS (
                       SELECT 1 FROM trainer_profile tp WHERE UPPER(BTRIM(tp.nric)) = w.nric
                   ))
            ),
            people AS (
                SELECT o.run_id, o.person_key,
                       STRING_AGG(DISTINCT o.source, ', ' ORDER BY o.source) AS sources,
                       (ARRAY_AGG(o.account_id) FILTER (WHERE o.account_id IS NOT NULL))[1] AS account_id,
                       (ARRAY_AGG(o.nric ORDER BY (o.nric LIKE '%*%')) FILTER (WHERE o.nric IS NOT NULL))[1] AS nric,
                       (ARRAY_AGG(o.name ORDER BY (o.source = 'SSG enrolment') DESC) FILTER (WHERE o.name IS NOT NULL))[1] AS name,
                       (ARRAY_AGG(o.email ORDER BY (o.source = 'SSG enrolment') DESC) FILTER (WHERE o.email IS NOT NULL))[1] AS email,
                       ARRAY_REMOVE(ARRAY_AGG(DISTINCT o.nric), NULL) AS nrics
                  FROM orphans o
                 GROUP BY o.run_id, o.person_key
            )
            SELECT r.course_run_id, r.course_title, r.course_code,
                   p.sources, p.account_id, p.nric, p.name, p.email,
                   (SELECT COUNT(*) FROM taken t WHERE t.course_run_id = r.id) AS sessions_taken,
                   (SELECT COUNT(DISTINCT ca.session_id) FROM course_attendance ca
                     JOIN taken t ON t.id = ca.session_id AND t.course_run_id = r.id
                    WHERE ca.is_present = true
                      AND (UPPER(BTRIM(ca.nric)) = ANY (p.nrics)
                           OR (p.account_id IS NOT NULL AND ca.user_id = p.account_id))) AS attended
              FROM people p
              JOIN runs r ON r.id = p.run_id
             ORDER BY r.course_run_id, p.name`;

/** Attendance share, the same sum for an enrolled learner and a member with no enrolment row. */
function attendancePercent(attended: unknown, sessionsTaken: unknown): number {
    const sessions = Number(sessionsTaken) || 0;
    return sessions > 0 ? Math.round((Number(attended) / sessions) * 100) : 0;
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
    const result = await _runAutomationInner(targetDate);
    // Certificate Request forms still open (class ended today, attendance or enrolment corrected since): never fails this run.
    const certificateRequests = await processOpenCertificateRequests()
        .catch((e) => { console.error('[auto-create-certificates] certificate requests not checked:', e); return undefined; });
    return certificateRequests?.checked ? { ...result, certificateRequests } : result;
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
    await ensureEnrolmentDetailRequestTable();

    const runId = crypto.randomUUID();
    const threshold = await getCertificateAttendanceThreshold();
    const day = targetDate || null;
    console.log(`[auto-create-certificates] Run ${runId} for classes ending ${day || 'today'}, attendance minimum ${threshold}%`);

    try {
        // One row per class member without a certificate, with their share of the sessions where
        // attendance was taken (a session nobody was marked on does not count against anyone).
        const { rows } = await pool.query(`
            WITH ${CERTIFICATE_RUNS_CTE}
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
            if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
            const percent = attendancePercent(learner.attended, learner.sessions_taken);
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

        // Class members with no TMS enrolment for the class (SSG-only, self-registered or attendance
        // only): reported as skipped, never missed in silence. A failed check is a run error.
        let totalNoEnrolment = 0;
        let eligibleNoEnrolment = 0;
        try {
            const orphans = await pool.query(CLASS_MEMBERS_WITHOUT_ENROLMENT_SQL, [day]);
            for (const member of orphans.rows) {
                const percent = attendancePercent(member.attended, member.sessions_taken);
                const why = member.account_id
                    ? 'TMS account but no enrolment for this class'
                    : 'no TMS account';
                await logResult(runId, 'skipped', {
                    courseRunId: member.course_run_id,
                    courseTitle: member.course_title,
                    courseCode: member.course_code,
                    nric: member.nric || undefined,
                    learnerName: member.name || 'Learner',
                    learnerEmail: member.email || undefined,
                    errorMessage: `Skipped: ${why} (class member from ${member.sources}); attendance ${percent}% (minimum ${threshold}%). `
                        + 'Add the learner to the class on the TMS, then issue the certificate.',
                });
                totalNoEnrolment++;
                totalSkipped++;
                if (percent >= threshold) eligibleNoEnrolment++;
            }
        } catch (err: any) {
            console.error('[auto-create-certificates] Class members without an enrolment could not be checked:', err);
            await logResult(runId, 'error', { errorMessage: `Could not check for class members with no TMS enrolment: ${err.message}` });
            totalErrors++;
        }

        console.log(`[auto-create-certificates] Run ${runId}: ${totalGenerated} sent, ${totalSkipped} skipped (${totalNoEnrolment} with no TMS enrolment), ${totalErrors} errors.`);
        const warning = eligibleNoEnrolment > 0
            ? `${eligibleNoEnrolment} class member(s) met the attendance minimum but have no TMS enrolment for the class, so no certificate was made. See auto_create_certificates_log run ${runId}.`
            : undefined;
        // A learner whose certificate or email failed fails the run (success: false + error), so the
        // Scheduler stores last_status 'error: ...' (jobResultFailure) and the Certificate workflow shows
        // Stopped. No classes, or no errors, is a success. The full payload is kept either way.
        if (totalErrors > 0) {
            return {
                success: false, runId, stats: { totalGenerated, totalSkipped, totalErrors, totalNoEnrolment },
                error: `${totalErrors} learner(s) failed (certificate or email); ${totalGenerated} sent, ${totalSkipped} skipped. See auto_create_certificates_log run ${runId}.`,
                ...(warning ? { warning } : {}),
            };
        }
        return { success: true, runId, stats: { totalGenerated, totalSkipped, totalErrors, totalNoEnrolment }, ...(warning ? { warning } : {}) };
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
    // A finished run (it has a runId) answers 200 with its full payload, even when some learners
    // failed (success: false); 500 is only for a run that could not process at all.
    if (result.success || 'runId' in result) {
        return res.status(200).json(result);
    } else {
        return res.status(500).json(result);
    }
}
