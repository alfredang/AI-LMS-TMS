import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveClassStatus, runHasLearnersSql, trainerClassVisible, trainerClassVisibleSql } from '../lib/class/confirmedClassRule';

test('an empty class is never Confirmed', () => {
  assert.equal(deriveClassStatus({ current: 'Confirmed', hasTrainer: true, hasLearners: false }), 'Pending');
  assert.equal(deriveClassStatus({ current: 'Pending', hasTrainer: true, hasLearners: false }), 'Pending');
  assert.equal(deriveClassStatus({ current: null, hasTrainer: true, hasLearners: false }), 'Pending');
});

test('a Pending class with a trainer and a learner becomes Confirmed', () => {
  assert.equal(deriveClassStatus({ current: 'Pending', hasTrainer: true, hasLearners: true }), 'Confirmed');
  assert.equal(deriveClassStatus({ current: 'Pending', hasTrainer: false, hasLearners: true }), 'Pending');
});

test('a Confirmed class with learners stays Confirmed', () => {
  assert.equal(deriveClassStatus({ current: 'Confirmed', hasTrainer: false, hasLearners: true }), 'Confirmed');
});

test('manual statuses and ended classes are kept', () => {
  assert.equal(deriveClassStatus({ current: 'Cancelled', hasTrainer: true, hasLearners: true }), 'Cancelled');
  assert.equal(deriveClassStatus({ current: 'Unconfirmed', hasTrainer: true, hasLearners: true }), 'Unconfirmed');
  assert.equal(deriveClassStatus({ current: 'Confirmed', hasTrainer: true, hasLearners: false, ended: true }), 'Confirmed');
});

test('trainer view: current/upcoming only Confirmed, past only with real enrolments', () => {
  assert.equal(trainerClassVisible({ status: 'Confirmed', ended: false, hasEnrolments: true }), true);
  assert.equal(trainerClassVisible({ status: 'Pending', ended: false, hasEnrolments: false }), false);
  assert.equal(trainerClassVisible({ status: 'Cancelled', ended: false, hasEnrolments: true }), false);
  assert.equal(trainerClassVisible({ status: 'Confirmed', ended: true, hasEnrolments: true }), true);
  assert.equal(trainerClassVisible({ status: 'Pending', ended: true, hasEnrolments: true }), true);
  assert.equal(trainerClassVisible({ status: 'Confirmed', ended: true, hasEnrolments: false }), false);
  assert.equal(trainerClassVisible({ status: 'Cancelled', ended: true, hasEnrolments: true }), false);
  assert.match(trainerClassVisibleSql('cr'), /class_status::text = 'Confirmed'/);
});

test('runHasLearnersSql calls the database rule and rejects unsafe aliases', () => {
  assert.equal(runHasLearnersSql('cr'), 'public.course_run_has_learners(cr.id, cr.course_run_id)');
  assert.throws(() => runHasLearnersSql('cr; drop'));
});

test('the default trainer no longer confirms an empty class on creation', () => {
  const sql = readFileSync('database/migrations/confirmed_class_needs_learners.sql', 'utf8');
  assert.match(sql, /BEFORE INSERT OR UPDATE OF class_status ON public\.course_run/);
  assert.match(sql, /NOT public\.course_run_has_learners\(r\.id, r\.course_run_id\)/);
});
