import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 2026-12-31, run 1460107 (course TGS-2022014978, renewed as TGS-2026064861): the learner took SSG
// e-attendance in all 5 sessions, Past Attendance showed 60%. Every attendance sync asked SSG for the
// class under the retired c.course_code, SSG answered 404 "Not Found", and the class was skipped; only
// the sessions the trainer had open on E-Attendance were ticked.
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

const SYNCS = [
  'pages/api/external/auto-sync-attendance.ts',
  'pages/api/trainer/sync-attendance-from-ssg.ts',
  'pages/api/admin/sync-completed-classes.ts',
  'lib/ssg/syncRunSsgAttendance.ts',
  'lib/payroll/payrollPaxSync.ts',
  'lib/attendance/attendanceTallyFollowup.ts',
];

test('every SSG attendance sync sends the run\'s own course code, never the retired one', () => {
  for (const file of SYNCS) {
    const src = read(file);
    assert.match(src, /\$\{RUN_COURSE_CODE_SQL\} AS course_code/, `${file} must select RUN_COURSE_CODE_SQL`);
    assert.doesNotMatch(src, /(SELECT|,)\s*c\.course_code\s*,/, `${file} selects bare c.course_code`);
  }
});

test('the attendance percentage leaves out sessions SSG deleted', () => {
  const src = read('pages/api/trainer/attendance-summary.ts');
  assert.equal(src.match(/course_run_id = \$1 AND COALESCE\(deleted, false\) = false/g)?.length, 2);
});
