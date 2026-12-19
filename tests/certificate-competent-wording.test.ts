import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withCompetentWording, isCompetentWordingCourse } from '../lib/email/certificateCompetentRule';

// "Assessed as Competent" stays on the certificate email for WSQ, CASL and IBF courses only (user rule, 2026-12-19).
const LIVE = '<p>You have successfully completed <strong>{COURSE_NAME}</strong> and have been assessed as Competent. Thank you</p>';

test('WSQ, CASL, IBF and TGS-coded courses get the wording; C-code and other courses do not', () => {
  for (const c of [{ courseType: 'WSQ' }, { courseType: 'casl' }, { courseType: 'IBF' }, { courseCode: 'TGS-2026064177' },
    { courseType: 'Non-WSQ', courseCode: 'TGS-2024048312' }]) assert.equal(isCompetentWordingCourse(c), true, JSON.stringify(c));
  for (const c of [{ courseType: 'Non-WSQ' }, { courseCode: 'C209' }, { courseType: 'WSQ', courseCode: 'C1063' }, {}])
    assert.equal(isCompetentWordingCourse(c), false, JSON.stringify(c));
});

test('a written-out phrase is kept for a WSQ course and removed for any other', () => {
  assert.equal(withCompetentWording(LIVE, { courseType: 'WSQ' }), LIVE);
  assert.equal(withCompetentWording(LIVE, { courseCode: 'C209' }),
    '<p>You have successfully completed <strong>{COURSE_NAME}</strong>. Thank you</p>');
  assert.equal(withCompetentWording('done, and assessed as <strong>Competent</strong>!', {}), 'done!');
});

test('{ASSESSED_COMPETENT} is filled for a WSQ course and emptied otherwise', () => {
  const t = 'completed X{ASSESSED_COMPETENT}.';
  assert.equal(withCompetentWording(t, { courseType: 'IBF' }), 'completed X and have been assessed as Competent.');
  assert.equal(withCompetentWording(t, { courseType: 'Non-WSQ' }), 'completed X.');
});

test('every certificate sender uses it', () => {
  for (const f of ['lib/services/certificateDelivery.ts', 'pages/api/admin/send-certificate-sg.ts', 'pages/api/admin/send-certificate-gh.ts',
    'pages/api/training-provider/send-test-certificate-email.ts', 'components/training-provider/CertificateEmailTemplateView.tsx']) {
    assert.match(readFileSync(f, 'utf8'), /withCompetentWording\(/, f);
  }
});

test('the default certificate emails carry no Drive link (Gmail mobile shows it as a second PDF)', () => {
  assert.doesNotMatch(readFileSync('lib/services/certificateDelivery.ts', 'utf8').match(/const defaultBody = `[^`]*`/)![0], /CERTIFICATE_URL/);
  assert.doesNotMatch(readFileSync('components/training-provider/CertificateEmailTemplateView.tsx', 'utf8').match(/const DEFAULT_BODY = `[^`]*`/)![0], /CERTIFICATE_URL/);
});
