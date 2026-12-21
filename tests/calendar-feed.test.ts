import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClassCalendarIcs, feedPath, feedSignature, feedSignatureValid, feedTime, type FeedClassDay } from '../lib/calendar/calendarFeedRule';

// User rule 2026-12-16: class events are created on the Admin Calendar first, then added to
// other calendars through a signed, one-way subscription feed.

const USER = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';

const day = (over: Partial<FeedClassDay> = {}): FeedClassDay => ({
  runUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', runId: '1361797', title: 'Advanced Prompt Engineering', courseCode: 'TGS-2024043854',
  date: '2026-12-29', startTime: '09:15', endTime: '18:00', dayNumber: 1, totalDays: 2, status: 'Confirmed',
  mode: 'Physical', venue: '12 Woodlands Square, #07-85; Tower 1', trainer: 'A Trainer', meetLink: 'https://meet.google.com/abc-defg-hij', ...over,
});

test('the link is the authentication: only its own signature opens a feed', () => {
  const sig = feedSignature('secret', USER, 'admin');
  assert.ok(feedSignatureValid('secret', USER, 'admin', sig));
  assert.ok(!feedSignatureValid('secret', OTHER, 'admin', sig));
  assert.ok(!feedSignatureValid('other-secret', USER, 'admin', sig));
  assert.ok(!feedSignatureValid('secret', USER, 'trainer', sig));
  assert.ok(!feedSignatureValid('secret', USER, 'admin', `${sig}x`));
  assert.ok(!feedSignatureValid('secret', USER, 'admin', undefined));
  assert.ok(!feedSignatureValid('', USER, 'admin', sig));
  assert.ok(!feedSignatureValid('secret', 'not-a-uuid', 'admin', sig));
  assert.ok(!feedSignatureValid('secret', [USER], 'admin', sig));
});

test('the feed path is a public route carrying user, mode and signature', () => {
  const u = new URL(feedPath('secret', USER, 'admin'), 'https://tms.example');
  assert.equal(u.pathname, '/api/public/calendar-feed');
  assert.ok(feedSignatureValid('secret', u.searchParams.get('u'), u.searchParams.get('m'), u.searchParams.get('k')));
});

test('session times are read in every stored format', () => {
  assert.equal(feedTime('09:15'), '09:15');
  assert.equal(feedTime('9:15 AM'), '09:15');
  assert.equal(feedTime('6:00 pm'), '18:00');
  assert.equal(feedTime('12:00 AM'), '00:00');
  assert.equal(feedTime('18:00:00'), '18:00');
  assert.equal(feedTime(''), '');
  assert.equal(feedTime('soon'), '');
});

test('one event per class day, Singapore time written as UTC', () => {
  const ics = buildClassCalendarIcs({ calendarName: 'Acme Admin Calendar', host: 'tms.example', days: [day(), day({ date: '2026-12-30', dayNumber: 2 })], now: new Date('2026-12-16T00:00:00Z') });
  const text = ics.replace(/\r\n /g, '');
  assert.equal((text.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(text, /X-WR-CALNAME:Acme Admin Calendar/);
  assert.match(text, /DTSTART:20261229T011500Z/);
  assert.match(text, /DTEND:20261229T100000Z/);
  assert.match(text, /SUMMARY:1361797 Advanced Prompt Engineering \(Day 1\/2\)/);
  assert.ok(text.includes(String.raw`LOCATION:12 Woodlands Square\, #07-85\; Tower 1`));
  assert.match(text, /STATUS:CONFIRMED/);
  assert.match(text, /Google Meet: https:\/\/meet\.google\.com\/abc-defg-hij/);
  assert.match(text, /UID:class-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-20261229@tms\.example/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line);
});

test('status maps to the calendar app, and a class with no session time is all-day', () => {
  const text = buildClassCalendarIcs({ calendarName: 'c', host: 'h', days: [
    day({ status: 'Pending', trainer: '' }), day({ status: 'Cancelled', date: '2026-12-31', startTime: '', endTime: '', totalDays: 1 }),
  ] }).replace(/\r\n /g, '');
  assert.match(text, /STATUS:TENTATIVE/);
  assert.match(text, /Trainer: No trainer assigned/);
  assert.match(text, /STATUS:CANCELLED/);
  assert.match(text, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
  assert.doesNotMatch(text, /\(Day 1\/1\)/);
});

test('the feed carries no learner details', () => {
  const text = buildClassCalendarIcs({ calendarName: 'c', host: 'h', days: [day()] });
  assert.doesNotMatch(text, /ATTENDEE|ORGANIZER|NRIC|Learner/i);
});

test('a provisional booking is one tentative all-day span with a blank run ID', () => {
  const text = buildClassCalendarIcs({ calendarName: 'c', host: 'h', days: [day({
    runId: '', startTime: '', endTime: '', endDate: '2026-12-31', status: 'Pending', provisionalBooking: true,
  })] }).replace(/\r\n /g, '');
  assert.equal((text.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(text, /DTSTART;VALUE=DATE:20261229\r\nDTEND;VALUE=DATE:20270101/);
  assert.match(text, /SUMMARY:Advanced Prompt Engineering \(provisional booking\)/);
  assert.match(text, /DESCRIPTION:Course run ID: \\nCourse code: /);
  assert.match(text, /STATUS:TENTATIVE/);
});
