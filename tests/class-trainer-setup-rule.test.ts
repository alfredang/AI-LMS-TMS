import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assignedTrainersSql, classTrainerSetupDueSql, classifyCohostError, cohostMemberName, cohostOk, formerCohostsSql, isCohostMember, needsModeration, setupStepsDue,
} from '../lib/trainers/classTrainerSetupRule';
import { MEET_SCOPES } from '../lib/calendar/meetRecordingRule';
import { GOOGLE_OAUTH_SCOPES } from '../lib/googleOauthRenew';

// Rule 2026-12-14: a Confirmed class's assigned trainer gets their TMS account on the class,
// a Google Calendar invitation and co-host of the class's Google Meet.

const MEET = 'https://meet.google.com/ckx-tyih-akn';

test('a class is due while Confirmed, not deleted and not ended', () => {
  const sql = classTrainerSetupDueSql('cr');
  assert.match(sql, /cr\.class_status = 'Confirmed'/);
  assert.match(sql, /COALESCE\(cr\.is_deleted, false\) = false/);
  assert.match(sql, /COALESCE\(cr\.end_date, cr\.start_date\) >= \(NOW\(\) AT TIME ZONE 'Asia\/Singapore'\)::date/);
  assert.throws(() => classTrainerSetupDueSql('cr; DROP'), /Invalid SQL alias/);
});

test('only trainers assigned on the TMS are set up, never a TPGateway-only trainer', () => {
  const sql = assignedTrainersSql();
  assert.match(sql, /course_run_trainer/);
  assert.match(sql, /assigned_trainer_email/);
  assert.doesNotMatch(sql, /tpg_assigned_trainer/);
});

test('the calendar step runs until it succeeded once', () => {
  assert.equal(setupStepsDue(null, MEET).calendar, true);
  assert.equal(setupStepsDue({ calendar_status: 'skipped' }, MEET).calendar, true);
  assert.equal(setupStepsDue({ calendar_status: 'not_added' }, MEET).calendar, true);
  assert.equal(setupStepsDue({ calendar_status: 'ok' }, MEET).calendar, false);
});

test('the co-host step runs until the trainer co-hosts the CURRENT room', () => {
  assert.equal(setupStepsDue(null, MEET).cohost, true);
  assert.equal(setupStepsDue({ cohost_status: 'scope_missing', cohost_meet_code: 'ckx-tyih-akn' }, MEET).cohost, true);
  assert.equal(setupStepsDue({ cohost_status: 'added', cohost_meet_code: 'ckx-tyih-akn' }, MEET).cohost, false);
  assert.equal(setupStepsDue({ cohost_status: 'cohost', cohost_meet_code: 'ckx-tyih-akn' }, 'https://meet.google.com/CKX-TYIH-AKN?authuser=0').cohost, false);
  // A new room on the class needs the co-host again.
  assert.equal(setupStepsDue({ cohost_status: 'added', cohost_meet_code: 'abc-defg-hij' }, MEET).cohost, true);
  // No Google Meet (none yet, Zoom): nothing to host.
  assert.equal(setupStepsDue(null, null).cohost, false);
  assert.equal(setupStepsDue(null, 'https://zoom.us/j/123').cohost, false);
  assert.equal(setupStepsDue(null, MEET).meetCode, 'ckx-tyih-akn');
});

test('a co-host is recognised by email and role', () => {
  const members = { members: [{ email: 'Trainer@Example.com', role: 'COHOST' }, { email: 'other@example.com' }] };
  assert.equal(isCohostMember(members, 'trainer@example.com'), true);
  assert.equal(isCohostMember(members, 'other@example.com'), false);
  assert.equal(isCohostMember({}, 'trainer@example.com'), false);
  assert.equal(isCohostMember(null, 'trainer@example.com'), false);
  assert.equal(cohostOk('added'), true);
  assert.equal(cohostOk('cohost'), true);
  assert.equal(cohostOk('would_add'), false);
  assert.equal(cohostOk('scope_missing'), false);
});

test('Meet API failures map to a reason staff can act on', () => {
  const scope = { error: { message: 'Request had insufficient authentication scopes.', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } };
  assert.equal(classifyCohostError(403, scope).status, 'scope_missing');
  assert.match(classifyCohostError(403, scope).message, /Renew/);
  assert.match(classifyCohostError(403, scope).message, /Domain-wide delegation/);
  assert.equal(classifyCohostError(403, { error: { message: 'Google Meet REST API has not been used in project 1 before or it is disabled.' } }).status, 'api_unavailable');
  assert.equal(classifyCohostError(404, { error: { message: 'Requested entity was not found.' } }).status, 'api_unavailable');
  assert.equal(classifyCohostError(404, { error: { message: 'Space not found.' } }).status, 'not_found');
  assert.equal(classifyCohostError(403, { error: { message: 'The caller does not have permission' } }).status, 'not_owner');
  assert.equal(classifyCohostError(500, null).status, 'error');
});

test('a refusal for host management turns moderation on and retries', () => {
  assert.equal(needsModeration(400, { error: { message: 'Cohosts require moderation to be enabled on the space.' } }), true);
  assert.equal(needsModeration(412, { error: { message: 'Host management is off' } }), true);
  assert.equal(needsModeration(400, { error: { message: 'Invalid email' } }), false);
  assert.equal(needsModeration(403, { error: { message: 'moderation' } }), false);
});

test('co-hosts ask Google for the scope that adds members, on both credentials', () => {
  // spaces.members.create accepts meetings.space.created only (Google Meet REST API v2).
  assert.ok(MEET_SCOPES.includes('https://www.googleapis.com/auth/meetings.space.created'));
  assert.ok(MEET_SCOPES.includes('https://www.googleapis.com/auth/meetings.space.settings'));
  for (const s of MEET_SCOPES) assert.ok(GOOGLE_OAUTH_SCOPES.includes(s), s);
  // The Meet token prefers the service account, like Drive and Slides.
  const src = readFileSync(new URL('../lib/calendar/meetRecording.ts', import.meta.url), 'utf8');
  assert.match(src, /getGoogleAccessToken\(pool, MEET_SCOPES\)/);
});

// Rule 2026-12-22: a replaced trainer stops being co-host, the new trainer becomes one.
test('a replaced trainer is found among the co-hosts by email and role', () => {
  const members = { members: [
    { name: 'spaces/a/members/1', email: 'Old@Example.com', role: 'COHOST' },
    { name: 'spaces/a/members/2', email: 'guest@example.com' },
  ] };
  assert.equal(cohostMemberName(members, 'old@example.com'), 'spaces/a/members/1');
  assert.equal(cohostMemberName(members, 'guest@example.com'), null);
  assert.equal(cohostMemberName(null, 'old@example.com'), null);
});

test('a trainer taken off as co-host is due again when they come back to the class', () => {
  const s = setupStepsDue({ calendar_status: null, cohost_status: 'removed', cohost_meet_code: 'ckx-tyih-akn' }, MEET);
  assert.equal(s.cohost, true);
  assert.equal(s.calendar, true);
  assert.equal(cohostOk('removed'), false);
});

test('only co-hosts the TMS set up are removed, on classes that have not ended', () => {
  const sql = formerCohostsSql();
  assert.match(sql, /FROM class_trainer_setup s/);
  assert.match(sql, /s\.cohost_status IN \('added', 'cohost'\)/);
  assert.match(sql, /COALESCE\(cr\.end_date, cr\.start_date\) >= /);
  assert.match(sql, /'\\s\+'/); // the regex reaches Postgres with its backslash
});

test('the new trainer is added before the replaced one is removed', () => {
  const src = readFileSync(new URL('../lib/trainers/classTrainerSetup.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export function setUpClassTrainers('));
  assert.ok(body.indexOf('setUpAssignedTrainers(runUuid, opts)') < body.indexOf('removeFormerCohosts('));
});

test('every path that assigns, replaces or removes a trainer runs the set-up', () => {
  for (const f of [
    'lib/trainers/assignTrainerToRun.ts', 'lib/class/unconfirmClass.ts',
    'pages/api/admin/update-trainer-info.ts', 'pages/api/admin/remove-trainer.ts', 'pages/api/admin/move-class-to-run.ts',
    'pages/api/external/assign-trainer.ts', 'pages/api/external/unassign-trainer.ts', 'pages/api/external/move-class.ts',
    'pages/api/public/trainer-invitation/respond.ts',
  ]) {
    assert.match(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), /setUpClassTrainersSoon\(/, f);
  }
});
