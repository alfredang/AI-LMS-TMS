import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { daCalendarWait, missingGuestDays, calendarReasonText, guestMissingMessage } from '../lib/calendar/applicantGuestRule';
import { daFundingLines, daEnrolmentResultHtml } from '../lib/directApplicationEnrolmentResultRule';
import { recipientsWithEscalationTeams, ESCALATION_ALWAYS_CC } from '../lib/staffTeams/staffTeamRule';
import { DA_ESCALATION_ORDER } from '../lib/directApplicationEscalationRule';

// CLAUDE.md "Direct Applications" (user rules, 2026-12-21): a confirmed applicant is ALWAYS on the
// Admin Calendar and on the class's Google event, whatever the enrolment, grant or invoice did. The
// flow order is enrol -> grant -> Admin Calendar -> Google Calendar -> Finance and Operations -> invoice.
const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');

test('only three things keep a confirmed applicant off the Google event; an enrolment ID is not one', () => {
  assert.equal(daCalendarWait({}), 'class_not_in_tms');
  assert.equal(daCalendarWait({ classUuid: '  ' }), 'class_not_in_tms');
  assert.equal(daCalendarWait({ classUuid: 'c' }), null);                                   // not enrolled, no grant: still added
  assert.equal(daCalendarWait({ classUuid: 'c', takenOff: true }), 'taken_off_class');
  assert.equal(daCalendarWait({ classUuid: 'c', movedAway: true }), 'moved_to_another_class');
  assert.equal(daCalendarWait({ classUuid: 'c', takenOff: true, movedAway: true }), 'moved_to_another_class');
});

test('the live guest list decides: a class day with none of the learner\'s emails is missing', () => {
  const days = ['2026-12-22', '2026-12-23'];
  const events = [
    { date: '2026-12-22', emails: ['Learner@X.sg ', 'other@x.sg'] },
    { date: '2026-12-23', emails: ['other@x.sg'] },
    { date: '2026-12-23', emails: ['second@x.sg'] },          // a second event that day (older series)
  ];
  assert.deepEqual(missingGuestDays(days, events, ['learner@x.sg']), ['2026-12-23']);
  assert.deepEqual(missingGuestDays(days, events, ['learner@x.sg', 'SECOND@x.sg']), []);   // any of their emails, any event of the day
  assert.deepEqual(missingGuestDays(days, events, ['nobody@x.sg']), days);
  assert.deepEqual(missingGuestDays(days, events, ['nobody@x.sg'], '2026-12-23'), ['2026-12-23']);   // past days are not chased
  assert.deepEqual(missingGuestDays(days, [], []), days);
});

test('the alert says which days and why, in words', () => {
  assert.equal(calendarReasonText('mapped_schedule_changed'), "the event's time was changed by hand on Google Calendar");
  assert.equal(calendarReasonText('some_new_code'), 'some new code');
  assert.equal(guestMissingMessage({ days: ['2026-12-23'], reasons: ['multiple_calendar_matches', 'multiple_calendar_matches'] }),
    "The learner is not on the class's Google Calendar event for 23 Dec 2026: more than one event matches the class on that day.");
  assert.match(guestMissingMessage({ days: [], error: 'quota' }), /^The learner could not be added to the class's Google Calendar event \(quota\)\.$/);
});

test('the calendar add needs a confirmed application only, and only the class\'s own event', () => {
  const code = src('lib/calendar/applicationCalendar.ts');
  assert.doesNotMatch(code, /pendingBooking|pendingFundedCalendar/);
  // The Direct Application branch asks only for a confirmed application; the enrolment ID test is the company branch's.
  assert.match(code, /\? "\(lower\(application_status\)='confirm application' OR lower\(application_status\) LIKE 'confirmed%'\)"\n\s+: "NULLIF/);
  assert.match(code, /ownEventsOnly: true/);
  const ready = code.slice(code.indexOf('export async function daCalendarReadiness'), code.indexOf('export interface ApplicationCalendarResult'));
  assert.match(ready, /daCalendarWait\(\{ classUuid: classId, takenOff, movedAway \}\)/);
  assert.match(ready, /class_status::text, ''\) <> 'Cancelled'/);
  assert.doesNotMatch(code, /sendUpdates: '(all|externalOnly)'/);
});

test('every exit of the pipeline keeps the learner on the calendars; Finance and Operations hear before the invoice', () => {
  const code = src('lib/autoEnrolDirectApplications.ts');
  const body = code.slice(code.indexOf('async function processDirectApplicationUnlocked'), code.indexOf('export async function processDirectApplication('));
  const at = (needle: string, from = 0) => body.indexOf(needle, from);
  const keeps = [...body.matchAll(/await keepOnCalendar\(/g)].map((m) => m.index!);
  assert.ok(keeps.length >= 5, `keepOnCalendar on every exit (found ${keeps.length})`);
  // One writer: keepOnCalendar is the only caller of the guarded add inside the pipeline.
  assert.equal([...body.matchAll(/addDaLearnerToCalendarGuarded\(/g)].length, 1);
  const helper = body.slice(at('const keepOnCalendar'), at('const keepOnCalendar') + 900);
  assert.match(helper, /addDaLearnerToCalendarGuarded\(row, appId, applicationId, classUuid\)/);
  // No NRIC, SSG refused, already enrolled: each returns after a keepOnCalendar.
  const identity = at("failedStep: 'identity'");
  assert.ok(keeps.some((k) => k < identity), 'a learner with no NRIC is still put on the calendars');
  const enrol = at("'/tpg/enrolments'");
  const place = at('placeDaLearnerInClass(');
  const afterPlace = keeps.find((k) => k > place)!;
  const reported = at('await onEnrolled?.(');
  const invoice = at('// Step 3: QuickBooks invoice');
  assert.ok(enrol > 0 && place > enrol, 'class place after the SSG enrolment');
  assert.ok(afterPlace > place, 'Google Calendar after the Admin Calendar place');
  assert.ok(reported > afterPlace, 'Finance and Operations after the calendars');
  assert.ok(invoice > reported, 'the invoice comes last');
  assert.ok(keeps.filter((k) => k > enrol && k < place).length >= 2, 'a refused enrolment still reaches the calendars');
  const guarded = code.slice(code.indexOf('export async function addDaLearnerToCalendarGuarded'), code.indexOf('export async function addTrainerToCalendarEvent'));
  assert.ok(guarded.indexOf('daCalendarReadiness') < guarded.indexOf('addDaLearnerToCalendar('));
});

test('the scheduled run checks every confirmed applicant from today against the live guest lists', () => {
  const code = src('lib/directApplicationAutomation.ts');
  const run = code.slice(code.indexOf('export async function runDirectApplicationAutomation'), code.indexOf('async function syncDirectApplicationCalendars'));
  const enrol = run.indexOf("step = 'enrol'");
  const calendar = run.indexOf("step = 'calendar'");
  assert.ok(enrol > 0 && calendar > enrol, 'calendar step must come after the enrol step');
  const sync = code.slice(code.indexOf('async function syncDirectApplicationCalendars'), code.indexOf('export async function runScheduledDirectApplicationAutomation'));
  assert.doesNotMatch(sync, /enrolment_id/, 'not enrolled is no reason to stay off the calendar');
  assert.doesNotMatch(sync, /calendar_added IS NOT TRUE|calendar_added = false\s+AND/, 'the stored flag is never trusted');
  assert.match(sync, /readRunGuests\(classId\)/);
  assert.match(sync, /missingGuestDays\(live\.days, live\.events, ready\.emails, from\)/);
  assert.match(sync, /ensureDaClassInTms/);                       // a class the TMS never had is imported
  assert.match(sync, /da\.course_start_date >= \$1::date/);       // today onward, not tomorrow
  assert.match(sync, /UPDATE da_application SET calendar_added = false WHERE id = \$1/);   // a miss is recorded, so it is alerted
  assert.doesNotMatch(sync, /'remove'/, 'nobody is removed by the check');
  const floor = src('lib/directApplicationSync.ts');
  assert.doesNotMatch(floor, /tomorrow/i);
});

test('the class\'s guests are read live, and an add touches only events that are the class\'s own', () => {
  const code = src('lib/calendar/runAttendees.ts');
  assert.match(code, /export async function readRunGuests\(courseRunId: string\)/);
  const patch = code.slice(code.indexOf('export async function patchRunAttendee'));
  assert.match(patch, /options: \{ ownEventsOnly\?: boolean \} = \{\}/);
  assert.match(patch, /missingGuestDays\(days, after, \[target\]\)/);
  assert.doesNotMatch(code, /sendUpdates: '(all|externalOnly)'/);
});

test('the enrolment result to Finance and Operations carries the grant and SkillsFuture Credit', () => {
  assert.deepEqual(daFundingLines({ grants: [] }), [['SSG grant', 'Not issued by SSG yet'], ['SkillsFuture Credit', 'Not used']]);
  const lines = daFundingLines({ grants: [{ id: 'GRN-1', amount: 350, scheme: 'Baseline', status: 'Grant Processing' }, { id: ' ' }],
    skillsFutureCredit: 120.5, claimId: '2600012345' });
  assert.equal(lines[0][1], 'GRN-1 (Baseline, S$350.00, Grant Processing)');
  assert.equal(lines[1][1], 'S$120.50, claim ID 2600012345');
  assert.equal(daFundingLines({ grants: [{ id: 'GRN-2' }], skillsFutureCredit: 80 })[0][1], 'GRN-2');
  assert.equal(daFundingLines({ grants: [], skillsFutureCredit: 80 })[1][1], 'S$80.00, no claim ID yet');
  const html = daEnrolmentResultHtml({ kind: 'enrolled', enrolmentId: 'ENR-1' } as any, { grants: [{ id: 'GRN-<1>' }] });
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(text, 'Enrolled on TPGateway Enrolment ID ENR-1 SSG grant GRN-&lt;1&gt; SkillsFuture Credit Not used');
  assert.doesNotMatch(daEnrolmentResultHtml({ kind: 'enrolled', enrolmentId: 'ENR-1' } as any), /SSG grant/);
  const sender = src('lib/directApplicationEnrolmentResult.ts');
  assert.match(sender, /daEnrolmentResultHtml\(outcome, \{ grants, skillsFutureCredit: da\.sfc, claimId: da\.claim_id \}\)/);
});

test('every checkpoint alert copies the Operations team, whatever the checkpoint', () => {
  assert.deepEqual(ESCALATION_ALWAYS_CC, ['operations']);
  const teams = { finance: [{ name: 'F', email: 'fin@x.sg' }], operations: [{ name: 'O', email: 'Ops@x.sg' }] };
  for (const kind of DA_ESCALATION_ORDER) {
    const to = recipientsWithEscalationTeams(['danny@x.sg', 'angch@x.sg'], [kind], teams);
    assert.deepEqual(to.slice(0, 2), ['danny@x.sg', 'angch@x.sg'], `${kind}: To and Cc kept in order`);
    assert.ok(to.includes('ops@x.sg'), `${kind}: Operations copied`);
  }
  const alert = src('lib/directApplicationEscalation.ts');
  assert.match(alert, /recipientsWithEscalationTeams\(/);
});

test('the invoice email sweep reads every application still owed an email, not the first few', () => {
  const code = src('lib/directApplicationInvoiceEmail.ts');
  const sweep = code.slice(code.indexOf('const limit = Math.min('));
  assert.match(sweep, /if \(handled >= limit\) break;/);
  assert.match(sweep, /handled \+= 1;/);
  const query = sweep.slice(0, sweep.indexOf('let handled = 0'));
  assert.doesNotMatch(query, /LIMIT \$\d/, 'applications waiting for a claim ID must not fill the limit');
});
