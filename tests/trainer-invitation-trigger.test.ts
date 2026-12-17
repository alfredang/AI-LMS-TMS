import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inviteDecision, TRAINER_INVITATION_CRON } from '../lib/trainers/trainerInvitationTriggerRule';
import { trainerExhaustedRecipients, STAFF_TEAMS } from '../lib/staffTeams/staffTeamRule';

// User rule, 2026-12-17: a class with a course run ID and a learner invites its next approved
// trainer at once; when all were invited and none took it, the Training team hears, Cc Operations.

const base = { courseRunId: '1500123', cancelledOrDeleted: false, ended: false, hasLearners: true, hasTrainer: false, pendingInvitation: false, invitationsPaused: false };

test('when a class invites a trainer', () => {
  assert.deepEqual(inviteDecision(base), { invite: true });
  assert.equal((inviteDecision({ ...base, courseRunId: null }) as any).reason, 'no_course_run_id');
  assert.equal((inviteDecision({ ...base, hasTrainer: true }) as any).reason, 'has_trainer');
  assert.equal((inviteDecision({ ...base, pendingInvitation: true }) as any).reason, 'invitation_pending');
  assert.equal((inviteDecision({ ...base, hasLearners: false }) as any).reason, 'no_learners');
});

test('the sweep is daily and the Training team exists', () => {
  assert.equal(TRAINER_INVITATION_CRON, '0 10 * * *');
  assert.match(fs.readFileSync('lib/scheduler/scheduler.ts', 'utf8'), /id: 'auto_send_trainer_invitations'[\s\S]{0,1200}cron_expression: '0 10 \* \* \*'/);
  assert.ok(STAFF_TEAMS.some((t) => t.id === 'training'));
  const teams = { training: [{ name: 'D', email: 'deepa@x.com' }, { name: 'T', email: 'tansc@x.com' }], operations: [{ name: 'A', email: 'angch@x.com' }, { name: 'T', email: 'tansc@x.com' }] };
  assert.deepEqual(trainerExhaustedRecipients([], teams), { to: ['deepa@x.com', 'tansc@x.com'], cc: ['angch@x.com'] });
});

// ── No answer: Thursday reminder, Monday next trainer (user rule, 2026-12-17) ──
import {
  invitationDueReminder, invitationExpired, invitationDueReminderSql, invitationExpiredSql, sgtWeekStart, INVITATION_REMINDER_CRON,
} from '../lib/trainers/trainerInvitationTriggerRule';

// SGT wall-clock time as a Date (SGT = UTC+8).
const sgt = (iso: string) => new Date(`${iso}+08:00`);

test('week start is Monday 00:00 SGT', () => {
  assert.equal(sgtWeekStart(sgt('2026-12-17T10:00:00')).toISOString(), sgt('2026-12-14T00:00:00').toISOString()); // Thu
  assert.equal(sgtWeekStart(sgt('2026-12-21T00:30:00')).toISOString(), sgt('2026-12-21T00:00:00').toISOString()); // Mon
  assert.equal(sgtWeekStart(sgt('2026-12-20T23:59:00')).toISOString(), sgt('2026-12-14T00:00:00').toISOString()); // Sun
});

test('invited Monday, reminded Thursday, next trainer the following Monday', () => {
  const sentAt = sgt('2026-12-14T10:00:00');
  const reminderSentAt = sgt('2026-12-17T10:00:00');
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt, now: sgt('2026-12-17T12:00:00') }), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt, now: sgt('2026-12-20T18:00:00') }), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt, now: sgt('2026-12-21T10:00:00') }), true);
  // A missed Monday is caught on Tuesday.
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt, now: sgt('2026-12-22T10:00:00') }), true);
  // Answered invitations never expire.
  assert.equal(invitationExpired({ status: 'declined', sentAt, reminderSentAt, now: sgt('2026-12-21T10:00:00') }), false);
});

test('an invitation sent on Thursday waits for next Thursday\'s reminder, then the Monday after', () => {
  const sentAt = sgt('2026-12-17T09:00:00');
  assert.equal(invitationDueReminder({ status: 'pending', sentAt, now: sgt('2026-12-17T10:00:00') }), false);
  assert.equal(invitationDueReminder({ status: 'pending', sentAt, now: sgt('2026-12-24T10:00:00') }), true);
  // No reminder yet on Monday the 21st: it has not had its Thursday, so it is not expired.
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt: null, now: sgt('2026-12-21T10:00:00') }), false);
  // Reminder job off: expires on the Monday after the next Thursday.
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt: null, now: sgt('2026-12-28T10:00:00') }), true);
  // Sent on a Wednesday with the reminder job off: that Thursday counts, so the next Monday.
  assert.equal(invitationExpired({ status: 'pending', sentAt: sgt('2026-12-16T15:00:00'), reminderSentAt: null, now: sgt('2026-12-21T10:00:00') }), true);
  // With the reminder on the 24th it waits for Monday the 28th.
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt: sgt('2026-12-24T10:00:00'), now: sgt('2026-12-21T10:00:00') }), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, reminderSentAt: sgt('2026-12-24T10:00:00'), now: sgt('2026-12-28T10:00:00') }), true);
});

test('reminder on Thursday; the SQL and the jobs use the rule', () => {
  assert.equal(INVITATION_REMINDER_CRON, '0 10 * * 4');
  assert.match(invitationExpiredSql('ti'), /date_trunc\('week'/);
  assert.match(invitationDueReminderSql('ti'), /ti\.sent_at </);
  const sweep = fs.readFileSync('pages/api/external/auto-send-trainer-invitations.ts', 'utf8');
  assert.match(sweep, /invitationExpiredSql\('ti'\)/);
  assert.doesNotMatch(sweep, /INTERVAL '6 days'/);
  assert.match(fs.readFileSync('pages/api/external/auto-remind-trainer-invitations.ts', 'utf8'), /invitationDueReminderSql\('ti'\)/);
});
