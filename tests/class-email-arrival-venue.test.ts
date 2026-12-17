import test from 'node:test';
import assert from 'node:assert/strict';
import { arrivalNote, arrivalWindow, withArrivalNote } from '../lib/email/classEmailHoursRule';
import { formatClassVenue, isTenantVenue } from '../lib/class/classVenueRule';
import { renderConfirmationEmail } from '../lib/email/confirmationEmailTemplate';
import { renderCoursewareEmail } from '../lib/learner/coursewareEmailTemplate';

// User rules, 2026-12-18: learners arrive in the half hour before the class for e-attendance and manual
// attendance; the venue is the Admin Calendar's (the class's own address when it is held elsewhere).

const TIME_ROW = '<tr><td style="color:#6B7280;">Time</td><td>{COURSE_TIME}</td></tr>';
const BODY = `<!-- cw:if FUNDED --><table>${TIME_ROW}<tr><td>Class</td><td>{CLASS_TYPE}</td></tr></table>`
  + '<!-- cw:if IN_PERSON --><p>{COURSE_VENUE}</p><!-- cw:if OTHER_VENUE --><p>NOT AT OUR CENTRE</p><!-- cw:end --><!-- cw:end --><!-- cw:end -->';
const DEFAULT_VENUE = '12 Woodlands Square, #07-86, Woods Square Tower 1, Singapore 737715';

test('the arrival window is the half hour before the class starts', () => {
  assert.deepEqual(arrivalWindow('09:30'), { from: '09:00', to: '09:30' });
  assert.deepEqual(arrivalWindow('19:00'), { from: '18:30', to: '19:00' });
  assert.equal(arrivalWindow(''), null);
  assert.match(arrivalNote('09:30', 'Physical'), /^Please arrive between 9:00 AM and 9:30 AM .*e-attendance.*manual attendance/);
  assert.match(arrivalNote('09:30', 'Virtual'), /^Please join between 9:00 AM and 9:30 AM/);
  assert.equal(arrivalNote('', 'Physical'), '');
});

test('an Arrival row is added after the Time row once, and never twice', () => {
  const once = withArrivalNote(BODY);
  assert.equal(once.match(/\{ARRIVAL_NOTE\}/g)?.length, 1);
  assert.ok(once.indexOf('{ARRIVAL_NOTE}') > once.indexOf('{COURSE_TIME}'));
  assert.ok(once.indexOf('{ARRIVAL_NOTE}') < once.indexOf('{CLASS_TYPE}'));
  assert.equal(withArrivalNote(once), once);
  assert.equal(withArrivalNote('Time: {COURSE_TIME}\nBye'), 'Time: {COURSE_TIME}\nArrival: {ARRIVAL_NOTE}\nBye');
  assert.equal(withArrivalNote('<p>No time here</p>'), '<p>No time here</p>');
});

test('learner confirmation of a funded class: class hours and the arrival line', () => {
  const html = renderConfirmationEmail('S', BODY, {
    courseName: 'X', courseCode: 'TGS-2026064178', courseStartTime: '09:30', courseEndTime: '18:30',
    classType: 'Physical', courseVenue: DEFAULT_VENUE, learnerArrival: true,
  }).html;
  assert.match(html, /9:30 AM - 6:30 PM/);
  assert.match(html, /Arrival<\/td><td>Please arrive between 9:00 AM and 9:30 AM/);
  assert.match(html, /Woodlands Square/);
  assert.doesNotMatch(html, /NOT AT OUR CENTRE/);
});

test('trainer emails and non-WSQ classes get no arrival line', () => {
  const values = { courseName: 'X', courseCode: 'TGS-1', courseStartTime: '09:30', courseEndTime: '18:30' };
  assert.doesNotMatch(renderConfirmationEmail('S', BODY, values).html, /Arrival/);
  assert.doesNotMatch(renderConfirmationEmail('S', BODY, { ...values, courseCode: 'C251', learnerArrival: true }).html, /Arrival/);
});

test('a class held elsewhere shows its own venue and OTHER_VENUE', () => {
  const run = { venue_block: '1', venue_street: 'Raffles Place', venue_floor: '20', venue_unit: '01', venue_postal_code: '048616' };
  assert.equal(isTenantVenue(run, DEFAULT_VENUE), false);
  assert.equal(isTenantVenue({}, DEFAULT_VENUE), true);
  assert.equal(isTenantVenue({ venue_postal_code: '737715' }, DEFAULT_VENUE), true);
  const venue = formatClassVenue(run, DEFAULT_VENUE);
  assert.equal(venue, '1 Raffles Place, #20-01, Singapore 048616');
  const html = renderConfirmationEmail('S', BODY, {
    courseName: 'X', courseCode: 'TGS-1', courseStartTime: '09:30', courseEndTime: '18:30',
    courseVenue: venue, venueIsTenant: false, learnerArrival: true,
  }).html;
  assert.match(html, /1 Raffles Place/);
  assert.match(html, /NOT AT OUR CENTRE/);
});

test('the Welcome to TIA TMS renderer carries the same rules', () => {
  const out = renderCoursewareEmail('S', BODY, {
    courseName: 'X', courseCode: 'TGS-1', courseStartTime: '09:30', courseEndTime: '18:30',
    classType: 'Hybrid', courseVenue: 'Somewhere', venueIsTenant: false, learnerArrival: true,
  }).html;
  assert.match(out, /9:30 AM - 6:30 PM/);
  assert.match(out, /Please arrive between 9:00 AM and 9:30 AM/);
  assert.match(out, /NOT AT OUR CENTRE/);
});
