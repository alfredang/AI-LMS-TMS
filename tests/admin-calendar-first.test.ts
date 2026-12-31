import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { adminCalendarState, classGuestRefusal } from '../lib/calendar/adminCalendarStateRule';
import { attendeeDiffCount } from '../lib/calendar/attendeeDiffs';

// User rule, 2026-12-25: every enrolment, edit and delete starts on the TMS Admin Calendar, and the
// Admin Calendar updates Google Calendar. No screen syncs with, or reads its ticks from, Google.
const read = (p: string) => readFileSync(p, 'utf8');

test('a class is on the Admin Calendar or the reason it is not is given', () => {
  assert.deepEqual(adminCalendarState({ shown: true, courseCode: 'TGS-2026000001' }), { onCalendar: true, gap: null });
  assert.equal(adminCalendarState({ shown: false, courseCode: 'C209', enrolled: true }).gap, 'other_calendar');
  assert.equal(adminCalendarState({ shown: false, courseCode: 'TGS-2026000001' }).gap, 'not_enrolled');
  assert.equal(adminCalendarState({ shown: false, courseCode: 'TGS-2026000001', enrolled: true }).gap, 'not_shown');
  assert.equal(adminCalendarState({ shown: true, removed: true }).gap, 'class_removed');
});

test('the calendar sync routes never read Google Calendar', () => {
  for (const file of ['pages/api/admin/da-sync-calendar.ts', 'pages/api/admin/da-add-to-calendar.ts',
    'pages/api/admin/check-calendar-trainers.ts', 'pages/api/admin/enrolment-actions.ts',
    'pages/api/admin/upcoming-enrolment.ts', 'lib/calendar/adminCalendarSync.ts', 'lib/calendar/directApplicationAdminCalendar.ts']) {
    assert.doesNotMatch(read(file), /googleapis|events\.list|getCalendarReadClient|readRunGuests/, file);
  }
});

test('no screen offers a Google Calendar switch, tick or prompt', () => {
  const editor = read('components/admin/ClassManagementViews.tsx');
  assert.doesNotMatch(editor, /syncCalendarOnSave|reschedSyncCalendar|add-trainer-to-calendar|Update Google Calendar\?/);
  assert.equal(existsSync('pages/api/admin/add-trainer-to-calendar.ts'), false);
  const direct = read('components/admin/DirectApplicationViews.tsx');
  assert.doesNotMatch(direct, /toggleDaField\(app\.id, 'calendar'|checked=\{!!app\.calendar_added\}/);
  assert.doesNotMatch(read('pages/api/admin/da-toggle-field.ts'), /calendar_added/);
  assert.match(read('components/admin/CompanyApplicationViews.tsx'), /checked=\{row\._on_admin_calendar === '1'\}/);
  assert.match(read('components/UpcomingClassesTable.tsx'), /'Check Admin Calendar'/);
});

test('people are changed on the class, never on the Google event alone', () => {
  assert.doesNotMatch(read('components/admin/CalendarAttendeesPanel.tsx'), /action: 'add'|onChange=\{\(\) => toggle\(p, 'onGcal'\)\}/);
  assert.doesNotMatch(read('components/admin/MoveClassModal.tsx'), /onCalendar|calendarExclude/);
  const diffs = read('lib/calendar/attendeeDiffs.ts');
  assert.doesNotMatch(diffs, /calendar-attendees/);
  // Only the shared watcher can trigger Google work.
  assert.doesNotMatch(diffs, /reconcile-run-calendar|triggerClassCalendarSync|flushCalendarStatus/);
  assert.match(diffs, /enrol-learner-tpg/);
  assert.equal(attendeeDiffCount({ learnerAdd: [], learnerRemove: [], trainerAdd: [], trainerRemove: [], tpgPush: null, tpgClear: false,
    learnerTpgEnrol: [], learnerTpgCancel: [], joins: ['a@x.sg'], leaves: ['b@x.sg'] }), 0);
});

test('legacy roster callbacks cannot directly change Google Calendar', () => {
  assert.match(read('lib/calendar/triggerClassCalendarSync.ts'), /await flushCalendarStatus\(courseRunId\)/);
  assert.match(read('pages/api/admin/assign-student.ts'), /syncCalendar !== false\) triggerClassCalendarSync/);
  assert.match(read('pages/api/admin/move-class-to-run.ts'), /syncCalendar = true,/);
  for (const file of ['pages/api/admin/remove-enrollment.ts', 'pages/api/trainer/remove-learner-from-class.ts', 'pages/api/admin/remove-trainer.ts']) {
    const src = read(file);
    assert.ok(src.lastIndexOf('removeFromGoogleEvent(') > src.search(/Admin Removed'|DELETE FROM course_run_trainer/), file);
  }
});

test('a company learner goes on the TMS class before the Google event', () => {
  const src = read('lib/autoEnrolCompanyApplications.ts');
  const fn = src.slice(src.indexOf('async function setUpCompanyLearnerClass('), src.indexOf('export async function setUpCompanyOrderClass('));
  assert.ok(fn.indexOf('createNativeEnrolment(') > 0 && fn.indexOf('createNativeEnrolment(') < fn.indexOf('addCaLearnerToCalendar('));
});

test('the attendee APIs only let Google follow the class', () => {
  assert.equal(classGuestRefusal('add', true), null);
  assert.equal(classGuestRefusal('remove', false), null);
  assert.match(classGuestRefusal('add', false) || '', /not on the class/);
  assert.match(classGuestRefusal('remove', true) || '', /still on the class/);
  for (const file of ['pages/api/admin/calendar-attendees.ts', 'pages/api/external/calendar-attendees.ts']) {
    assert.match(read(file), /changeClassGuest\(/, file);
    assert.doesNotMatch(read(file), /patchRunAttendee/, file);
  }
});
