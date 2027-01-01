/**
 * Sends Course Feedback to the storefront website (ai-mms) as course reviews, each response once. Two callers:
 *   the learner's submit   postReviewSoon(id): at once, in the background, so the learner never waits for the
 *                          website and an outage there never fails their feedback;
 *   the 7:30 PM job        postPendingReviews(): whatever the submit did not get through (safety net).
 * A response is claimed ('sending') before it is sent, so the two never send one twice; the website is also
 * idempotent on the response id. Rule: ./storefrontReviewRule.ts. HTTP call: ./postReview.ts.
 */
import pool from '../db';
import { ensureColumns } from '../dbSchemaGuard';
import { isStopped, notStoppedSql, runStopRequested } from '../sop/workflowStop';
import { evaluationClassRanSql } from './classEvaluationRule';
import { postFeedbackReview } from './postReview';
import { duplicateLearnerSql, reviewOwedSql } from './storefrontReviewRule';

export type ReviewOutcome = 'approved' | 'pending' | 'skipped' | 'error' | 'not_sent';

/** The Execution tab's stop key of one response. */
export const feedbackStopKeySql = (fr = 'fr') => `'feedback:' || ${fr}.id::text`;

let ready: Promise<void> | null = null;
/** Adds the tracking columns. When the review columns are first made, every row already there is 'legacy': history is never sent. */
export function ensureFeedbackTrackingColumns(): Promise<void> {
  ready ??= (async () => {
    await ensureColumns(pool, 'feedback_form_response', { trainer_emailed_at: 'TIMESTAMPTZ' });
    const { rows } = await pool.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'feedback_form_response' AND column_name = 'storefront_review_status'`);
    if (rows.length > 0) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`ALTER TABLE feedback_form_response ADD COLUMN IF NOT EXISTS storefront_review_status TEXT`);
      await client.query(`ALTER TABLE feedback_form_response ADD COLUMN IF NOT EXISTS storefront_review_id INTEGER`);
      await client.query(`ALTER TABLE feedback_form_response ADD COLUMN IF NOT EXISTS storefront_review_at TIMESTAMPTZ`);
      await client.query(`UPDATE feedback_form_response SET storefront_review_status = 'legacy' WHERE storefront_review_status IS NULL`);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

/** `courseCode`: only for a calendar-only class, which has no course run in the TMS to read it from. */
export async function sendReview(responseId: string, courseCode: string | null = null): Promise<ReviewOutcome> {
  await ensureFeedbackTrackingColumns();
  if (await isStopped(`feedback:${responseId}`)) return 'not_sent';
  const { rows: [r] } = await pool.query(`
    WITH target AS (
      SELECT fr.id, ${duplicateLearnerSql('fr')} AS duplicate_learner
        FROM feedback_form_response fr LEFT JOIN course_run cr ON cr.id = fr.course_run_id
       WHERE fr.id = $1 AND ${reviewOwedSql('fr')} AND (fr.course_run_id IS NULL OR (${evaluationClassRanSql('cr')}))
         FOR UPDATE OF fr SKIP LOCKED
    )
    UPDATE feedback_form_response f
       SET storefront_review_status = CASE WHEN t.duplicate_learner THEN 'skipped:duplicate_learner' ELSE 'sending' END,
           storefront_review_at = CASE WHEN t.duplicate_learner THEN NULL ELSE NOW() END
      FROM target t WHERE f.id = t.id
    RETURNING f.id, f.answers, f.learner_name, f.course_run_id, t.duplicate_learner`, [responseId]);
  if (!r) return 'not_sent';   // already sent, being sent, or the class was cancelled
  if (r.duplicate_learner) return 'skipped';

  const result = await postFeedbackReview({
    responseId: r.id, courseRunId: r.course_run_id, courseCode, learnerName: r.learner_name, answers: r.answers || {},
  }).catch((err) => ({ posted: false, error: String(err) }) as Awaited<ReturnType<typeof postFeedbackReview>>);
  const status = result.posted ? (result.status === 'pending' ? 'pending' : 'approved') : result.skipped ? `skipped:${result.skipped}` : 'error';
  await pool.query(
    `UPDATE feedback_form_response
        SET storefront_review_status = $2, storefront_review_id = COALESCE($3, storefront_review_id),
            storefront_review_at = CASE WHEN $4 THEN NOW() ELSE NULL END
      WHERE id = $1`,
    [r.id, status, result.posted ? result.reviewId ?? null : null, result.posted]);
  if (status === 'error') console.error(`[feedback] website review for response ${r.id} failed, tried again at 7:30 PM: ${result.error || 'unknown'}`);
  return status.startsWith('skipped:') ? 'skipped' : status as ReviewOutcome;
}

/** The learner's submit: never waits, never throws. */
export function postReviewSoon(responseId: string, courseCode: string | null = null): void {
  setImmediate(() => {
    sendReview(responseId, courseCode).catch((e) => console.error(`[feedback] website review for response ${responseId} not sent:`, e instanceof Error ? e.message : e));
  });
}

/** The 7:30 PM job: every response still owed a review, of a class that is not Cancelled. */
export async function postPendingReviews(): Promise<{ posted: number; held: number; skipped: number; failed: number }> {
  const stats = { posted: 0, held: 0, skipped: 0, failed: 0 };
  await ensureFeedbackTrackingColumns();
  const { rows } = await pool.query(`
    SELECT fr.id
      FROM feedback_form_response fr JOIN course_run cr ON cr.id = fr.course_run_id
     WHERE ${reviewOwedSql('fr')}
       AND ${evaluationClassRanSql('cr')}
       AND ${await notStoppedSql(feedbackStopKeySql('fr'))}
     ORDER BY fr.submitted_at ASC`);
  for (const { id } of rows) {
    if (await runStopRequested()) break;   // stopped on the Execution tab
    const outcome = await sendReview(id);
    if (outcome === 'approved') stats.posted++;
    else if (outcome === 'pending') stats.held++;
    else if (outcome === 'skipped') stats.skipped++;
    else if (outcome === 'error') stats.failed++;
  }
  return stats;
}
