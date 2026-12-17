import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { daCalendarWait } from '../lib/calendar/applicationCalendar';

// CLAUDE.md "Direct Applications": SSG enrolment -> grant -> placeDaLearnerInClass -> the class's
// Google event (applicationCalendar -> ensureClassCalendarEvent, never an event of its own).
const src = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

test('a Direct Application goes on Google Calendar only when enrolled and placed in its TMS class', () => {
  assert.equal(daCalendarWait({}), 'not_enrolled');
  assert.equal(daCalendarWait({ enrolmentId: '  ', classUuid: 'c', placed: true }), 'not_enrolled');
  assert.equal(daCalendarWait({ enrolmentId: 'ENR-1', classUuid: null, placed: true }), 'class_not_in_tms');
  assert.equal(daCalendarWait({ enrolmentId: 'ENR-1', classUuid: 'c', placed: false }), 'not_placed');
  assert.equal(daCalendarWait({ enrolmentId: 'ENR-1', classUuid: 'c', placed: true }), null);
});

test('no provisional Direct Application event: applicationCalendar builds only from a TMS class', () => {
  const code = src('lib/calendar/applicationCalendar.ts');
  assert.doesNotMatch(code, /pendingBooking|pendingFundedCalendar/);
  // The DA add needs an enrolment ID on the application.
  assert.match(code, /LIKE 'confirmed%'\) AND NULLIF\(btrim\(enrolment_id\),''\) IS NOT NULL/);
});

test('the scheduled run enrols first, then catches up the calendar for enrolled learners only', () => {
  const code = src('lib/directApplicationAutomation.ts');
  const run = code.slice(code.indexOf('export async function runDirectApplicationAutomation'), code.indexOf('async function syncDirectApplicationCalendars'));
  const enrol = run.indexOf("step = 'enrol'");
  const calendar = run.indexOf("step = 'calendar'");
  assert.ok(enrol > 0 && calendar > enrol, 'calendar step must come after the enrol step');
  const sync = code.slice(code.indexOf('async function syncDirectApplicationCalendars'));
  assert.match(sync, /NULLIF\(TRIM\(da\.enrolment_id\), ''\) IS NOT NULL/);
  assert.match(sync, /daCalendarReadiness/);
  assert.doesNotMatch(sync, /pendingBooking|ensureDaClassInTms/);
});

test('the pipeline writes the calendar only after the identity check, SSG enrolment and placement', () => {
  const code = src('lib/autoEnrolDirectApplications.ts');
  const body = code.slice(code.indexOf('async function processDirectApplicationUnlocked'), code.indexOf('export async function processDirectApplication('));
  const calls = [...body.matchAll(/addDaLearnerToCalendarGuarded\(/g)].map(m => m.index!);
  assert.equal(calls.length, 1, 'one calendar call in the pipeline');
  const identity = body.indexOf("failedStep: 'identity'");
  const enrol = body.indexOf("'/tpg/enrolments'");
  const place = body.indexOf('placeDaLearnerInClass(');
  assert.ok(identity > 0 && enrol > identity && place > enrol && calls[0] > place);
  assert.match(body, /autoCalendar && row\.trainee_email && enrolmentReference && placedClassUuid/);
  const guarded = code.slice(code.indexOf('export async function addDaLearnerToCalendarGuarded'), code.indexOf('export async function addTrainerToCalendarEvent'));
  assert.ok(guarded.indexOf('daCalendarReadiness') < guarded.indexOf('addDaLearnerToCalendar('));
});
