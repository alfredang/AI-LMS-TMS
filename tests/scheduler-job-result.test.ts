import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { jobResultFailure } from '../lib/scheduler/jobResultRule';

// 2026-12-17: jobs that return { success: false } were stored as a successful run, so a workflow's
// Stopped status could never show them. A returned failure now counts; a run that skipped itself
// because another was still going does not.

test('a returned success: false is a failed run', () => {
  assert.equal(jobResultFailure({ success: false, error: 'No training provider configured' }), 'No training provider configured');
  assert.equal(jobResultFailure({ success: false, message: 'Internal processing error', error: 'boom' }), 'boom');
  assert.equal(jobResultFailure({ success: false }), 'The job reported success: false');
});

test('success, no flag, or a skipped overlapping run is not a failure', () => {
  assert.equal(jobResultFailure({ success: true, errors: 3 }), null);
  assert.equal(jobResultFailure({ sent: 2 }), null);
  assert.equal(jobResultFailure(undefined), null);
  assert.equal(jobResultFailure({ success: false, message: 'Skipped — another run is already in progress' }), null);
});

test('the scheduler applies the rule to direct handlers', () => {
  const s = fs.readFileSync('lib/scheduler/scheduler.ts', 'utf8');
  assert.match(s, /data = await directHandler\(\);\s*\/\/[^\n]*\n\s*const failure = jobResultFailure\(data\);\s*if \(failure\) throw new Error\(failure\);/);
});

test('a company order never puts its booking contact on the class', () => {
  const s = fs.readFileSync('lib/orderIntake/orderIntake.ts', 'utf8');
  assert.match(s, /const company = row\.form_kind === 'company';/);
  assert.match(s, /if \(run && company\) \{/);
  assert.match(s, /attendees: company \? \[\] : \[email\]/);
});
