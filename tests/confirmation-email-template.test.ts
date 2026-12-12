import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfirmationTemplateError, formatClassTime, renderConfirmationEmail, validateConfirmationTemplate, type ConfirmationValues,
} from '../lib/email/confirmationEmailTemplate';

const cls = (over: Partial<ConfirmationValues> = {}): ConfirmationValues => ({
  studentName: 'Alex', courseName: 'Example Course', courseCode: 'TGS-2024000001', courseRunCode: '1490001',
  courseDates: '14 Dec 2026 - 15 Dec 2026', courseStartDate: '14 Dec 2026', courseStartTime: '09:30', courseEndTime: '18:30',
  classType: 'Physical', meetLink: 'https://meet.google.com/abc-defg-hij', companyName: 'Example Academy', ...over,
});
const subject = '<!-- cw:if FUNDED -->Class Confirmed: {COURSE_NAME}<!-- cw:end --><!-- cw:if NOT_FUNDED -->Course Confirmation of {COURSE_NAME}<!-- cw:end -->';
const body = [
  '<p>{COURSE_RUN_CODE} {COURSE_TIME} {CLASS_TYPE}</p>',
  '<!-- cw:if IN_PERSON --><p>VENUE</p><!-- cw:end -->',
  '<!-- cw:if ONLINE --><!-- cw:if HAS_MEET_LINK --><a href="{MEET_LINK}">JOIN</a><!-- cw:end --><!-- cw:if NO_MEET_LINK --><p>LINK LATER</p><!-- cw:end --><!-- cw:end -->',
  '<!-- cw:if FUNDED --><p>SWDA FLOW</p><!-- cw:end -->',
].join('');

test('a template without sections renders exactly as the sender always did', () => {
  const r = renderConfirmationEmail('Final Course Confirmation of {COURSE_NAME} on {COURSE_START_DATE}', 'Dear Participants,\n\nCourse Title: {COURSE_NAME}\nVenue: 12 Example Road', cls({ courseName: 'A & B' }));
  assert.equal(r.conditional, false);
  assert.equal(r.subject, 'Final Course Confirmation of A & B on 14 Dec 2026');
  assert.equal(r.html, '<div style="font-family: Arial, sans-serif; color: #333;"><p style="margin:0 0 2px 0;">Dear Participants,</p>\n<br/>\n<p style="margin:0 0 2px 0;">Course Title: A & B</p>\n<p style="margin:0 0 2px 0;">Venue: 12 Example Road</p></div>');
});

test('sections follow the class type and the Meet link', () => {
  const physical = renderConfirmationEmail(subject, body, cls());
  assert.equal(physical.subject, 'Class Confirmed: Example Course');
  assert.match(physical.html, /1490001 9:30 AM - 6:30 PM Physical class/);
  assert.match(physical.html, /VENUE/); assert.doesNotMatch(physical.html, /JOIN|LINK LATER/); // a physical class's Meet room is not shown
  const virtual = renderConfirmationEmail(subject, body, cls({ classType: 'Virtual' }));
  assert.match(virtual.html, /href="https:\/\/meet\.google\.com\/abc-defg-hij">JOIN/); assert.doesNotMatch(virtual.html, /VENUE/);
  assert.match(renderConfirmationEmail(subject, body, cls({ classType: 'Virtual', meetLink: '' })).html, /LINK LATER/);
  const hybrid = renderConfirmationEmail(subject, body, cls({ classType: 'Hybrid' }));
  assert.match(hybrid.html, /VENUE/); assert.match(hybrid.html, /JOIN/);
  assert.match(renderConfirmationEmail(subject, body, cls({ classType: null })).html, /Physical class/);
});

test('WSQ-only sections are kept from other courses', () => {
  const other = renderConfirmationEmail(subject, body, cls({ courseCode: 'C728' }));
  assert.equal(other.subject, 'Course Confirmation of Example Course');
  assert.doesNotMatch(other.html, /SWDA FLOW/);
});

test('values are escaped, cannot open sections, and an unsafe meeting link is dropped', () => {
  const r = renderConfirmationEmail(subject, body, cls({ courseRunCode: '<!-- cw:end --><b>x</b>', classType: 'Virtual', meetLink: 'javascript:alert(1)' }));
  assert.match(r.html, /&lt;!-- cw:end --&gt;&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(r.html, /javascript:/); assert.match(r.html, /LINK LATER/);
  assert.doesNotMatch(renderConfirmationEmail(subject, body, cls({ courseName: 'a\r\nBcc: x@y.z' })).subject, /[\r\n]/);
});

test('saving rejects a broken conditional template but keeps older free-form ones', () => {
  assert.throws(() => validateConfirmationTemplate('S', '<!-- cw:if FUNDED -->x'), ConfirmationTemplateError);
  assert.throws(() => validateConfirmationTemplate('S', '<!-- cw:if NOPE -->x<!-- cw:end -->'), /Unknown condition/);
  assert.throws(() => validateConfirmationTemplate('S', '<!-- cw:if FUNDED -->{NOPE}<!-- cw:end -->'), /Unknown variable/);
  assert.doesNotThrow(() => validateConfirmationTemplate('S {ANYTHING}', 'Plain {OLD_PLACEHOLDER} text'));
});

test('class times read as a clock', () => {
  assert.equal(formatClassTime('09:30:00'), '9:30 AM'); assert.equal(formatClassTime('12:00'), '12:00 PM');
  assert.equal(formatClassTime('18:30'), '6:30 PM'); assert.equal(formatClassTime('00:15'), '12:15 AM'); assert.equal(formatClassTime('TBC'), 'TBC');
});
