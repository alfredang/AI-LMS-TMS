import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GOOGLE_TO_TMS_SYNC, REMOVED_CALENDAR_SYNC_JOBS, isFundedCourseCode, lmsHandlesStorefrontOrder } from '../lib/calendar/oneWayCalendarRule';

const root = path.join(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

test('Google Calendar is one way: nothing is pulled into the TMS, and no switch brings it back', () => {
  assert.equal(GOOGLE_TO_TMS_SYNC, false);
  for (const file of [...sourceFiles('lib'), ...sourceFiles('pages'), ...sourceFiles('components')]) {
    const text = read(file);
    assert.ok(!text.includes('process.env.CALENDAR_PULL_FROM_GOOGLE') && !/env\.CALENDAR_PULL_FROM_GOOGLE/.test(text),
      `${file} reads CALENDAR_PULL_FROM_GOOGLE: the pull switch is removed`);
  }
});

test('the Google Calendar to TMS tools are deleted', () => {
  for (const file of [
    'lib/calendar/importCalendarLearners.ts',
    'pages/api/external/import-calendar-learners.ts',
    'pages/api/admin/sync-from-calendar.ts',
    'lib/mmsSync/calendarTrainerFallback.ts',
  ]) {
    assert.equal(fs.existsSync(path.join(root, file)), false, `${file} must stay deleted`);
  }
});

test('the manual calendar check never writes a class', () => {
  const text = read('pages/api/external/sync-google-calendar.ts');
  assert.ok(!/UPDATE\s+course_run/i.test(text), 'no class is updated from a calendar event');
  assert.ok(!text.includes('storeRunMeetLink'), 'no Meet link is stored from a calendar event');
});

test('no scheduled job syncs Google Calendar', () => {
  const scheduler = read('lib/scheduler/scheduler.ts');
  assert.equal(REMOVED_CALENDAR_SYNC_JOBS.length, 5);
  for (const job of REMOVED_CALENDAR_SYNC_JOBS) {
    assert.ok(!new RegExp(`id:\\s*'${job}'`).test(scheduler), `${job} is seeded again`);
    assert.ok(!scheduler.includes(`directHandlers.set('${job}'`), `${job} has a handler again`);
  }
  // No scheduled job calls a calendar endpoint at all.
  const endpoints = [...scheduler.matchAll(/api_endpoint:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(endpoints.length > 20);
  assert.deepEqual(endpoints.filter((e) => /calendar/i.test(e)), []);
});

test('WSQ, CASL and IBF courses carry a TGS code; a C code is non-WSQ', () => {
  assert.equal(isFundedCourseCode('TGS-2026067702'), true);
  assert.equal(isFundedCourseCode(' tgs-2024042306 '), true);
  assert.equal(isFundedCourseCode('C1468'), false);
  assert.equal(isFundedCourseCode(''), false);
  assert.equal(isFundedCourseCode(null), false);
});

test('a non-WSQ storefront order is left to the storefront unless a tenant hands it back', () => {
  assert.equal(lmsHandlesStorefrontOrder('C1468', {}), false);
  assert.equal(lmsHandlesStorefrontOrder('TGS-2026067702', {}), true);
  assert.equal(lmsHandlesStorefrontOrder('C1468', { MMS_CALENDAR_HANDLE_NON_WSQ: 'true' }), true);
  assert.equal(lmsHandlesStorefrontOrder('TGS-2026067702', { MMS_CALENDAR_HANDLE_NON_WSQ: 'false' }), true);
});
