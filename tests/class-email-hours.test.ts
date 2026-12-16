import test from 'node:test';
import assert from 'node:assert/strict';
import { classEmailHours, normaliseClassTime, tenantClassHours } from '../lib/email/classEmailHoursRule';
import { renderConfirmationEmail } from '../lib/email/confirmationEmailTemplate';
import { renderCoursewareEmail } from '../lib/learner/coursewareEmailTemplate';

test('class times are read as HH:MM', () => {
  assert.equal(normaliseClassTime('9:30'), '09:30');
  assert.equal(normaliseClassTime('18:30:00'), '18:30');
  assert.equal(normaliseClassTime('25:00'), '');
  assert.equal(normaliseClassTime('9.30am'), '');
  assert.equal(normaliseClassTime(null), '');
});

test('tenant class hours need both times, the end after the start', () => {
  assert.deepEqual(tenantClassHours('9:30', '18:30'), { startTime: '09:30', endTime: '18:30' });
  assert.equal(tenantClassHours('09:30', ''), null);
  assert.equal(tenantClassHours('18:30', '09:30'), null);
  assert.equal(tenantClassHours(undefined, undefined), null);
});

test('the email shows the tenant class hours, never the SSG session timing', () => {
  const amSession = { startTime: '09:15', endTime: '13:15' };
  const hours = classEmailHours(tenantClassHours('09:30', '18:30'), amSession);
  assert.deepEqual(hours, { startTime: '09:30', endTime: '18:30' });
  const email = renderConfirmationEmail('Class', 'Time: {COURSE_TIME}', {
    courseName: 'Course', courseStartTime: hours.startTime, courseEndTime: hours.endTime,
  } as Parameters<typeof renderConfirmationEmail>[2]);
  assert.match(email.html, /9:30 AM - 6:30 PM/);
});

test('a tenant with no class hours keeps the session timing', () => {
  assert.deepEqual(classEmailHours(null, { startTime: '09:15', endTime: '13:15' }), { startTime: '09:15', endTime: '13:15' });
  assert.deepEqual(classEmailHours(null, {}), { startTime: '', endTime: '' });
});

test('the Welcome email has {COURSE_TIME} too', () => {
  const email = renderCoursewareEmail('Welcome', '<p>Time: {COURSE_TIME}</p>', {
    courseName: 'Course', courseCode: 'TGS-2023035977', courseStartTime: '09:30', courseEndTime: '18:30',
  });
  assert.match(email.html, /Time: 9:30 AM - 6:30 PM/);
});
