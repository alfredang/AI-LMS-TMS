import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildEvaluationEmailText, resolveEvaluationRecipients, splitEmails } from '../pages/api/external/auto-send-class-evaluation';
import { EVALUATION_LATE_DAYS, evaluationEmailClassSql, evaluationSubject } from '../lib/feedback/classEvaluationRule';

const CC = ['angch@tertiaryinfotech.com', 'tansc@tertiaryinfotech.com'];

test('trainer is To, the CC list is Cc', () => {
  assert.deepEqual(resolveEvaluationRecipients(['trainer.two@example.com'], CC), {
    to: ['trainer.two@example.com'], cc: CC, noTrainer: false,
  });
});

test('a trainer who is also on the CC list is not copied twice', () => {
  assert.deepEqual(resolveEvaluationRecipients(['ANGCH@tertiaryinfotech.com'], CC), {
    to: ['ANGCH@tertiaryinfotech.com'], cc: ['tansc@tertiaryinfotech.com'], noTrainer: false,
  });
});

test('no trainer: the CC list becomes To', () => {
  assert.deepEqual(resolveEvaluationRecipients([], CC), { to: CC, cc: [], noTrainer: true });
});

test('nobody to send to', () => {
  assert.equal(resolveEvaluationRecipients([], []), null);
});

test('splitEmails trims, splits on comma/semicolon/space and de-duplicates', () => {
  assert.deepEqual(splitEmails(' a@x.com, b@x.com;A@x.com  c@x.com ,'), ['a@x.com', 'b@x.com', 'c@x.com']);
  assert.deepEqual(splitEmails(null), []);
});

// User request, 2026-12-29: run 1553902 (no trainer, so Pending on its last day) and feedback given after the
// evening's run were never emailed.
test('a class with no trainer (Pending) gets its evaluation; a Cancelled or deleted one does not', () => {
  const sql = evaluationEmailClassSql('cr');
  assert.match(sql, /class_status::text IS DISTINCT FROM 'Cancelled'/);
  assert.match(sql, /is_deleted, false\) = false/);
  assert.doesNotMatch(sql, /'Confirmed'/);
});

test('late feedback goes with a later run, up to 14 days after the class ended', () => {
  assert.equal(EVALUATION_LATE_DAYS, 14);
  assert.match(evaluationEmailClassSql('cr'), /end_date BETWEEN .+ - 14 AND /);
  const p = { tag: 'TIA', courseTitle: 'Course A', runCode: '1000001' };
  assert.equal(evaluationSubject({ ...p, late: false, noTrainer: false }), '[TIA] Class Evaluation - Course A (1000001)');
  assert.equal(evaluationSubject({ ...p, late: true, noTrainer: true }),
    '[TIA] Class Evaluation - Course A (1000001) - late feedback - no trainer on record');
  const body = (late: boolean) => buildEvaluationEmailText({ trainerNames: ['T'], courseTitle: 'Course A', courseCode: 'C',
    late, ratingFields: [], commentFields: [], responses: [], companyName: 'Co' });
  assert.match(body(true), /late evaluation feedback/);
  assert.doesNotMatch(body(false), /late/);
});

test('the job uses the rule for both the email and the website reviews', () => {
  const src = readFileSync('pages/api/external/auto-send-class-evaluation.ts', 'utf8');
  assert.match(src, /\$\{evaluationEmailClassSql\('cr'\)\}/);
  assert.match(readFileSync('lib/feedback/storefrontReview.ts', 'utf8'), /\$\{evaluationClassRanSql\('cr'\)\}/);
  assert.match(src, /reviews = await postPendingReviews\(\)/);
  assert.doesNotMatch(src, /class_status = 'Confirmed'/);
});
