import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAskedDate, pickSchedule, scheduleKind } from '../lib/reschedule/rescheduleTargetRule';

// User rules 2026-12-21: every WSQ reschedule request starts the flow in the TMS, also one the
// learner typed by hand ("New Start Date: april"); the new class comes from the website's schedule.

const TODAY = '2026-12-21';
// TGS-2024044052 on the website, 21 Dec 2026.
const SCHEDULES = [
  { raw: '7/14/20/21/28 Feb 2027 (Sat/Sun)', start: '2027-02-07', end: '2027-02-28' },
  { raw: '8-12 Feb 2027 (Mon-Fri)', start: '2027-02-08', end: '2027-02-12' },
  { raw: '7/14/20/21/28 Mar 2027 (Sat/Sun)', start: '2027-03-07', end: '2027-03-28' },
  { raw: '4/11/17/18/25 Apr 2027 (Sat/Sun)', start: '2027-04-04', end: '2027-04-25' },
  { raw: '12-16 Apr 2027 (Mon-Fri)', start: '2027-04-12', end: '2027-04-16' },
  { raw: '10-14 May 2027 (Mon-Fri)', start: '2027-05-10', end: '2027-05-14' },
];

test('what the learner typed is read as a date or a month', () => {
  assert.deepEqual(parseAskedDate('april', TODAY), { kind: 'month', year: 2027, month: 4 });
  assert.deepEqual(parseAskedDate('Apr 2028', TODAY), { kind: 'month', year: 2028, month: 4 });
  assert.deepEqual(parseAskedDate('December', TODAY), { kind: 'month', year: 2026, month: 12 });
  assert.deepEqual(parseAskedDate('04/2027', TODAY), { kind: 'month', year: 2027, month: 4 });
  assert.deepEqual(parseAskedDate('2027-04-12', TODAY), { kind: 'date', date: '2027-04-12' });
  assert.deepEqual(parseAskedDate('12/4/2027', TODAY), { kind: 'date', date: '2027-04-12' });
  assert.deepEqual(parseAskedDate('12 Apr 2027', TODAY), { kind: 'date', date: '2027-04-12' });
  assert.deepEqual(parseAskedDate('12th of April', TODAY), { kind: 'date', date: '2027-04-12' });
  assert.deepEqual(parseAskedDate('April 12, 2027', TODAY), { kind: 'date', date: '2027-04-12' });
  assert.deepEqual(parseAskedDate('any time', TODAY), { kind: 'none' });
  assert.deepEqual(parseAskedDate('', TODAY), { kind: 'none' });
  assert.deepEqual(parseAskedDate('31/02/2027', TODAY), { kind: 'none' });
});

test('a class is a weekend or a weekday class by the website label, else by its dates', () => {
  assert.equal(scheduleKind(SCHEDULES[0]), 'weekend');
  assert.equal(scheduleKind(SCHEDULES[1]), 'weekday');
  assert.equal(scheduleKind({ start: '2027-04-04', end: '2027-04-25' }), 'weekend');
  assert.equal(scheduleKind({ start: '2027-04-12', end: '2027-04-16' }), 'weekday');
});

test('"april" from a Sat/Sun class moves to the website\'s Sat/Sun class in April', () => {
  const pick = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('april', TODAY), today: TODAY, current: { start: '2027-02-07', end: '2027-02-11' } });
  assert.equal(pick.status, 'picked');
  assert.equal(pick.status === 'picked' && pick.schedule.start, '2027-04-04');
  const weekday = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('april', TODAY), today: TODAY, current: { start: '2027-02-08', end: '2027-02-12' } });
  assert.equal(weekday.status === 'picked' && weekday.schedule.start, '2027-04-12');
});

test('one class in the month is the class; an exact date must be a website date', () => {
  const may = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('May', TODAY), today: TODAY, current: { start: '2027-02-07', end: null } });
  assert.equal(may.status === 'picked' && may.schedule.start, '2027-05-10');
  const exact = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('12 Apr 2027', TODAY), today: TODAY, current: { start: '2027-02-07', end: null } });
  assert.equal(exact.status === 'picked' && exact.schedule.start, '2027-04-12');
  const off = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('5 Apr 2027', TODAY), today: TODAY, current: { start: '2027-02-07', end: null } });
  assert.equal(off.status, 'staff');
  assert.match(off.status === 'staff' ? off.reason : '', /no class of this course starting 2027-04-05/);
});

test('staff choose when nothing fits: no class that month, unreadable date, the same class, a past date', () => {
  const none = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('July', TODAY), today: TODAY, current: { start: '2027-02-07', end: null } });
  assert.equal(none.status, 'staff');
  assert.match(none.status === 'staff' ? none.reason : '', /no class of this course starting in July 2027/);
  assert.equal(pickSchedule({ schedules: SCHEDULES, asked: { kind: 'none' }, today: TODAY, current: { start: '2027-02-07', end: null } }).status, 'staff');
  // The class the learner is in is never the new class.
  const same = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('2027-02-07', TODAY), today: TODAY, current: { start: '2027-02-07', end: null } });
  assert.equal(same.status, 'staff');
  // A date that has started is not offered.
  const past = pickSchedule({ schedules: SCHEDULES, asked: parseAskedDate('feb', '2027-02-08'), today: '2027-02-08', current: { start: '2027-03-07', end: null } });
  assert.equal(past.status, 'staff');
});
