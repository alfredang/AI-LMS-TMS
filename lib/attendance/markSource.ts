import pool from '../db';

// Who set a learner's Manual Attendance mark for a session (`course_attendance.marked_via`).
//
// Rule (user, 2026-12-06): manual attendance overrides the automated one. A learner who takes SSG
// e-attendance is ticked present on Manual Attendance automatically, but that tick only serves the
// case where the trainer forgot to take manual attendance:
//   - 'checkin' — the learner checked in on the Take Attendance QR and signed (manual);
//   - 'trainer' — the trainer marked present/absent on E-Attendance or the staff app (manual);
//   - 'ssg'     — ticked automatically from SSG e-attendance (automated);
//   - NULL      — a placeholder row, or a mark from before this rule (treated as automated).
// SSG may set or change only rows that are not manual. A manual mark, present or absent, stays.
// The signed attendance sheet prints "SSG e-Attendance" in the signature cell for an automated
// tick, so the signature layer and the SSG rule never contradict each other.

export type MarkedVia = 'checkin' | 'trainer' | 'ssg';
export const MANUAL_MARKS: MarkedVia[] = ['checkin', 'trainer'];
export const isManualMark = (v: unknown): boolean => v === 'checkin' || v === 'trainer';

/** SQL test, for a table alias, that its row is a manual mark. */
export const manualSql = (alias: string) => `COALESCE(${alias}.marked_via IN ('checkin', 'trainer'), false)`;

let ensured: Promise<void> | null = null;
/**
 * Adds the nullable `marked_via` column when it is missing (also in
 * database/migrations/add_course_attendance_marked_via.sql). Checks first, so the table is not
 * locked on every start; the ALTER itself waits at most 5 s for a lock.
 */
export function ensureMarkedViaColumn(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const has = await pool.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'course_attendance' AND column_name = 'marked_via'`
      );
      if (has.rowCount) return;
      const client = await pool.connect();
      try {
        await client.query(`SET lock_timeout = '5s'`);
        await client.query(`ALTER TABLE course_attendance ADD COLUMN IF NOT EXISTS marked_via text`);
      } finally {
        await client.query(`RESET lock_timeout`).catch(() => {});
        client.release();
      }
    })().catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

/**
 * Upsert of an automated (SSG e-attendance) mark: $1 session, $2 user id, $3 NRIC, $4 present.
 * A manual row is left exactly as it is; any other row follows SSG.
 */
export const SSG_MARK_UPSERT_SQL = `
  INSERT INTO course_attendance (session_id, user_id, nric, is_present, reason_of_absence, marked_via, updated_at)
  VALUES ($1, $2, $3, $4, NULL, 'ssg', NOW())
  ON CONFLICT (session_id, nric) DO UPDATE SET
    is_present = CASE WHEN ${manualSql('course_attendance')} THEN course_attendance.is_present ELSE EXCLUDED.is_present END,
    reason_of_absence = CASE WHEN ${manualSql('course_attendance')} OR NOT EXCLUDED.is_present
                             THEN course_attendance.reason_of_absence ELSE NULL END,
    marked_via = CASE WHEN ${manualSql('course_attendance')} THEN course_attendance.marked_via ELSE 'ssg' END,
    user_id = COALESCE(EXCLUDED.user_id, course_attendance.user_id),
    updated_at = CASE WHEN ${manualSql('course_attendance')} THEN course_attendance.updated_at ELSE NOW() END`;
