import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInvitationReplacements,
  DEFAULT_TRAINER_INVITATION_BODY,
  renderInvitationHtmlEmail,
  renderInvitationTemplate,
} from '../lib/trainerInvitations';

const acceptUrl = 'https://tms.example.test/respond?token=test-token&action=accept';
const declineUrl = 'https://tms.example.test/respond?token=test-token&action=decline';
const invitation = { trainerName: 'Example Trainer', companyShortName: 'Example Academy', acceptUrl, declineUrl };

test('trainer invitation uses the Admin Calendar class type even when the legacy mode is Physical', () => {
  const replacements = buildInvitationReplacements({
    ...invitation,
    classRow: { class_type: 'Virtual', course_mode: 'Physical', course_type: 'WSQ' },
  });
  assert.equal(replacements.CLASS_TYPE, 'Virtual');
  assert.equal(replacements.COURSE_TYPE, 'WSQ');
  assert.match(renderInvitationTemplate(DEFAULT_TRAINER_INVITATION_BODY, replacements), /\*\*Class Type:\*\* Virtual/);

  const html = renderInvitationHtmlEmail('Class Type: {CLASS_TYPE}\n\n{ACTION_BUTTONS}', replacements, acceptUrl, declineUrl);
  assert.match(html, /Class Type: Virtual/);
  assert.ok(html.includes(`href="${acceptUrl}"`));
  assert.ok(html.includes(`href="${declineUrl}"`));
});

test('trainer invitation shows N/A if the class type is blank or missing', () => {
  for (const classType of [' ', null, undefined]) {
    const replacements = buildInvitationReplacements({
      ...invitation,
      classRow: { class_type: classType, course_mode: 'Physical' },
    });
    assert.equal(replacements.CLASS_TYPE, 'N/A');
  }
});
