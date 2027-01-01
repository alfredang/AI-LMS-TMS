import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isLastTrainerInvitation, namesWithDefaultTrainer, namesWithLastTrainer, rankApprovedTrainers } from '../lib/trainers/approvedTrainerRankRule';
import {
  invitationDueReminder, invitationDueReminderSql, invitationExpired, invitationExpiredSql, lastTrainerInvitationSql,
} from '../lib/trainers/trainerInvitationTriggerRule';

// User rule, 2026-12-20: "create a default last trainer role and it will be the last backup trainer
// in the approved list." User rule, 2026-12-25: one default last trainer for all the courses, with
// the same 7 days as every trainer: "If the Default Last Trainer did not accept in 7 days, then alert
// ... to source for trainers for the course."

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

test('the default last trainer has the same reminder and expiry as every trainer', () => {
  const sentAt = sgt('2026-12-01', '16:30');
  const due = (day: string, reminderCount = 0) => invitationDueReminder({ status: 'pending', sentAt, now: sgt(day), reminderCount });
  assert.equal(due('2026-12-03'), false);
  assert.equal(due('2026-12-04'), true);
  assert.equal(due('2026-12-07', 1), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, now: sgt('2026-12-07') }), false);
  assert.equal(invitationExpired({ status: 'pending', sentAt, now: sgt('2026-12-08') }), true);
  assert.match(lastTrainerInvitationSql('ti'), /to_jsonb\(ti\) ->> 'last_trainer'/);
  // No exception left in the SQL the jobs run.
  assert.doesNotMatch(invitationExpiredSql('ti') + invitationDueReminderSql('ti'), /last_trainer/);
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
  assert.doesNotMatch(reminder, /buildInvitationReplacements\(\{[^}]*lastTrainer/);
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

// User rule, 2026-12-30: the video courses have a default and starred trainers only, no default last trainer.
test('a course whose own last trainer is its default trainer has no last stage', () => {
  const src = fs.readFileSync('lib/trainers/courseLastTrainer.ts', 'utf8');
  assert.match(src, /CASE WHEN \$\{c\}\.last_trainer_id IS NOT NULL AND \$\{c\}\.last_trainer_id::text = \(to_jsonb\(\$\{c\}\) ->> 'default_trainer_id'\) THEN NULL/);
});
