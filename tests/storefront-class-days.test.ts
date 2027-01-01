import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { storefrontClassDays } from '../lib/calendar/storefrontClassDays';
import { parseStorefrontTrainerClasses } from '../lib/trainers/storefrontTrainerClashRule';

const row = (over: Record<string, unknown> = {}) => ({
  class_id: 'C004172', course_sku: 'C1097', course_title: 'AI Agents', start_date: '2027-01-30', end_date: '2027-02-01',
  start_time: '09:30', end_time: '17:30', mode: 'Physical Classroom', virtual_link: null, learners_enrolled: 3,
  assigned_to_trainer: true, ...over,
});
const days = (rows: unknown[], start = '2027-01-01', end = '2027-06-30') =>
  storefrontClassDays(parseStorefrontTrainerClasses({ success: true, classes: rows }), start, end);

test('a storefront class is one entry per day, numbered over the whole class', () => {
  assert.deepEqual(days([row()]).map((d) => [d.date, d.dayNumber, d.totalDays]),
    [['2027-01-30', 1, 3], ['2027-01-31', 2, 3], ['2027-02-01', 3, 3]]);
  // The window cuts days off, never the numbering.
  assert.deepEqual(days([row()], '2027-02-01').map((d) => [d.date, d.dayNumber, d.totalDays]), [['2027-02-01', 3, 3]]);
  assert.equal(days([row()])[0].source, 'mms');
});

test('only the trainer\'s own non-WSQ classes with a learner, each once', () => {
  assert.equal(days([row({ assigned_to_trainer: false })]).length, 0);
  assert.equal(days([row({ learners_enrolled: 0 })]).length, 0);
  assert.equal(days([row({ course_sku: 'TGS-2024043854' })]).length, 0);
  assert.equal(days([row({ class_id: null })]).length, 0);
  assert.equal(days([row(), row()]).length, 3); // the same class, found under two emails
});

test('a virtual class carries its link; only a web link is passed on', () => {
  const [d] = days([row({ end_date: null, mode: 'Virtual', virtual_link: 'https://meet.google.com/abc-defg-hij' })]);
  assert.deepEqual([d.classType, d.venue, d.virtualMeetingLink, d.totalDays], ['Virtual', 'Online', 'https://meet.google.com/abc-defg-hij', 1]);
  assert.equal(days([row({ virtual_link: 'javascript:alert(1)' })])[0].virtualMeetingLink, null);
  assert.deepEqual([days([row()])[0].classType, days([row()])[0].venue], ['Physical', null]);
});

test('the route adds storefront classes only when a trainer calendar asks for them', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'pages', 'api', 'calendar', 'my-events.ts'), 'utf8');
  assert.ok(src.includes("role === 'trainer' && req.query.storefront === '1'"));
  assert.ok(src.includes("days ? 'ok' : 'unavailable'"));
});
