/**
 * Course Feedback → course review on the storefront website (user request, 2026-12-30: "trigger to ai-mms on
 * the course feedback and add the course review to the storefront for those 3 stars and above"). Pure: no
 * database, no network. The sender is ./storefrontReview.ts.
 *
 * The website decides what is published: ai-mms `MMD_Reviews_Helper_Data::COURSE_PAGE_MIN_STARS`, used by
 * lms_feedback_review_api.php. REVIEW_PUBLISH_MIN_AVERAGE says the same here, for the chart and the Execution
 * tab: change the two together.
 */
export const REVIEW_PUBLISH_MIN_AVERAGE = 3;

/** A claim older than this was cut off (a deploy, a crash): the 7:30 PM job may take the response again. */
export const REVIEW_SENDING_STALE_MINUTES = 10;

/**
 * Course Feedback field id → Magento rating_id on the storefront review form. Verified against the live
 * product page markup, which posts ratings[1], ratings[2] and ratings[5].
 */
const RATING_FIELD_MAP: Record<string, string> = {
  rate_learning_objectives: '1', // course meets expectation
  rate_trainer_knowledge: '2', // trainer knowledgeable
  rate_training_environment: '5', // training environment
};

/** The 1-5 star ratings by storefront rating id, leaving out anything out of range or unreadable. */
export function reviewRatings(answers: Record<string, unknown> | null | undefined): Record<string, number> {
  const ratings: Record<string, number> = {};
  for (const [fieldId, ratingId] of Object.entries(RATING_FIELD_MAP)) {
    const n = Number(answers?.[fieldId]);
    if (Number.isFinite(n) && n >= 1 && n <= 5) ratings[ratingId] = Math.round(n);
  }
  return ratings;
}

/** The average the website judges: the ratings that were given. Null when none was. */
export function reviewAverage(answers: Record<string, unknown> | null | undefined): number | null {
  const given = Object.values(reviewRatings(answers));
  return given.length ? given.reduce((a, b) => a + b, 0) / given.length : null;
}

export const reviewIsPublished = (average: number | null): boolean => average !== null && average >= REVIEW_PUBLISH_MIN_AVERAGE;

/** Not sent yet, failed, or claimed by a send that never finished. */
export const reviewOwedSql = (fr = 'fr') => `(${fr}.storefront_review_status IS NULL OR ${fr}.storefront_review_status = 'error'
      OR (${fr}.storefront_review_status = 'sending' AND ${fr}.storefront_review_at < NOW() - INTERVAL '${REVIEW_SENDING_STALE_MINUTES} minutes'))`;

/**
 * One review per learner per class: another response of the same learner already has (or is getting) one, or
 * a later response of theirs is waiting too.
 */
export const duplicateLearnerSql = (fr = 'fr') => `EXISTS (SELECT 1 FROM feedback_form_response o
      WHERE o.course_run_id = ${fr}.course_run_id AND o.id <> ${fr}.id
        AND lower(trim(o.learner_name)) = lower(trim(${fr}.learner_name))
        AND (o.storefront_review_status IN ('approved', 'pending', 'legacy', 'sending')
             OR ((o.storefront_review_status IS NULL OR o.storefront_review_status = 'error') AND o.submitted_at > ${fr}.submitted_at)))`;

/** Why a response has no review, in plain words, for the Execution tab. */
export function reviewSkippedReason(status: string | null | undefined): string {
  if (status === 'legacy') return 'Received before the TMS sent reviews to the website';
  if (!status?.startsWith('skipped:')) return '';
  return ({
    duplicate_learner: 'This learner already has a review for the class: one review per learner per class',
    no_ratings: 'No star rating was given',
    no_learner_name: 'No learner name was given',
    no_sku: 'The course has no course code',
    no_course_run: 'The feedback names no class',
    not_configured: 'The website review connection is not set up on this server',
  } as Record<string, string>)[status.slice('skipped:'.length)] ?? 'No review for this response';
}
