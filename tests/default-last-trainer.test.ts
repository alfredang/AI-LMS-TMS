import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isLastTrainerInvitation, namesWithDefaultTrainer, namesWithLastTrainer, rankApprovedTrainers } from '../lib/trainers/approvedTrainerRankRule';
import {
  invitationDueReminder, invitationDueReminderSql, invitationExpired, invitationExpiredSql, lastTrainerInvitationSql,
  LAST_TRAINER_REMINDER_EVERY_DAYS,
} from '../lib/trainers/trainerInvitationTriggerRule';
import { buildInvitationReplacements } from '../lib/trainerInvitations';

// User rule, 2026-12-20: "create a default last trainer role and it will be the last backup trainer
// in the approved list ... for the default last trainer, keep reminding every 3 days until the
// default last trainer decline the invitation."

const t = (name: string, averageScoreValue: number | null, extra: object = {}, listIndex = 0) =>
  ({ name, starred: false, averageScore: averageScoreValue, classesConducted: 0, responses: 0, listIndex, ...extra });
const sgt = (day: string, time = '10:00') => new Date(`${day}T${time}:00+08:00`);

test('the default last trainer is always the last rank, whatever their star or score', () => {
  const ranked = rankApprovedTrainers([
    t('Backup', 5, { isLast: true, starred: true }, 0), t('A', 3.1, {}, 1), t('B', null, {}, 2), t('D', 1, { isDefault: true }, 3),
  ]);
  assert.deepEqual(ranked.map((r) => r.name), ['D', 'A', 'B', 'Backup']);
  assert.equal(ranked[3].rank, 4);
});

test('a trainer who is both default and default last is the default trainer: first', () => {
  const ranked = rankApprovedTrainers([t('A', 4, {}, 0), t('Both', null, { isDefault: true, isLast: true }, 1)]);
  assert.deepEqual(ranked.map((r) => r.name), ['Both', 'A']);
  assert.equal(isLastTrainerInvitation('Both', 'Both', 'Both'), false);
});

test('the default last trainer closes the list even when the approved list leaves them out', () => {
  assert.deepEqual(namesWithLastTrainer(['A', 'B'], 'Backup'), ['A', 'B', 'Backup']);
  assert.deepEqual(namesWithLastTrainer(['A', 'backup  ', 'B'], 'Backup'), ['A', 'backup  ', 'B']);
  assert.deepEqual(namesWithLastTrainer(['A'], null), ['A']);
  assert.deepEqual(namesWithLastTrainer(namesWithDefaultTrainer(['A'], 'D'), 'Backup'), ['D', 'A', 'Backup']);
  // The only trainer of a course can be its backup.
  assert.deepEqual(namesWithLastTrainer([], 'Backup'), ['Backup']);
});

test('an invitation is the last trainer\'s when the names match, whatever the spacing or case', () => {
  assert.equal(isLastTrainerInvitation('dr.  alfred ang', 'Dr. Alfred Ang', 'Stephan Tan'), true);
  assert.equal(isLastTrainerInvitation('Stephan Tan', 'Dr. Alfred Ang', 'Stephan Tan'), false);
  assert.equal(isLastTrainerInvitation('Dr. Alfred Ang', null), false);
});

test('the default last trainer\'s invitation never expires', () => {
  const sentAt = sgt('2026-12-01');
  assert.equal(invitationExpired({ status: 'pending', sentAt, now: sgt('2026-12-08') }), true);
  assert.equal(invitationExpired({ status: 'pending', sentAt, now: sgt('2026-12-08'), lastTrainer: true }), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, now: sgt('2027-03-01'), lastTrainer: true }), false);
});

test('the default last trainer is reminded every 3 days until they answer', () => {
  assert.equal(LAST_TRAINER_REMINDER_EVERY_DAYS, 3);
  const sentAt = sgt('2026-12-01', '16:30');
  const due = (day: string, reminderCount: number, status = 'pending') =>
    invitationDueReminder({ status, sentAt, now: sgt(day), reminderCount, lastTrainer: true });
  assert.equal(due('2026-12-03', 0), false);
  assert.equal(due('2026-12-04', 0), true);   // day 3: first reminder
  assert.equal(due('2026-12-05', 1), false);
  assert.equal(due('2026-12-07', 1), true);   // day 6: second
  assert.equal(due('2026-12-10', 2), true);   // day 9: third, past the usual 7-day expiry
  assert.equal(due('2026-12-31', 9), true);   // day 30: tenth
  assert.equal(due('2026-12-31', 10), false);
  // A missed day is caught up with one reminder, not several.
  assert.equal(due('2026-12-12', 1), true);
  // Declined or accepted: no more reminders.
  assert.equal(due('2026-12-10', 2, 'declined'), false);
  assert.equal(due('2026-12-10', 2, 'accepted'), false);
  // Every other trainer keeps the one reminder and the 7-day expiry.
  assert.equal(invitationDueReminder({ status: 'pending', sentAt, now: sgt('2026-12-07'), reminderCount: 1 }), false);
  assert.equal(invitationDueReminder({ status: 'pending', sentAt, now: sgt('2026-12-09'), reminderCount: 0 }), false);
});

test('the SQL forms carry the same rule and read the flag safely', () => {
  assert.match(lastTrainerInvitationSql('ti'), /to_jsonb\(ti\) ->> 'last_trainer'/);
  assert.match(invitationExpiredSql('ti'), /NOT COALESCE\(\(to_jsonb\(ti\) ->> 'last_trainer'\)::boolean, false\)/);
  assert.match(invitationDueReminderSql('ti'), />= 3 \* \(COALESCE\(ti\.reminder_count, 0\) \+ 1\)/);
});

test('the invitation states no expiry for the default last trainer', () => {
  const base = { classRow: { course_title: 'X', start_date: '2027-01-08', end_date: '2027-01-08' } as any, trainerName: 'T', companyShortName: 'TP', acceptUrl: 'a', declineUrl: 'd' };
  const normal = buildInvitationReplacements(base);
  const last = buildInvitationReplacements({ ...base, lastTrainer: true });
  assert.ok(normal.INVITATION_EXPIRES);
  assert.equal(last.INVITATION_EXPIRES, '');
  assert.equal(last.LAST_TRAINER, 'yes');
  assert.doesNotMatch(last.CONFIRM_BY, /\d{2}-\d{2}-\d{4}/);
  assert.match(fs.readFileSync('lib/trainerInvitations.ts', 'utf8'), /backup trainer for this course[\s\S]{0,120}remind you every/);
});

test('every part of the flow uses the role', () => {
  const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
  assert.match(sender, /isCourseLastTrainer\(classRow\.course_id/);
  assert.match(sender, /INSERT INTO trainer_invitation \([^)]*last_trainer\)/);
  const stats = fs.readFileSync('lib/trainers/approvedTrainerStats.ts', 'utf8');
  assert.match(stats, /namesWithLastTrainer\(/);
  assert.match(stats, /isLast:/);
  const reminder = fs.readFileSync('pages/api/external/auto-remind-trainer-invitations.ts', 'utf8');
  assert.match(reminder, /lastTrainerInvitationSql\('ti'\)\} AS last_trainer/);
  assert.match(reminder, /lastTrainer: inv\.last_trainer === true/);
  const migration = fs.readFileSync('database/migrations/course_last_trainer.sql', 'utf8');
  assert.match(migration, /ALTER TABLE course ADD COLUMN IF NOT EXISTS last_trainer_id UUID/);
  assert.match(migration, /ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS last_trainer BOOLEAN/);
  // Nobody is put on a class without accepting: the route only saves and runs the invitation step.
  const route = fs.readFileSync('pages/api/course/last-trainer.ts', 'utf8');
  assert.match(route, /inviteTrainerForClassNow\(/);
  assert.doesNotMatch(route, /assignTrainerToRun/);
  const chart = fs.readFileSync('components/training-provider/TrainerAssignmentFlowChart.tsx', 'utf8');
  assert.match(chart, /default last trainer/);
  assert.match(fs.readFileSync('components/CourseEditor.tsx', 'utf8'), /\/api\/course\/last-trainer/);
});
