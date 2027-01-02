import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sameClassOf, trainerClashes, type ClassDaySlot } from '../lib/trainers/trainerClashOverlap';
import { mergedClassType } from '../lib/trainers/sameClassMergeRule';

const run = (runId: string, classType: string, courseCode = 'TGS-1', startTime = '09:30', endTime = '18:30'): ClassDaySlot => ({
  key: runId, runId, date: '2027-01-06', startTime, endTime, trainers: ['t@x.sg'],
  ...sameClassOf({ courseCode, startDate: '2027-01-06', endDate: '2027-01-07', classType }),
});

test('one course at the same hours, Physical and Virtual, is one class', () => {
  assert.equal(trainerClashes([run('1', 'Physical'), run('2', 'Virtual')]).size, 0);
  assert.equal(trainerClashes([run('1', 'Hybrid'), run('2', 'Virtual')]).size, 0);
  assert.equal(trainerClashes([run('1', 'Hybrid'), run('2', 'Hybrid')]).size, 0);
});

test('a different course, other hours or an External run still clashes', () => {
  assert.equal(trainerClashes([run('1', 'Physical'), run('2', 'Physical')]).size, 2);
  assert.equal(trainerClashes([run('1', 'Virtual'), run('2', 'Virtual')]).size, 2);
  assert.equal(trainerClashes([run('1', 'Physical'), run('2', 'Virtual', 'TGS-2')]).size, 2);
  assert.equal(trainerClashes([run('1', 'Physical'), run('2', 'Virtual', 'TGS-1', '14:00', '18:30')]).size, 2);
  assert.equal(trainerClashes([run('1', 'Physical'), run('2', 'External')]).size, 2);
});

test('Physical with Virtual becomes Hybrid; same types stay', () => {
  assert.equal(mergedClassType(['Physical', 'Virtual']), 'Hybrid');
  assert.equal(mergedClassType(['Hybrid', 'Physical']), 'Hybrid');
  assert.equal(mergedClassType([null, 'Virtual']), 'Hybrid');
  assert.equal(mergedClassType(['Physical', 'Physical']), null);
  assert.equal(mergedClassType(['Virtual', 'Virtual']), null);
});

test('no assignment path overrides or skips the clash check', () => {
  const read = (f: string) => readFileSync(f, 'utf8');
  assert.ok(!read('lib/trainers/assignTrainerToRun.ts').includes('allowClash'));
  for (const f of [
    'pages/api/admin/move-class-to-run.ts',
    'pages/api/external/move-class.ts',
    'pages/api/external/upcoming-course-runs.ts',
    'pages/api/admin/course-sessions/update-trainer.ts',
  ]) assert.match(read(f), /trainerClashFor\(/, f);
});
