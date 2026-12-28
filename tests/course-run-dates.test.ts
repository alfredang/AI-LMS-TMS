import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCourseRunDates } from '../lib/dateHelpers';

test('rescheduling shows the Singapore dates returned for run 1509795', () => {
  assert.equal(formatCourseRunDates({
    startDate: '2027-01-10T16:00:00.000Z',
    endDate: '2027-01-11T16:00:00.000Z',
  }), '2027-01-11–2027-01-12');
});

test('date-only run values stay unchanged across a year boundary', () => {
  assert.equal(formatCourseRunDates({
    startDate: '2026-12-31', endDate: '2027-01-01',
  }), '2026-12-31–2027-01-01');
});

test('a missing end date leaves the start date visible', () => {
  assert.equal(formatCourseRunDates({
    startDate: '2026-12-31T16:00:00Z', endDate: null,
  }), '2027-01-01');
});
