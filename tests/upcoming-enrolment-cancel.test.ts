import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canCancelUpcoming, upcomingCancelBlocker, upcomingCancelVia } from '../lib/enrolment/upcomingCancelRule';

// User request, 2026-12-25: a Cancel button at the end of each record, for upcoming enrolments only.
const today = '2026-12-25';

test('only an enrolment of a class that has not started can be cancelled', () => {
  assert.equal(canCancelUpcoming({ startDate: '2026-12-26', today, status: 'Confirmed' }), true);
  assert.equal(canCancelUpcoming({ startDate: '2026-12-24', today, status: 'Confirmed' }), false);
  assert.equal(canCancelUpcoming({ startDate: null, today, status: 'Confirmed' }), false);
  for (const status of ['Cancelled', 'Admin Removed', 'withdrawn']) {
    assert.equal(canCancelUpcoming({ startDate: '2026-12-30', today, status }), false, status);
  }
  assert.ok(upcomingCancelBlocker({ startDate: '2026-12-01', today, status: 'Confirmed' }));
});

test('an application still open is cancelled as an application', () => {
  assert.equal(upcomingCancelVia({ hasEnrolmentRef: true, companyApplicationId: 'x', confirmedDirectApplication: false }), 'company_application');
  assert.equal(upcomingCancelVia({ hasEnrolmentRef: false, companyApplicationId: null, confirmedDirectApplication: true }), 'direct_application');
  assert.equal(upcomingCancelVia({ hasEnrolmentRef: true, companyApplicationId: null, confirmedDirectApplication: false }), 'enrolment');
});

test('TPGateway is cancelled before the TMS, and Google Calendar follows last', () => {
  const src = readFileSync('lib/enrolment/cancelUpcomingEnrolment.ts', 'utf8');
  const body = src.slice(src.indexOf('export async function'));
  const order = ['upcomingCancelBlocker(', 'guardAttendedLearner(', 'cancelEnrolmentWithCleanup(', "SET enrolment_status = 'Admin Removed'", 'patchRunAttendee('].map((s) => body.indexOf(s));
  assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), order.join());
});

test('the past enrolment table has no Cancel button', () => {
  const src = readFileSync('components/admin/ClassManagementViews.tsx', 'utf8');
  assert.equal((src.match(/\ballowCancel\b(?=\s+onSearchAll)/g) || []).length, 1);
  assert.match(readFileSync('pages/api/admin/cancel-upcoming-enrolment.ts', 'utf8'), /roles: \['admin', 'trainingProvider', 'developer'\]/);
});
