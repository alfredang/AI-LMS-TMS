import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REVIEW_PUBLISH_MIN_AVERAGE, duplicateLearnerSql, reviewAverage, reviewIsPublished, reviewOwedSql, reviewRatings, reviewSkippedReason } from '../lib/feedback/storefrontReviewRule';
import { COURSE_FEEDBACK_PHASES } from '../components/training-provider/courseFeedbackPhases';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User request, 2026-12-30: "trigger to ai-mms on the course feedback and add the course review to the
// storefront for those 3 stars and above; send the course evaluation email to trainers at 7:30pm".

const src = (p: string) => readFileSync(p, 'utf8');
const answers = (a: unknown, b: unknown, c: unknown) => ({ rate_learning_objectives: a, rate_trainer_knowledge: b, rate_training_environment: c });

test('an average of 3 stars or more is published, below 3 is held', () => {
  assert.equal(REVIEW_PUBLISH_MIN_AVERAGE, 3);
  assert.equal(reviewIsPublished(reviewAverage(answers(3, 3, 3))), true);
  assert.equal(reviewIsPublished(reviewAverage(answers(5, 2, 2))), true);
  assert.equal(reviewIsPublished(reviewAverage(answers(3, 3, 2))), false);
  assert.equal(reviewIsPublished(reviewAverage(answers(1, 1, 1))), false);
  assert.equal(reviewIsPublished(reviewAverage({})), false);
});

test('only real 1 to 5 ratings are sent', () => {
  assert.deepEqual(reviewRatings(answers('4', 0, 6)), { 1: 4 });
  assert.deepEqual(reviewRatings(null), {});
  assert.equal(reviewAverage(answers('4', '', undefined)), 4);
});

test('the review is sent when the learner submits, on the web form and in the app, without making them wait', () => {
  for (const file of ['pages/api/feedback-form/submit.ts', 'pages/api/mobile/feedback.ts']) {
    assert.match(src(file), /postReviewSoon\(/, file);
    assert.doesNotMatch(src(file), /await (postReviewSoon|sendReview|postFeedbackReview)/, file);
  }
  assert.match(src('lib/feedback/storefrontReview.ts'), /setImmediate\(/);
});

test('one sender claims each response, so the submit and the 7:30 PM job never send it twice', () => {
  assert.match(src('lib/feedback/storefrontReview.ts'), /ELSE 'sending' END/);
  assert.match(reviewOwedSql(), /IS NULL OR fr\.storefront_review_status = 'error'/);
  assert.match(reviewOwedSql(), /= 'sending' AND fr\.storefront_review_at < NOW\(\) - INTERVAL '10 minutes'/);
  assert.match(duplicateLearnerSql(), /'approved', 'pending', 'legacy', 'sending'/);
  for (const file of ['pages/api/external/auto-send-class-evaluation.ts', 'pages/api/feedback-form/submit.ts', 'pages/api/mobile/feedback.ts']) {
    assert.doesNotMatch(src(file), /postFeedbackReview/, file);
  }
});

test('every skipped review says why', () => {
  const reasons = [...src('lib/feedback/postReview.ts').matchAll(/skipped: '([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(reasons.length >= 5);
  for (const r of [...reasons, 'duplicate_learner']) assert.notEqual(reviewSkippedReason(`skipped:${r}`), 'No review for this response', r);
  assert.equal(reviewSkippedReason(null), '');
  assert.equal(reviewSkippedReason('error'), '');
});

test('the workflow: chart, 7:30 PM job and an Execution tab', () => {
  assert.deepEqual(SOP_FLOW_JOBS['course-feedback'], ['auto_send_class_evaluation']);
  const nodes = COURSE_FEEDBACK_PHASES.flatMap((p) => p.nodes);
  assert.equal(nodes.find((n) => n.id === 'f-rating')?.title, `Average ${REVIEW_PUBLISH_MIN_AVERAGE} stars or more?`);
  assert.equal(nodes.find((n) => n.id === 'f-evaluation')?.opens?.id, 'class-evaluation');
  assert.match(COURSE_FEEDBACK_PHASES.at(-1)!.hint, /7:30 PM/);
  assert.match(src('lib/sop/workflowExecutions.ts'), /'course-feedback': \[after\(feedbackColumns, courseFeedback\)\]/);
  assert.doesNotMatch(src('components/training-provider/courseFeedbackPhases.ts'), /@tertiary/);
});
