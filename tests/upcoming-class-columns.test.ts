import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUpcomingColumnFilters, upcomingColumnOptionLabel, upcomingColumnResults } from '../lib/class/upcomingClassColumns';

const pending = {
  courseRunId: '1382037', courseTitle: 'Video Production', courseCode: 'TGS-123', classStatus: 'Pending', classType: 'Hybrid',
  startDateText: '2027-02-20', endDateText: '2027-02-21', enrolledLearners: 2, provisionalLearners: 5,
  assignedTrainerTpg: '', assignedTrainerLocal: '', trainerInCalendar: null, nextAvailableTrainer: 'Next Trainer',
  invitationOutcome: { state: 'pending', pendingTrainer: 'Pending Trainer', pendingSince: '2026-12-21' },
};
const accepted = {
  ...pending, courseRunId: '1382038', classStatus: 'Confirmed', provisionalLearners: 0,
  assignedTrainerLocal: 'Assigned Trainer', invitationOutcome: { state: 'accepted' },
};

test('header filters combine using displayed dates, learner totals and next trainer without changing the row', () => {
  const { matching, columns } = upcomingColumnResults([pending, accepted], {
    startDate: '2027-02-20', learners: '7', enrolment: 'provisional', nextTrainer: 'Next Trainer', invitation: 'pending',
  });
  assert.deepEqual(matching, [pending]);
  assert.equal(matching[0], pending);
  assert.deepEqual(columns.courseRunId, ['1382037', '1382038']);
  assert.deepEqual(columns.invitation, ['accepted', 'pending']);
  assert.deepEqual(upcomingColumnResults([accepted], { nextTrainer: 'Next Trainer' }).matching, []);
  assert.equal(upcomingColumnOptionLabel('startDate', '2027-02-20'), '20/02/2027');
});

test('invitation filters only accept Accepted and Pending, and omit exhausted and open invitations when selected', () => {
  assert.deepEqual(parseUpcomingColumnFilters('{"invitation":"declined","calendar":"matched"}'), { calendar: 'matched' });
  assert.equal(parseUpcomingColumnFilters('{'), null);
  const exhausted = { ...pending, invitationOutcome: { state: 'exhausted' } };
  const open = { ...pending, invitationOutcome: { state: 'open' } };
  assert.deepEqual(upcomingColumnResults([exhausted, open, accepted, pending], { invitation: 'accepted' }).matching, [accepted]);
  assert.deepEqual(upcomingColumnResults([exhausted, open, accepted, pending], {}).matching, [exhausted, open, accepted, pending]);
});

test('status and type accept multiple values, combine across columns, and have no Provisional status', () => {
  const filters = parseUpcomingColumnFilters(JSON.stringify({
    classStatus: ['Confirmed', 'Pending', 'Confirmed', 'Provisional'],
    classType: ['Virtual', 'Hybrid', 'Unknown'], courseCode: ['bad'],
  }));
  assert.deepEqual(filters, { classStatus: ['Confirmed', 'Pending'], classType: ['Virtual', 'Hybrid'] });
  const virtual = { ...accepted, classType: 'Virtual' };
  const cancelled = { ...pending, classStatus: 'Cancelled' };
  const physical = { ...accepted, classType: 'Physical' };
  const rows = [pending, virtual, cancelled, physical];
  const { matching, columns } = upcomingColumnResults(rows, filters!);
  assert.deepEqual(matching, [pending, virtual]);
  assert.deepEqual(columns.classStatus, ['Confirmed', 'Pending', 'Cancelled', 'Unconfirmed']);
  assert.deepEqual(upcomingColumnResults(rows, { classStatus: [], classType: [] }).matching, rows);
  assert.deepEqual(parseUpcomingColumnFilters('{"classStatus":"Pending","classType":"Virtual"}'),
    { classStatus: 'Pending', classType: 'Virtual' });
});
