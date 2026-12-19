import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNonWsqCourseCode,
  matchAiMmsClass,
  nonWsqClasses,
  normName,
  type AiMmsClass,
  type ManualRow,
} from '../lib/payroll/aiMmsAttendanceRule';

// User request 2026-12-18: non-WSQ attendance from ai-mms, preview only.

const cls = (over: Partial<AiMmsClass> = {}): AiMmsClass => ({
  classCode: 'C000017', courseCode: 'C138', courseTitle: 'Some course', startDate: '2026-12-01',
  endDate: '2026-12-02', trainerName: 'Alfred Ang', learnersAttended: 12, ...over,
});

const row = (over: Partial<ManualRow> = {}): ManualRow => ({
  id: 'm1', classTitle: 'Some course', courseCode: 'C138', trainerName: 'Alfred Ang',
  endDate: '2026-12-02', numLearners: 5, status: 'pending', ...over,
});

test('only C followed by a digit is non-WSQ', () => {
  assert.ok(isNonWsqCourseCode('C138'));
  assert.ok(isNonWsqCourseCode(' c1063 '));
  assert.ok(!isNonWsqCourseCode('TGS-2024043854'));
  assert.ok(!isNonWsqCourseCode('CASL-1'));
  assert.ok(!isNonWsqCourseCode(''));
  assert.ok(!isNonWsqCourseCode(null));
});

test('a class matches when course code, end date and trainer name agree', () => {
  const r = matchAiMmsClass(cls(), [row()]);
  assert.deepEqual(r, { kind: 'matched', manualId: 'm1', oldLearners: 5, newLearners: 12 });
});

test('names and codes are compared without case, spacing or punctuation', () => {
  assert.equal(normName('  Alfred  Ang. '), 'alfred ang');
  const r = matchAiMmsClass(cls({ courseCode: 'c138', trainerName: 'ALFRED ANG' }), [row()]);
  assert.equal(r.kind, 'matched');
});

test('a different trainer or end date does not match', () => {
  assert.equal(matchAiMmsClass(cls({ trainerName: 'Someone Else' }), [row()]).kind, 'no_match');
  assert.equal(matchAiMmsClass(cls({ endDate: '2026-12-03' }), [row()]).kind, 'no_match');
});

test('two possible rows are ambiguous and left for a person', () => {
  const r = matchAiMmsClass(cls(), [row({ id: 'a' }), row({ id: 'b' })]);
  assert.deepEqual(r, { kind: 'ambiguous', candidateIds: ['a', 'b'] });
});

test('a class with no trainer name is never matched', () => {
  assert.equal(matchAiMmsClass(cls({ trainerName: '' }), [row({ trainerName: '' })]).kind, 'no_match');
});

test('non-WSQ filter drops other codes and duplicate class codes', () => {
  const out = nonWsqClasses([
    cls({ classCode: 'C1', courseCode: 'C138' }),
    cls({ classCode: 'C1', courseCode: 'C138' }),
    cls({ classCode: 'C2', courseCode: 'TGS-2024043854' }),
    cls({ classCode: 'C3', courseCode: 'C209' }),
  ]);
  assert.deepEqual(out.map((c) => c.classCode), ['C1', 'C3']);
});
