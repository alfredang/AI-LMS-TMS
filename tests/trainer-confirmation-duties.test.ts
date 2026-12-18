import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import {
  PAYOUT_HOLD_RATING, renderMobileAppBadgesHtml, renderTrainerDutiesHtml, TRAINER_DUTIES, withTrainerConfirmationDuties,
} from '../lib/email/trainerConfirmationDuties';
import { confirmationSample, renderConfirmationEmail, validateConfirmationTemplate } from '../lib/email/confirmationEmailTemplate';

const IOS = 'https://apps.apple.com/sg/app/id1';
const ANDROID = 'https://play.google.com/store/apps/details?id=x';

// Trainer Class Confirmation (user request, 2026-12-18): prepare and study the courseware; every learner's
// e-attendance every session, assessment submissions, ASR signed on the TMS, Course Feedback and TRAQOM;
// payout held at a rating of 2 or below out of 5; the mobile app badges as in the learners' confirmation.
test('the duties cover preparation, every learner step and the payout hold', () => {
  const text = TRAINER_DUTIES.map((d) => `${d.title}. ${d.text}`).join(' | ');
  for (const word of ['Study the courseware in advance', 'SWDA e-attendance', 'every session', 'submit all their assessments',
    'Assessment Summary Record (ASR) digitally on the TMS', 'Course Feedback', 'TRAQOM']) {
    assert.ok(text.includes(word), word);
  }
  assert.equal(PAYOUT_HOLD_RATING, 2);
  const html = renderTrainerDutiesHtml({ mobileAppIosUrl: IOS, mobileAppAndroidUrl: ANDROID, siteUrl: 'https://tms.example.com/' });
  assert.match(html, /2 or below out of 5<\/strong>, we will hold the trainer payout/);
  assert.match(html, /src="https:\/\/tms\.example\.com\/email\/app-store-badge\.png"/);
  assert.match(html, /src="https:\/\/tms\.example\.com\/email\/google-play-badge\.png"/);
  assert.doesNotMatch(html, /\n/);
});

test('badges come only from real store links of the tenant', () => {
  assert.equal(renderMobileAppBadgesHtml({}), '');
  assert.equal(renderMobileAppBadgesHtml({ mobileAppIosUrl: 'https://evil.example.com/app', mobileAppAndroidUrl: 'http://play.google.com/x' }), '');
  const one = renderMobileAppBadgesHtml({ mobileAppAndroidUrl: ANDROID, siteUrl: 'https://tms.example.com' });
  assert.match(one, /Google Play/);
  assert.match(one, /use the <strong>TMS<\/strong> mobile app/);
  assert.match(renderMobileAppBadgesHtml({ mobileAppIosUrl: IOS, mobileAppName: 'TIA TMS' }), /use the <strong>TIA TMS<\/strong> mobile app/);
  assert.doesNotMatch(one, /App Store/);
  // No site address: a text link in place of the image.
  assert.match(renderMobileAppBadgesHtml({ mobileAppIosUrl: IOS }), /<span[^>]*>Download on the App Store<\/span>/);
});

test('a saved template without the placeholder gets the duties before the Questions box, else the contact line', () => {
  const live = '<p>On the class days</p></td></tr><tr><td><table style="x"><tr><td><p>Questions about this class?</p></td></tr></table><p>Best regards</p>';
  assert.equal(withTrainerConfirmationDuties(live),
    '<p>On the class days</p></td></tr><tr><td>{TRAINER_DUTIES}\n<table style="x"><tr><td><p>Questions about this class?</p></td></tr></table><p>Best regards</p>');
  assert.equal(withTrainerConfirmationDuties('<p>Hi</p><p>Tel: 1</p>'), '<p>Hi</p>{TRAINER_DUTIES}\n<p>Tel: 1</p>');
  assert.equal(withTrainerConfirmationDuties('<p>Hi</p>'), '<p>Hi</p>\n{TRAINER_DUTIES}');
  assert.equal(withTrainerConfirmationDuties('<p>{TRAINER_DUTIES}</p>'), '<p>{TRAINER_DUTIES}</p>');
});

test('the duties are inserted as HTML in plain and sectioned templates, with the tenant links', () => {
  const v = { ...confirmationSample('physical'), siteUrl: 'https://tms.example.com', mobileAppIosUrl: IOS, mobileAppAndroidUrl: ANDROID };
  const plain = renderConfirmationEmail('S', 'Dear {TRAINER_NAME}\n{TRAINER_DUTIES}', v);
  assert.match(plain.html, /Your responsibilities as the trainer/);
  assert.match(plain.html, /<p style="margin:0 0 2px 0;">Dear Example Trainer<\/p>/);
  const body = '<!-- cw:if PHYSICAL --><p>Venue</p><!-- cw:end -->{TRAINER_DUTIES}';
  validateConfirmationTemplate('S', body);
  const html = renderConfirmationEmail('S', body, v).html;
  assert.match(html, /Your responsibilities as the trainer/);
  assert.match(html, /apps\.apple\.com\/sg\/app\/id1/);
});

test('the sender, the test email and the editor all add the duties to the Trainer Class Confirmation', () => {
  assert.match(readFileSync('lib/email/fundedClassEmails.ts', 'utf8'), /kind === 'trainer_confirmation' \? withTrainerConfirmationDuties\(/);
  assert.match(readFileSync('pages/api/training-provider/send-test-email.ts', 'utf8'), /withTrainerConfirmationDuties\(emailBody/);
  assert.match(readFileSync('components/training-provider/TrainerWelcomeEmailTemplateView.tsx', 'utf8'), /withTrainerConfirmationDuties\(body\)/);
});
