import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { existingMarkKey, newMarkKey, type MarkClaims, type MarkRow } from '../lib/attendance/maskedMark';

// 2026-12-31: the payroll pax recalculation copied SSG e-attendance again for classes whose NRICs were
// already masked, and added a second row with the full NRIC for the same learner.
const row = (nric: string, user_id: string | null = null, marked_via: string | null = 'ssg'): MarkRow => ({ nric, user_id, marked_via });
const none = (): MarkClaims => new Map();

test('a masked learner is recognised by the last 4 characters', () => {
  assert.equal(existingMarkKey('S1234567D', null, [row('****567D')], none()), '****567D');
  assert.equal(existingMarkKey('s1234567d', 'u1', [row('****567D', 'u1')], none()), '****567D');
  assert.equal(existingMarkKey('S1234567D', null, [row('Sxxxx567D')], none()), 'Sxxxx567D');
});

test('a row with the full NRIC wins, and another learner is never taken for this one', () => {
  assert.equal(existingMarkKey('S1234567D', null, [row('****567D'), row('S1234567D')], none()), 'S1234567D');
  assert.equal(existingMarkKey('S1234567D', null, [row('****568D'), row('S7654567D')], none()), null);
  assert.equal(existingMarkKey('S1234567D', 'u1', [row('****567D', 'u2')], none()), null);
});

test('two learners with the same last 4 keep a row each, and the same learner read twice keeps one', () => {
  const rows = [row('****567D'), row('*****567D')];
  const claims = none();
  const a = existingMarkKey('S1234567D', null, rows, claims)!;
  claims.set(a, 'S1234567D');
  const b = existingMarkKey('S7654567D', null, rows, claims)!;
  claims.set(b, 'S7654567D');
  assert.notEqual(a, b);
  assert.equal(existingMarkKey('S1234567D', null, rows, claims), a);
});

test('the row payroll already counts is used, not an older one with no source', () => {
  const rows = [row('****567D', 'u1', null), row('*****567D', null, 'ssg')];
  assert.equal(existingMarkKey('S1234567D', 'u1', rows, none()), '*****567D');
});

test('a new row of an old class is written masked, a recent class keeps the full NRIC', () => {
  assert.equal(newMarkKey('S1234567D', false, [], none()), 'S1234567D');
  assert.equal(newMarkKey('S1234567D', true, [], none()), '****567D');
  assert.equal(newMarkKey('S1234567D', true, [row('****567D', 'u2')], none()), '*****567D');
  assert.equal(newMarkKey('S1234567D', true, [], new Map([['****567D', 'S7654567D']])), '*****567D');
});

test('every writer of an SSG mark goes through the masked-row check', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  for (const file of ['lib/ssg/utils/upsertSsgAttendance.ts', 'pages/api/admin/sync-completed-classes.ts', 'pages/api/trainer/attendance-records.ts']) {
    const src = read(file);
    assert.match(src, /ssgMarkKey\(/, file);
    assert.match(src, /SSG_MARK_UPSERT_SQL, \[[^\]]*(\[0\]\.id)?[^\]]*, key, /, `${file} must upsert under the key ssgMarkKey gave`);
  }
});
