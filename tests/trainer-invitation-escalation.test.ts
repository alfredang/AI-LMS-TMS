import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Source checks only: importing lib/trainerInvitationSender.ts loads lib/db.ts, which reads
// .env.local and runs schema guards against that database. The audited fixes (2026-12-18):
//   1. an accept refused for "Class at the Same Time" invites the next trainer, as a decline does;
//   2. both go through the event trigger and its checks (job switched on, SSG course run ID, ...);
//   3. E1 also fires when no approved trainer could be invited, or the course has none.

const respond = fs.readFileSync('pages/api/public/trainer-invitation/respond.ts', 'utf8');
const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
const trigger = fs.readFileSync('lib/trainers/trainerInvitationTrigger.ts', 'utf8');

test('decline and clash refusal go on to the next stage through the gated event trigger', () => {
  assert.match(respond, /import \{ inviteTrainerForClassSoon \} from '@\/lib\/trainers\/trainerInvitationTrigger'/);
  // Never the sender directly: that skipped the job switch and the class checks.
  assert.doesNotMatch(respond, /sendNextTrainerInvitationForCourseRun|sendExhaustedListAlert/);
  // The clash refusal marks the invitation declined, then goes on to the next stage before its page.
  const clash = respond.slice(respond.indexOf('if (clashes.length > 0)'), respond.indexOf("'Class at the Same Time'"));
  assert.match(clash, /status = 'declined'/);
  assert.match(clash, /inviteNextStage\(invitation\.course_run_id/);
  // A decline goes on too.
  assert.match(respond, /if \(action === 'decline'\) \{\s*inviteNextStage\(invitation\.course_run_id/);
  // A class with replies blocked is not cascaded: its decline returns before any invitation.
  const blocked = respond.slice(respond.indexOf('if (invitation.replies_blocked)'), respond.indexOf('// Accept path'));
  assert.doesNotMatch(blocked, /inviteNextStage/);
});

test('the event trigger checks the job switch and the class before inviting', () => {
  assert.match(trigger, /SELECT enabled, days_in_advance FROM scheduler_config WHERE id = \$1`, \[TRAINER_INVITATION_TASK_ID\]/);
  assert.match(trigger, /if \(job\?\.enabled !== true\) return/);
  assert.match(trigger, /inviteDecision\(\{/);
  assert.match(trigger, /daysToStart: row\.days_to_start/);
  assert.match(trigger, /if \(!decision\.invite\) return \{ decision \}/);
});

test('E1 fires whenever nobody is left to invite, once per round', () => {
  assert.match(sender, /NOBODY_LEFT_TO_INVITE[^=]*= new Set<TrainerInvitationSendStatus>\(\[\s*'skipped_all_invited',\s*'skipped_no_approved_trainers',\s*\]\)/);
  assert.match(trigger, /if \(!NOBODY_LEFT_TO_INVITE\.has\(result\.status\)\)/);
  // No longer needs an invitation to have been sent: a class none of whose trainers could be invited counts.
  const alert = sender.slice(sender.indexOf('export async function sendExhaustedListAlert'));
  assert.doesNotMatch(alert, /Number\(run\.inv_total\) > 0/);
  // "No trainer" = none on the TMS or TPGateway (the database's definition, 2026-12-18 audit).
  assert.match(alert, /run\.has_trainer !== true &&\s*Number\(run\.inv_open\) === 0/);
  // Dedupe kept: once per round, re-armed by a new invitation.
  assert.match(alert, /if \(run\.exhausted_alert_sent_at\) \{\s*return \{ status: 'skipped_already_alerted' \}/);
  assert.match(sender, /UPDATE course_run SET exhausted_alert_sent_at = NULL WHERE id = \$1/);
  assert.match(alert, /UPDATE course_run SET exhausted_alert_sent_at = NOW\(\) WHERE id = \$1/);
});

test('the E1 alert says what happened to each approved trainer', () => {
  const fn = sender.slice(sender.indexOf('export function approvedTrainerOutcome'), sender.indexOf('export interface TrainerInvitationSendResult'));
  assert.match(fn, /'invited, declined'/);
  assert.match(fn, /'invited, no answer within a week'/);
  assert.match(fn, /'not invited: no Trainer account with an email on the TMS'/);
  assert.match(fn, /'not invited: teaches another class at the same time'/);
  assert.match(sender, /no approved trainer to invite/);
  assert.match(sender, /no approved trainer could be invited/);
});

test('the chart says what the code does', () => {
  const chart = fs.readFileSync('components/training-provider/TrainerAssignmentFlowChart.tsx', 'utf8');
  assert.match(chart, /"Class at the Same Time"\): no email/);
  assert.match(chart, /Invited at once, while Auto Send Trainer Invitations is switched on/);
  assert.match(chart, /once per round/);
  assert.match(chart, /setup_class_trainers, a tenant opt-in switch/);
  assert.match(chart, /Cc the template\\'s CC and the Operations team/);
  assert.match(chart, /7 AM and 10 AM/);
  assert.doesNotMatch(chart, /The daily 10 AM jobs send the emails/);
  assert.match(chart, /database\/migrations\/default_trainer_is_invited\.sql/);
});
