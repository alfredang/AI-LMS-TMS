/**
 * Which `course_attendance` row an SSG e-attendance record belongs to, once the class is old enough to be masked.
 *
 * Attendance rows are keyed by (session, NRIC). Six months after a class ends, Data Sanitisation keeps only the
 * last 4 characters of the NRIC (`****567D`, lib/security/piiMaskRule.ts), while SSG still answers with the full
 * one. Copying an old class again (payroll's pax recalculation, 31 Dec 2026) therefore found no row, added a
 * second one with the full NRIC, and the learner could count twice in payroll.
 *
 * Rule: a row with the full NRIC wins; else the learner's own masked row (same last 4, and not another account);
 * else a new row, already masked when the class is past the window. Two learners of one session can share their
 * last 4 characters, so each row is taken by one NRIC only (`MarkClaims`, one per session and sync).
 */
import { isMaskedValue, maskNric, VISIBLE_TAIL, withExtraStar } from '../security/piiMaskRule';

export interface MarkRow { nric: string; user_id: string | null; marked_via: string | null }
/** Row key (the NRIC as stored) → the full NRIC that took it in this sync of the session. */
export type MarkClaims = Map<string, string>;

interface Queryable {
  query: (text: string, params?: any[]) => Promise<{ rows: any[] }>;
}

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();
const tail = (v: unknown) => norm(v).slice(-VISIBLE_TAIL);

/**
 * The stored key of the learner's existing row, or null when they have none. Pure.
 * Among masked rows, one that already has a source (SSG, check-in or trainer) comes first: payroll counts only
 * those, so giving a source to another row of the same learner would count them twice.
 */
export function existingMarkKey(nric: string, userId: string | null, rows: MarkRow[], claims: MarkClaims): string | null {
  const id = norm(nric);
  for (const [key, by] of claims) if (by === id) return key;
  const full = rows.find((r) => norm(r.nric) === id);
  if (full) return full.nric;
  const score = (r: MarkRow) => (r.marked_via ? 4 : 0) + (userId && r.user_id === userId ? 2 : 0) + (r.user_id ? 0 : 1);
  const fits = rows
    .filter((r) => isMaskedValue(r.nric) && tail(r.nric) === tail(id) && !claims.has(r.nric)
      && (!userId || !r.user_id || r.user_id === userId))
    .sort((a, b) => score(b) - score(a) || a.nric.length - b.nric.length);
  return fits[0]?.nric ?? null;
}

/** The key of a new row: the full NRIC, or its mask for an old class (one more star while another row has it). Pure. */
export function newMarkKey(nric: string, classIsOld: boolean, rows: MarkRow[], claims: MarkClaims): string {
  if (!classIsOld) return nric;
  let key = maskNric(nric) ?? nric;
  if (key === nric) return nric; // not an ID number, or masked already
  while (claims.has(key) || rows.some((r) => r.nric === key)) key = withExtraStar(key);
  return key;
}

/**
 * True when Data Sanitisation is on and the session's class ended before its cutoff (the same test as the sweep's,
 * lib/security/dataSanitisation.ts): nothing may write a full NRIC there any more. Call it outside a
 * transaction: a check that cannot be read answers false (attendance is still saved, and the weekly sweep masks it).
 */
export async function sessionIsPastMasking(db: Queryable, sessionId: string): Promise<boolean> {
  try {
    const { rows } = await db.query(
      `SELECT 1 FROM course_session cs JOIN course_run cr ON cr.id = cs.course_run_id
         CROSS JOIN (SELECT auto_mask_sensitive_data AS enabled, GREATEST(1, COALESCE(sanitise_after_months, 6)) AS months
                       FROM training_provider LIMIT 1) tp
        WHERE cs.id = $1 AND tp.enabled
          AND cr.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date - make_interval(months => tp.months)`,
      [sessionId]);
    return rows.length > 0;
  } catch (e) {
    console.warn('[masked-mark] could not read the sanitisation window:', e instanceof Error ? e.message : e);
    return false;
  }
}

/** The key to write an SSG mark under ($3 of SSG_MARK_UPSERT_SQL). Takes the row for this NRIC in `claims`. */
export async function ssgMarkKey(
  db: Queryable, sessionId: string, nric: string, userId: string | null, claims: MarkClaims, classIsOld: boolean,
): Promise<string> {
  const { rows } = await db.query(
    `SELECT nric, user_id, marked_via FROM course_attendance
      WHERE session_id = $1 AND nric IS NOT NULL AND UPPER(RIGHT(TRIM(nric), ${VISIBLE_TAIL})) = $2
      ORDER BY nric`,
    [sessionId, tail(nric)]);
  const key = existingMarkKey(nric, userId, rows, claims)
    ?? newMarkKey(nric, classIsOld, rows, claims);
  claims.set(key, norm(nric));
  return key;
}
