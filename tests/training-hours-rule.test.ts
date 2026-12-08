import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trainingHoursClassSql } from '../lib/trainer/trainingHoursRule';

// 2026-12-08: Training Hours counted every ended run assigned to the trainer, so
// cancelled, empty and duplicate runs inflated the totals (92 shown, ~50 real).

test('cancelled and deleted classes never count', () => {
  const sql = trainingHoursClassSql('cr');
  assert.match(sql, /NOT COALESCE\(cr\.is_deleted, false\)/);
  assert.match(sql, /cr\.class_status::text, ''\) <> 'Cancelled'/);
});

test('a class counts only once it has ended, Singapore time', () => {
  assert.match(trainingHoursClassSql('cr'), /cr\.end_date <= \(now\(\) AT TIME ZONE 'Asia\/Singapore'\)::date/);
});

test('a class needs an enrolled learner under the one class-membership rule', () => {
  const sql = trainingHoursClassSql('cr');
  assert.match(sql, /FROM enrollment th_e\s+WHERE th_e\.course_run_id = cr\.id/);
  assert.match(sql, /LOWER\(COALESCE\(th_e\.enrolment_status/);
});

test('a class needs real e-attendance: a learner marked present in a live session', () => {
  const sql = trainingHoursClassSql('cr');
  assert.match(sql, /th_s\.course_run_id = cr\.id/);
  assert.match(sql, /NOT COALESCE\(th_s\.deleted, false\)/);
  assert.match(sql, /th_a\.is_present/);
});

test('rejects an unsafe alias', () => {
  assert.throws(() => trainingHoursClassSql('cr; DROP'));
});
