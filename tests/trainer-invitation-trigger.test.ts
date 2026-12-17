import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inviteDecision, TRAINER_INVITATION_CRON, TRAINER_INVITATION_WINDOW_DAYS } from '../lib/trainers/trainerInvitationTriggerRule';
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

test('the schedule trigger is Monday 10 AM, three weeks ahead, and the Training team exists', () => {
  assert.equal(TRAINER_INVITATION_CRON, '0 10 * * 1');
  assert.equal(TRAINER_INVITATION_WINDOW_DAYS, 21);
  const scheduler = fs.readFileSync('lib/scheduler/scheduler.ts', 'utf8');
  assert.match(scheduler, /id: 'auto_send_trainer_invitations'[\s\S]{0,1600}cron_expression: '0 10 \* \* 1'[\s\S]{0,200}days_in_advance: 21/);
  assert.match(fs.readFileSync('pages/api/external/auto-send-trainer-invitations.ts', 'utf8'), /DEFAULT_WINDOW_DAYS = TRAINER_INVITATION_WINDOW_DAYS/);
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

// ── Event trigger: every path that adds a learner to a class (user rule, 2026-12-17) ──
test('every enrolment path fires the event trigger', () => {
  const paths = [
    'lib/learner/selfEnrolment.ts',                // website orders, SWDA forms, enrolment requests
    'lib/autoEnrolDirectApplications.ts',          // Direct Applications
    'lib/autoEnrolCompanyApplications.ts',         // company applications
    'pages/api/admin/assign-student.ts',           // Assign Student
    'pages/api/enrolments/bulk-create.ts',         // bulk enrolment
    'lib/services/postSsgEnrolSync.ts',            // SSG enrolment made on the TMS
    'pages/api/external/sync-ssg-enrolments.ts',   // SSG enrolment found on TPGateway
    'pages/api/enrolment/update.ts',               // a learner moved to another class
  ];
  for (const p of paths) assert.match(fs.readFileSync(p, 'utf8'), /inviteTrainerForClassSoon\(/, `${p} does not fire the event trigger`);
});

test('the event trigger makes one call per class, whatever the id form', () => {
  const src = fs.readFileSync('lib/trainers/trainerInvitationTrigger.ts', 'utf8');
  assert.match(src, /queued\.has\(key\)/);
  assert.match(src, /cr\.id::text = \$1 OR cr\.course_run_id = \$1/);
});

test('the agentic flow and its subflow are both SOP workflows', async () => {
  const { SOP_FLOW_JOBS } = await import('../lib/sop/sopFlowStatusRule');
  const { SOP_EMAILS } = await import('../lib/sop/sopEmailRule');
  assert.ok(SOP_FLOW_JOBS['trainer-invitation'].includes('auto_send_trainer_invitations'));
  assert.ok(SOP_FLOW_JOBS['trainer-assignment-subflow'].includes('auto_remind_trainer_invitations'));
  assert.deepEqual(SOP_EMAILS['trainer-assignment-subflow'].map((e) => e.name),
    ['Trainer invitation and reminder', 'Invitation accepted', 'Invitation declined', 'No trainer accepted (escalation)']);
  const view = fs.readFileSync('components/training-provider/WorkflowGuidesView.tsx', 'utf8');
  assert.match(view, /title: 'Trainer Assignment Agentic Flow'/);
  assert.match(view, /id: 'trainer-assignment-subflow'/);
  assert.match(view, /id: 'trainer-ranking-subflow'/);
  assert.deepEqual(SOP_FLOW_JOBS['trainer-ranking-subflow'], []);
});

// 2026-12-17: the Monday sweep failed on live with `invalid input value for enum class_status: ""`,
// because class_status is an enum and COALESCE(cr.class_status, '') casts '' to it.
test('trainer invitation queries never compare the class_status enum with an empty string', () => {
  const files = [
    'pages/api/external/auto-send-trainer-invitations.ts',
    'pages/api/external/auto-remind-trainer-invitations.ts',
    'pages/api/admin/preview-bulk-trainer-invitations.ts',
    'lib/trainerInvitationSender.ts',
    'lib/trainers/trainerInvitationTrigger.ts',
    'lib/trainers/trainerInvitationTriggerRule.ts',
    'lib/trainers/approvedTrainerStats.ts',
  ];
  for (const p of files) {
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /COALESCE\(\s*[a-z_.]*class_status\s*,\s*''/i, `${p} compares the class_status enum with ''`);
  }
});
