import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withAfterCourseSupport, afterCourseLines } from '../lib/email/certificateAfterCourse';

// The Congratulations and Certificate email: TMS for the latest materials, the trainer for help,
// a free refresher course on request (user request, 2026-12-17).
const v = { siteUrl: 'https://tms.example.com/', enquiryEmail: 'help@example.com' };

test('the three after-course lines', () => {
  const text = afterCourseLines(v).map((l) => l.text).join(' ');
  assert.match(text, /Sign in to our TMS at https:\/\/tms\.example\.com any time to get the latest course materials/);
  assert.match(text, /consult your trainer for assistance/);
  assert.match(text, /free refresher course\? Write in to us at help@example\.com/);
});

test('it goes before the sign-off, in HTML or text to match the template', () => {
  const html = withAfterCourseSupport('<p>Hi</p><p>Feel free to ask.</p><p>Best regards,<br/>Team</p>', v);
  assert.ok(html.indexOf('After your course') > html.indexOf('Feel free'));
  assert.ok(html.indexOf('After your course') < html.indexOf('Best regards'));
  assert.match(html, /<a href="mailto:help@example\.com">/);
  const text = withAfterCourseSupport('Hi\n\nBest regards,\nTeam', v);
  assert.match(text, /^Hi\n\nAfter your course:\n- Sign in/);
  assert.doesNotMatch(text, /</);
  assert.match(withAfterCourseSupport('<p>Hi</p>', v), /<p>Hi<\/p>\n<p style="margin:12px/);
  assert.equal(withAfterCourseSupport('<p>A</p>{AFTER_COURSE_SUPPORT}<p>B</p>', v).includes('{AFTER_COURSE_SUPPORT}'), false);
});

test('a bad link or address is left out, never inserted as HTML', () => {
  const html = withAfterCourseSupport('<p>x</p>', { siteUrl: 'javascript:alert(1)', enquiryEmail: '"><b>@x' });
  assert.doesNotMatch(html, /javascript|<b>/);
  assert.match(html, /Write in to us by replying to this email/);
});

test('every certificate sender uses it', () => {
  for (const f of ['lib/services/certificateDelivery.ts', 'pages/api/admin/send-certificate-sg.ts', 'pages/api/admin/send-certificate-gh.ts',
    'pages/api/training-provider/send-test-certificate-email.ts', 'components/training-provider/CertificateEmailTemplateView.tsx']) {
    assert.match(readFileSync(f, 'utf8'), /withAfterCourseSupport\(/, f);
  }
});
