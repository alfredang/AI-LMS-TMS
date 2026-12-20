import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTrainerClassRoutineHtml, TRAINER_CLASS_ROUTINE, withTrainerClassRoutine } from '../lib/email/trainerClassRoutine';
import { renderConfirmationEmail, confirmationSample, validateConfirmationTemplate } from '../lib/email/confirmationEmailTemplate';

// Trainer Welcome to TIA TMS carries the class routine as a flow (user request, 2026-12-17);
// Course Feedback and TRAQOM are mandatory in it.
test('the routine marks Course Feedback and TRAQOM mandatory and keeps the order of the class', () => {
  const steps = TRAINER_CLASS_ROUTINE.flatMap((s) => s.steps);
  const mandatory = steps.filter((s) => s.mandatory).map((s) => s.text);
  assert.equal(mandatory.length, 2);
  assert.match(mandatory[0], /Course Feedback/);
  assert.match(mandatory[1], /TRAQOM/);
  const text = steps.map((s) => s.text).join(' | ');
  for (const word of ['create a WhatsApp group for the class', 'add its join link to the TMS', 'SWDA e-attendance as Trainer', 'Check in as Trainer', 'signs digitally on their mobile phone', 'manual attendance',
    'topic quiz', 'Show the leaderboard', 'Brief the learners', 'submitted all their assessments', 'Countersign', 'mark the learner Competent']) {
    assert.ok(text.includes(word), word);
  }
  // The WhatsApp group comes first (before day one) and is encouraged, never mandatory (user request, 2026-12-20).
  assert.match(TRAINER_CLASS_ROUTINE[0].steps[0].text, /WhatsApp group/);
  assert.ok(!TRAINER_CLASS_ROUTINE[0].steps[0].mandatory);
  const html = renderTrainerClassRoutineHtml();
  assert.equal((html.match(/MANDATORY/g) || []).length, 2);
  assert.doesNotMatch(html, /\n/);
});

test('a saved template without the placeholder gets the routine before its contact line', () => {
  assert.equal(withTrainerClassRoutine('<p>Hi</p><p>Tel: 1</p>'), '<p>Hi</p>{TRAINER_CLASS_ROUTINE}\n<p>Tel: 1</p>');
  assert.equal(withTrainerClassRoutine('<p>Hi</p>'), '<p>Hi</p>\n{TRAINER_CLASS_ROUTINE}');
  assert.equal(withTrainerClassRoutine('<p>{TRAINER_CLASS_ROUTINE}</p>'), '<p>{TRAINER_CLASS_ROUTINE}</p>');
  // 2026-12-18: a branded template's Tel sits in a <span> inside the sign-off: the routine goes before the help box, inside the card.
  assert.equal(withTrainerClassRoutine('<p>Hi</p><table><tr><td><p>Need help?</p></td></tr></table><p>Best regards,<br><span>Tel: 1</span></p>'),
    '<p>Hi</p>{TRAINER_CLASS_ROUTINE}\n<table><tr><td><p>Need help?</p></td></tr></table><p>Best regards,<br><span>Tel: 1</span></p>');
  assert.equal(withTrainerClassRoutine('<p>Hi</p><p>Best regards,<br><span>Tel: 1</span></p>'), '<p>Hi</p>{TRAINER_CLASS_ROUTINE}\n<p>Best regards,<br><span>Tel: 1</span></p>');
});

test('the routine is inserted as HTML in both plain and sectioned templates', () => {
  const v = confirmationSample('physical');
  const plain = renderConfirmationEmail('S', 'Dear {TRAINER_NAME}\n{TRAINER_CLASS_ROUTINE}', v);
  assert.match(plain.html, /<table role="presentation"/);
  assert.match(plain.html, /<p style="margin:0 0 2px 0;">Dear Example Trainer<\/p>/);
  const body = '<!-- cw:if PHYSICAL --><p>Venue</p><!-- cw:end -->{TRAINER_CLASS_ROUTINE}';
  validateConfirmationTemplate('S', body);
  assert.match(renderConfirmationEmail('S', body, v).html, /Your class routine, step by step/);
  assert.match(require('fs').readFileSync('lib/email/fundedClassEmails.ts', 'utf8'), /kind === 'trainer_welcome' \? withTrainerClassRoutine\(/);
});
