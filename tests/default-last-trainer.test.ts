import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isLastTrainerInvitation, namesWithDefaultTrainer, namesWithLastTrainer, rankApprovedTrainers } from '../lib/trainers/approvedTrainerRankRule';
import {
  invitationDueReminder, invitationDueReminderSql, invitationExpired, invitationExpiredSql, lastTrainerInvitationSql,
} from '../lib/trainers/trainerInvitationTriggerRule';

// User rule, 2026-12-20: "create a default last trainer role and it will be the last backup trainer
// in the approved list." User rule, 2026-12-25: one default last trainer for all the courses. User rule,
// 2027-01-01: "repeated reminders to the Default Last Trainer until he decline every 3 days, or one day
// before class start"; then staff are alerted to source a trainer.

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

test('the default last trainer is reminded every 3 days, until the day before the class starts', () => {
  const base = { status: 'pending', sentAt: sgt('2026-12-01', '16:30'), lastTrainer: true, classStart: '2026-12-20' };
  const due = (day: string, remindedOn?: string) =>
    invitationDueReminder({ ...base, now: sgt(day), reminderCount: remindedOn ? 1 : 0, remindedAt: remindedOn ? sgt(remindedOn) : null });
  assert.equal(due('2026-12-03'), false);
  assert.equal(due('2026-12-04'), true);
  assert.equal(due('2026-12-06', '2026-12-04'), false);
  assert.equal(due('2026-12-07', '2026-12-04'), true);
  // Still reminded long after the 7 days of the others.
  assert.equal(due('2026-12-16', '2026-12-13'), true);
  // The day before the class: the invitation expires, no more reminders.
  assert.equal(invitationExpired({ ...base, now: sgt('2026-12-18') }), false);
  assert.equal(invitationExpired({ ...base, now: sgt('2026-12-19', '09:30') }), true);
  assert.equal(due('2026-12-19', '2026-12-16'), false);
  // Declined: nothing more.
  assert.equal(invitationDueReminder({ ...base, status: 'declined', now: sgt('2026-12-07'), reminderCount: 0 }), false);
  // Every other trainer: one reminder, 7 days.
  const other = { ...base, lastTrainer: false };
  assert.equal(invitationDueReminder({ ...other, now: sgt('2026-12-07'), reminderCount: 1, remindedAt: sgt('2026-12-04') }), false);
  assert.equal(invitationExpired({ ...other, now: sgt('2026-12-08') }), true);
  assert.match(lastTrainerInvitationSql('ti'), /to_jsonb\(ti\) ->> 'last_trainer'/);
  assert.match(invitationExpiredSql('ti') + invitationDueReminderSql('ti'), /last_trainer/);
});

test('one default last trainer covers every course; a course may have its own', () => {
  const src = fs.readFileSync('lib/trainers/courseLastTrainer.ts', 'utf8');
  assert.match(src, /COALESCE\(\$\{c\}\.last_trainer_id, \(SELECT tp_last\.default_last_trainer_id FROM training_provider/);
  assert.match(fs.readFileSync('database/migrations/trainer_invitation_stages.sql', 'utf8'), /ADD COLUMN IF NOT EXISTS default_last_trainer_id UUID/);
  const route = fs.readFileSync('pages/api/course/last-trainer.ts', 'utf8');
  // Saving it for all courses returns before any invitation step.
  const all = route.slice(route.indexOf('if (allCourses) {'), route.indexOf('listUnassignedUpcomingRuns(courseId)'));
  assert.match(all, /return res\.status\(200\)/);
  assert.doesNotMatch(all.slice(0, all.indexOf('return res')), /inviteTrainer/);
  assert.match(fs.readFileSync('components/training-provider/TrainerInvitationEmailTemplateView.tsx', 'utf8'), /allCourses: true, trainerEmail/);
});

test('every part of the flow uses the role', () => {
  const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
  assert.match(sender, /isCourseLastTrainer\(classRow\.course_id/);
  assert.match(sender, /INSERT INTO trainer_invitation \([^)]*last_trainer, invite_stage\)/);
  const stats = fs.readFileSync('lib/trainers/approvedTrainerStats.ts', 'utf8');
  assert.match(stats, /namesWithLastTrainer\(/);
  assert.match(stats, /isLast:/);
  const reminder = fs.readFileSync('pages/api/external/auto-remind-trainer-invitations.ts', 'utf8');
  assert.match(reminder, /lastTrainer/);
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

// User rule, 2026-12-30: the video courses have a default and starred trainers only, no default last
// trainer. Its own flag since 2027-01-01, so a course's last trainer may also be its default trainer.
test('a course marked as having no default last trainer has no last stage', () => {
  const src = fs.readFileSync('lib/trainers/courseLastTrainer.ts', 'utf8');
  assert.match(src, /CASE WHEN COALESCE\(\(to_jsonb\(\$\{c\}\) ->> 'no_last_trainer'\)::boolean, false\) THEN NULL/);
  const sql = fs.readFileSync('database/migrations/course_trainer_groups.sql', 'utf8');
  // The older marker is converted once, when the column is added, never again.
  assert.match(sql, /IF NOT EXISTS[\s\S]*ADD COLUMN no_last_trainer[\s\S]*SET no_last_trainer = true, last_trainer_id = NULL[\s\S]*END IF/);
});
