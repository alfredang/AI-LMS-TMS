import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesSavedSchedule, matchingPatterns, referencePattern, teachingDate } from '../lib/class/manualSessionPattern';

const slot = (date: string, startTime: string, endTime: string, modeOfTraining = '1') =>
  ({ startDate: date, endDate: date, startTime, endTime, modeOfTraining });

test('published rows must match times, dates and training modes even when counts agree', () => {
  const rows = [slot('2026-12-31','09:15','16:00'), slot('2026-12-31','16:00','18:00','8')];
  assert.ok(matchesSavedSchedule(rows, [rows[1], slot('20261231','09:15:00','16:00:00')]));
  assert.equal(matchesSavedSchedule(rows, [rows[0], { ...rows[1], endTime: '17:00' }]), false);
  assert.equal(matchesSavedSchedule(rows, [rows[0], { ...rows[1], modeOfTraining: '1' }]), false);
  assert.equal(matchesSavedSchedule(rows, [rows[0], rows[0]]), false);
});

test('a two-day run bridges a gap using only the new start and end, including assessment', () => {
  const rows = [slot('20261230','09:15','13:15'),slot('20261230','14:00','18:00'),
    slot('20270104','09:15','13:15'),slot('20270104','14:00','16:00'),slot('20270104','16:00','18:00','8')];
  const p = referencePattern('123','2026-12-30','2027-01-04',rows)!;
  assert.equal(p.slots[4].modeOfTraining, '8');
  assert.deepEqual(p.slots.map(s => teachingDate(s.day,p.days,'2026-12-31','2027-01-04')),
    ['2026-12-31','2026-12-31','2027-01-04','2027-01-04','2027-01-04']);
  assert.deepEqual(matchingPatterns([p],'2027-01-04','2027-01-04'), []);
  assert.equal(teachingDate(2,3,'2026-12-31','2027-01-04'), '');
  assert.equal(teachingDate(2,3,'2026-12-31','2027-01-02'), '2027-01-01');
});

test('only complete, ordered, supported sessions are offered as suggestions', () => {
  const single = (rows: ReturnType<typeof slot>[]) => referencePattern('124','2026-12-30','2026-12-30',rows);
  const evening = slot('20261230','18:00','22:00');
  assert.equal(single([evening])?.evening, true);
  assert.equal(single([]), null);
  assert.equal(single([evening, evening]), null);
  assert.equal(single([{ ...evening, startTime: '' }]), null);
  assert.equal(single([{ ...evening, modeOfTraining: '0' }]), null);
  assert.equal(single([{ ...evening, endDate: '20270102' }]), null);
  assert.equal(referencePattern('124','2026-12-30','2027-01-04',[evening]), null);
});
