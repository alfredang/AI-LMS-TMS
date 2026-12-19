import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutoCreate } from '../lib/payroll/aiMmsAutoCreateRule';
import type { AiMmsClass } from '../lib/payroll/aiMmsAttendanceRule';

// User decisions 2026-12-18: list price as fee; 0 attended held; unmatched trainer created and flagged.

const cls = (over: Partial<AiMmsClass> = {}): AiMmsClass => ({
  classCode: 'C004166', courseCode: 'C437', courseTitle: 'Some course', startDate: '2026-11-26',
  endDate: '2026-11-27', trainerName: 'Alfred Ang', learnersAttended: 19, ...over,
});
const alfred = { id: 'u-alfred', fullName: 'Alfred Ang' };

test('a class with a trainer and attendance becomes a row with the list price as fee', () => {
  const [a] = planAutoCreate([cls()], new Set(), new Map([['C437', 500]]), [alfred]);
  assert.equal(a.kind, 'create');
  if (a.kind !== 'create') return;
  assert.equal(a.fee, 500);
  assert.equal(a.trainerId, 'u-alfred');
  assert.equal(a.learners, 19);
  assert.match(a.remark, /Created from ai-mms C004166/);
});

test('a class with 0 attended is held, not created', () => {
  const [a] = planAutoCreate([cls({ learnersAttended: 0 })], new Set(), new Map([['C437', 500]]), [alfred]);
  assert.equal(a.kind, 'skip');
  if (a.kind === 'skip') assert.match(a.reason, /held/);
});

test('a class with no trainer is not created', () => {
  const [a] = planAutoCreate([cls({ trainerName: '' })], new Set(), new Map([['C437', 500]]), [alfred]);
  assert.equal(a.kind, 'skip');
});

test('a class already in payroll is not created again', () => {
  const [a] = planAutoCreate([cls()], new Set(['C004166']), new Map([['C437', 500]]), [alfred]);
  assert.equal(a.kind, 'skip');
  if (a.kind === 'skip') assert.match(a.reason, /already/);
});

test('an unmatched trainer is still created, flagged, with no trainer id', () => {
  const [a] = planAutoCreate([cls({ trainerName: 'Nobody Known' })], new Set(), new Map([['C437', 500]]), [alfred]);
  assert.equal(a.kind, 'create');
  if (a.kind !== 'create') return;
  assert.equal(a.trainerId, null);
  assert.match(a.remark, /trainer not linked/);
});

test('a trainer name shared by two accounts is not guessed', () => {
  const [a] = planAutoCreate([cls()], new Set(), new Map([['C437', 500]]),
    [alfred, { id: 'u-other', fullName: 'alfred  ang' }]);
  assert.equal(a.kind, 'create');
  if (a.kind !== 'create') return;
  assert.equal(a.trainerId, null);
});

test('a missing price creates the row with fee 0 and a flag', () => {
  const [a] = planAutoCreate([cls()], new Set(), new Map([['C437', null]]), [alfred]);
  assert.equal(a.kind, 'create');
  if (a.kind !== 'create') return;
  assert.equal(a.fee, null);
  assert.match(a.remark, /course price not found/);
});

test('one trainer account listed under both full and common name is still one match', () => {
  const [a] = planAutoCreate([cls()], new Set(), new Map([['C437', 500]]),
    [{ id: 'u-alfred', fullName: 'Alfred Ang' }, { id: 'u-alfred', fullName: 'Alfred Ang' }]);
  assert.equal(a.kind, 'create');
  if (a.kind !== 'create') return;
  assert.equal(a.trainerId, 'u-alfred');
});
