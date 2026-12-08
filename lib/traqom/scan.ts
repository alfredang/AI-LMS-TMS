import pool from '../db';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';

/**
 * TRAQOM survey QR tracking.
 *
 * The class page's TRAQOM QR code no longer points straight at Qualtrics: it opens
 * /traqom/<class UUID>, which records that the learner scanned it, ticks TQ on the
 * trainer's grading roster (enrollment.traqom_completed) and then redirects to the
 * survey. SSG publishes no per-learner completion, so a scan is the closest signal
 * the LMS can see; the trainer can still untick TQ by hand.
 */
export { TRAQOM_SURVEY_URL, traqomScanPath } from './scanLink';

export interface TraqomRun {
  title: string;
  courseRunId: string;
}

export async function getTraqomRun(runUuid: string): Promise<TraqomRun | null> {
  const r = await pool.query(
    `SELECT c.title, cr.course_run_id
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1 AND COALESCE(cr.is_deleted, false) = false`,
    [runUuid]
  );
  const row = r.rows[0];
  if (!row) return null;
  return { title: row.title || '', courseRunId: String(row.course_run_id || '').trim() };
}

/**
 * Tick TQ for the learner in this class. The learner is found by their LMS account
 * (signed in on the phone) or by the email they enter, matched against the enrolment's
 * email or the account's email; every class-member row of theirs in the run is ticked
 * (the roster merges duplicate rows of one learner). Returns the number of rows matched.
 * A row already ticked keeps its first completion time.
 */
export async function recordTraqomScan(
  runUuid: string,
  who: { userId?: string | null; email?: string | null }
): Promise<number> {
  const userId = who.userId || null;
  const email = who.email ? who.email.trim().toLowerCase() : null;
  if (!userId && !email) return 0;
  await ensureClassMembershipTables();
  const r = await pool.query(
    `UPDATE enrollment e
        SET traqom_completed = true,
            traqom_completed_at = CASE WHEN COALESCE(e.traqom_completed, false) THEN e.traqom_completed_at ELSE NOW() END,
            updated_at = CASE WHEN COALESCE(e.traqom_completed, false) THEN e.updated_at ELSE NOW() END
      WHERE e.course_run_id = $1
        AND ${classMemberSql('e')}
        AND (
              ($2::uuid IS NOT NULL AND e.user_id = $2::uuid)
           OR ($3::text IS NOT NULL AND (
                   lower(trim(e.email)) = $3
                OR EXISTS (SELECT 1 FROM app_user u WHERE u.id = e.user_id AND lower(trim(u.email)) = $3)
              ))
        )`,
    [runUuid, userId, email]
  );
  return r.rowCount || 0;
}
