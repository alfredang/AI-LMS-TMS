import pool from '../db';

// Finger signatures for Manual Attendance (same model as the ai-mms storefront's
// mmd_attendance_signature): one learner signature per learner per session, taken on the
// public check-in form, and one trainer signature per session, taken on the check-in form
// (Trainer) or on the E-Attendance page ("Sign as Trainer"). A later signature for the same
// session replaces the earlier one. They print on the signed attendance sheet
// (lib/attendance/attendanceSheet.ts).
//
// Learner signatures are keyed by the learner's email when known, else by their attendance key
// (NRIC or _uid_<user id>), and also carry the NRIC/attendance key and user id, so the sheet
// finds them even after a `_uid_` placeholder row is folded into the learner's NRIC row.

export type SignerRole = 'learner' | 'trainer';

let ensured: Promise<void> | null = null;
export function ensureSignatureTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS course_attendance_signature (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        course_run_id uuid NOT NULL,
        session_id    uuid NOT NULL,
        signer_role   text NOT NULL CHECK (signer_role IN ('learner', 'trainer')),
        signer_key    text NOT NULL,
        attendance_key text,
        user_id       uuid,
        signer_name   text,
        signer_email  text,
        image_png     bytea NOT NULL,
        signed_via    text,
        signed_at     timestamptz NOT NULL DEFAULT now(),
        UNIQUE (session_id, signer_role, signer_key)
      );
      CREATE INDEX IF NOT EXISTS course_attendance_signature_run_idx ON course_attendance_signature (course_run_id);
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

export { decodeSignature } from './signatureImage';

export interface SaveSignatureInput {
  courseRunId: string;
  sessionId: string;
  role: SignerRole;
  /** Learner: email or attendance key. Trainer: ignored (one trainer signature per session). */
  key?: string | null;
  attendanceKey?: string | null;
  userId?: string | null;
  name: string;
  email?: string | null;
  png: Buffer;
  via: 'checkin' | 'e-attendance';
}

export async function saveSignature(input: SaveSignatureInput): Promise<void> {
  await ensureSignatureTable();
  const key = input.role === 'trainer' ? 'trainer' : String(input.key || input.attendanceKey || '').trim().toLowerCase();
  if (!key) throw new Error('A signature needs a learner email or attendance key');
  await pool.query(
    `INSERT INTO course_attendance_signature
       (course_run_id, session_id, signer_role, signer_key, attendance_key, user_id, signer_name, signer_email, image_png, signed_via, signed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (session_id, signer_role, signer_key) DO UPDATE SET
       attendance_key = COALESCE(EXCLUDED.attendance_key, course_attendance_signature.attendance_key),
       user_id = COALESCE(EXCLUDED.user_id, course_attendance_signature.user_id),
       signer_name = EXCLUDED.signer_name,
       signer_email = COALESCE(EXCLUDED.signer_email, course_attendance_signature.signer_email),
       image_png = EXCLUDED.image_png,
       signed_via = EXCLUDED.signed_via,
       signed_at = now()`,
    [input.courseRunId, input.sessionId, input.role, key, input.attendanceKey || null, input.userId || null,
     input.name.slice(0, 200), input.email ? input.email.toLowerCase() : null, input.png, input.via]
  );
}

export interface StoredSignature {
  sessionId: string;
  role: SignerRole;
  signerKey: string;
  attendanceKey: string | null;
  userId: string | null;
  name: string;
  email: string | null;
  png: Buffer;
  signedAt: string;
}

/** Every signature of a class (optionally one session), oldest first. */
export async function listSignatures(courseRunId: string, sessionId?: string | null): Promise<StoredSignature[]> {
  await ensureSignatureTable();
  const params: any[] = [courseRunId];
  let only = '';
  if (sessionId) { params.push(sessionId); only = 'AND session_id = $2'; }
  const r = await pool.query(
    `SELECT session_id, signer_role, signer_key, attendance_key, user_id, signer_name, signer_email, image_png, signed_at
       FROM course_attendance_signature
      WHERE course_run_id = $1 ${only}
      ORDER BY signed_at`,
    params
  );
  return r.rows.map((x: any) => ({
    sessionId: x.session_id,
    role: x.signer_role,
    signerKey: x.signer_key,
    attendanceKey: x.attendance_key,
    userId: x.user_id,
    name: x.signer_name || '',
    email: x.signer_email,
    png: x.image_png,
    signedAt: new Date(x.signed_at).toISOString(),
  }));
}

/**
 * The assigned trainer of the class with this email (any of their account emails, or the
 * trainer email the run carries), or null. Used by the public check-in form's Trainer option.
 */
export async function findRunTrainerByEmail(courseRunId: string, email: string): Promise<{ userId: string | null; name: string } | null> {
  const e = email.trim().toLowerCase();
  if (!e) return null;
  const r = await pool.query(
    `WITH acct AS (
       SELECT au.id, au.full_name
         FROM app_user au
        WHERE LOWER(TRIM(au.email)) = $2 OR LOWER(TRIM(au.secondary_email)) = $2
           OR $2 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(au.additional_emails, '{}')) AS x)
     )
     SELECT a.id AS user_id, a.full_name, NULL::text AS run_name, 1 AS pri
       FROM course_run cr, acct a
      WHERE cr.id = $1
        AND (cr.assigned_trainer_id = a.id OR cr.tpg_assigned_trainer_id = a.id
             OR EXISTS (SELECT 1 FROM course_run_trainer crt WHERE crt.course_run_id = cr.id AND crt.trainer_id = a.id))
     UNION ALL
     SELECT NULL::uuid, NULL, COALESCE(crt.trainer_name, cr.assigned_trainer_name), 2
       FROM course_run cr
       LEFT JOIN course_run_trainer crt ON crt.course_run_id = cr.id AND LOWER(TRIM(crt.trainer_email)) = $2
      WHERE cr.id = $1
        AND (LOWER(TRIM(cr.assigned_trainer_email)) = $2 OR LOWER(TRIM(cr.tpg_assigned_trainer_email)) = $2
             OR crt.course_run_id IS NOT NULL)
     ORDER BY 4
     LIMIT 1`,
    [courseRunId, e]
  ).catch(async (err) => {
    // Older schemas lack some trainer columns: fall back to the junction + primary email.
    console.warn('[attendance signatures] trainer lookup fallback:', err?.message);
    return pool.query(
      `SELECT au.id AS user_id, au.full_name, NULL::text AS run_name
         FROM course_run_trainer crt JOIN app_user au ON au.id = crt.trainer_id
        WHERE crt.course_run_id = $1 AND LOWER(TRIM(au.email)) = $2 LIMIT 1`,
      [courseRunId, e]
    );
  });
  const row = r.rows[0];
  if (!row) return null;
  return { userId: row.user_id || null, name: String(row.full_name || row.run_name || '').trim() };
}

export interface RunTrainer {
  /** Opaque, stable per class and trainer email: the check-in form sends it back to sign as them. */
  key: string;
  userId: string | null;
  name: string;
  email: string;
}

/**
 * The class's trainers (junction rows, assigned and TPG-assigned trainer), one per email, for the
 * public check-in form's Trainer option: the form shows the names and masked emails and signs the
 * chosen trainer by `key`, so a trainer never has to type their details.
 */
export async function listRunTrainers(courseRunId: string): Promise<RunTrainer[]> {
  const { createHash } = await import('crypto');
  const r = await pool.query(
    `SELECT au.id AS user_id, COALESCE(NULLIF(TRIM(au.full_name), ''), crt.trainer_name) AS name,
            LOWER(TRIM(COALESCE(NULLIF(TRIM(au.email), ''), crt.trainer_email))) AS email, 1 AS pri
       FROM course_run_trainer crt LEFT JOIN app_user au ON au.id = crt.trainer_id
      WHERE crt.course_run_id = $1
     UNION ALL
     SELECT au.id, COALESCE(NULLIF(TRIM(au.full_name), ''), cr.assigned_trainer_name),
            LOWER(TRIM(COALESCE(NULLIF(TRIM(au.email), ''), cr.assigned_trainer_email))), 2
       FROM course_run cr LEFT JOIN app_user au ON au.id = cr.assigned_trainer_id
      WHERE cr.id = $1
     UNION ALL
     SELECT au.id, COALESCE(NULLIF(TRIM(au.full_name), ''), cr.tpg_assigned_trainer_name),
            LOWER(TRIM(COALESCE(NULLIF(TRIM(au.email), ''), cr.tpg_assigned_trainer_email))), 3
       FROM course_run cr LEFT JOIN app_user au ON au.id = cr.tpg_assigned_trainer_id
      WHERE cr.id = $1
      ORDER BY 4`,
    [courseRunId]
  ).catch(async (err) => {
    console.warn('[attendance signatures] trainer list fallback:', err?.message);
    return pool.query(
      `SELECT au.id AS user_id, au.full_name AS name, LOWER(TRIM(au.email)) AS email
         FROM course_run_trainer crt JOIN app_user au ON au.id = crt.trainer_id
        WHERE crt.course_run_id = $1`,
      [courseRunId]
    );
  });
  const out: RunTrainer[] = [];
  for (const row of r.rows as Array<{ user_id: string | null; name: string | null; email: string | null }>) {
    const email = String(row.email || '').trim();
    if (!email || out.some(t => t.email === email)) continue;
    const key = createHash('sha256').update(`${courseRunId}|${email}`).digest('hex').slice(0, 16);
    out.push({ key, userId: row.user_id || null, name: String(row.name || '').trim(), email });
  }
  return out;
}
