import pool from '../db';
import { createProforma } from '../proforma/proformaStore';

/**
 * The proforma of an enrolment (Assign Learners, Auto Create Learners, the 4 AM sweep, Finance → Generate).
 * Since 2026-12-18 it is the Proforma Invoice Subflow's own proforma (lib/proforma): built in the TMS from
 * the course record, kept in `proforma_invoice` and linked from the enrolment by its signed link, the same
 * proforma the SWDA / IBF Personal form makes. No Google Doc template and no Google Drive copy any more.
 */

const SKIP_STATUSES = new Set(['admin removed', 'cancelled', 'withdrawn']);

export type ProformaResult =
    | { status: 'generated'; enrollmentId: string; invoiceNumber: string; driveUrl: string }
    | { status: 'skipped'; enrollmentId: string; reason: string }
    | { status: 'error'; enrollmentId: string; error: string };

/** Kept for older callers; nothing is read from it now. */
export interface GenerateOptions {
    templateBuffer?: unknown;
    uploadDrive?: unknown;
}

export async function ensureProformaLogTable(): Promise<void> {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS auto_generate_proforma_invoices_log (
            id SERIAL PRIMARY KEY,
            run_id TEXT NOT NULL,
            trigger_source TEXT NOT NULL,
            enrollment_id UUID,
            enrolment_id TEXT,
            learner_name TEXT,
            course_code TEXT,
            course_title TEXT,
            invoice_number TEXT,
            drive_url TEXT,
            status TEXT NOT NULL,
            reason TEXT,
            error_message TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `);
}

export async function logProformaResult(
    runId: string,
    triggerSource: 'scheduled' | 'event',
    result: ProformaResult,
    extras: { enrolmentId?: string | null; learnerName?: string | null; courseCode?: string | null; courseTitle?: string | null } = {}
): Promise<void> {
    try {
        await pool.query(
            `INSERT INTO auto_generate_proforma_invoices_log
             (run_id, trigger_source, enrollment_id, enrolment_id, learner_name, course_code, course_title,
              invoice_number, drive_url, status, reason, error_message)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
                runId,
                triggerSource,
                result.enrollmentId || null,
                extras.enrolmentId || null,
                extras.learnerName || null,
                extras.courseCode || null,
                extras.courseTitle || null,
                result.status === 'generated' ? result.invoiceNumber : null,
                result.status === 'generated' ? result.driveUrl : null,
                result.status,
                result.status === 'skipped' ? result.reason : null,
                result.status === 'error' ? result.error : null,
            ]
        );
    } catch (err) {
        console.error('[proformaInvoiceService] Failed to log result:', err);
    }
}

/** The grant SSG has already given for the enrolment (approved, else estimated), summed. */
async function knownGrant(enrolmentRef: string | null): Promise<{ amount: number; label: string | null } | null> {
    if (!enrolmentRef) return null;
    const r = await pool.query(
        `SELECT funding_scheme_description AS scheme,
                COALESCE(NULLIF(approved_grant_amount, 0), estimated_grant_amount, 0)::float8 AS amount
           FROM ssg_grants
          WHERE enrollment_id = $1 AND COALESCE(status, '') NOT IN ('Cancelled')`,
        [enrolmentRef]
    );
    const amount = r.rows.reduce((sum: number, g: any) => sum + (Number(g.amount) || 0), 0);
    if (!(amount > 0)) return null;
    const schemes = Array.from(new Set(r.rows.map((g: any) => String(g.scheme || '').trim()).filter(Boolean)));
    return { amount, label: schemes.length ? schemes.join(' + ') : null };
}

/**
 * Idempotent, race-safe proforma for one enrolment: the enrolment row is locked, an enrolment that has a
 * proforma or is Admin Removed / Cancelled / Withdrawn is skipped, else the proforma is made and its
 * signed link and number are written to the enrolment (pro_forma_url, proforma_invoice_number).
 */
export async function generateProformaForEnrollment(
    enrollmentId: string,
    _opts: GenerateOptions = {}
): Promise<ProformaResult> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE enrollment ADD COLUMN IF NOT EXISTS proforma_invoice_number TEXT');
        const lookup = await client.query(
            `SELECT e.id AS enrollment_id, e.enrolment_id, e.enrolment_status, e.pro_forma_url, e.course_run_id::text AS run_uuid,
                    e.user_id::text AS user_id, u.full_name, u.email::text AS email,
                    UPPER(COALESCE(NULLIF(e.nric, ''), lp.nric, '')) AS nric, lp.nationality, lp.dob::date::text AS dob
               FROM enrollment e
               JOIN app_user u ON u.id = e.user_id
               LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
              WHERE e.id = $1
              FOR UPDATE OF e`,
            [enrollmentId]
        );
        if (lookup.rows.length === 0) {
            await client.query('ROLLBACK');
            return { status: 'skipped', enrollmentId, reason: 'enrollment not found' };
        }
        const enr = lookup.rows[0];
        if (enr.pro_forma_url) {
            await client.query('ROLLBACK');
            return { status: 'skipped', enrollmentId, reason: 'already has pro_forma_url' };
        }
        const statusLower = (enr.enrolment_status || '').trim().toLowerCase();
        if (SKIP_STATUSES.has(statusLower)) {
            await client.query('ROLLBACK');
            return { status: 'skipped', enrollmentId, reason: `enrolment_status is ${enr.enrolment_status}` };
        }

        const enrolmentRef = String(enr.enrolment_id ?? '').replace('#', '').trim() || null;
        const made = await createProforma({
            source: 'enrolment',
            courseRunUuid: enr.run_uuid,
            enrollmentId,
            userId: enr.user_id,
            learner: { name: enr.full_name, email: enr.email, nric: enr.nric || null, nationality: enr.nationality, dateOfBirth: enr.dob },
            knownGrant: await knownGrant(enrolmentRef),
        });
        await client.query(
            'UPDATE enrollment SET pro_forma_url = $1, proforma_invoice_number = $2 WHERE id = $3',
            [made.url, made.number, enrollmentId]
        );
        await client.query('COMMIT');
        return { status: 'generated', enrollmentId, invoiceNumber: made.number, driveUrl: made.url };
    } catch (err: any) {
        await client.query('ROLLBACK').catch(() => {});
        const message = err?.message || String(err);
        console.error(`[proformaInvoiceService] Error for enrollment ${enrollmentId}:`, err);
        return { status: 'error', enrollmentId, error: message };
    } finally {
        client.release();
    }
}

/**
 * Fire-and-forget wrapper for the event-trigger path. Never throws.
 * Logs result to auto_generate_proforma_invoices_log.
 */
export function triggerProformaGeneration(enrollmentId: string, runId?: string): void {
    const rid = runId || `event_${Date.now()}_${enrollmentId.slice(0, 8)}`;
    setImmediate(async () => {
        try {
            await ensureProformaLogTable();
            const result = await generateProformaForEnrollment(enrollmentId);
            await logProformaResult(rid, 'event', result);
        } catch (err) {
            console.error(`[proformaInvoiceService] triggerProformaGeneration failed for ${enrollmentId}:`, err);
        }
    });
}
