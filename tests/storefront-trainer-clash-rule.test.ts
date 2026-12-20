import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  distinctEmails, parseStorefrontTrainerClasses, sameTrainerName, storefrontClashes, storefrontClassCounts,
  wholeDaySlots, type ClassDaySlot,
} from '../lib/trainers/storefrontTrainerClashRule';

// User rule, 2026-12-21: "if the trainer schedule conflicts on the day, then move to the next
// trainer to invite". 2026-12-19: Govindarajulu Rajamohan accepted TMS run 1362356 (22 to 23 Dec)
// while the storefront had him on non-WSQ class C004172 the same days, under his other email.

/** The storefront's answer for that trainer, as GET /courses/api_trainer_classes gave it. */
const reply = (over: Record<string, unknown> = {}) => ({
  success: true,
  count: 1,
  classes: [{
    class_id: 'C004172', course_sku: 'C590', course_title: 'Copilot Studio and Power Automate',
    start_date: '2026-12-22', end_date: '2026-12-23', start_time: '09:30', end_time: '17:30',
    learners_enrolled: 1, assigned_to_trainer: true, ...over,
  }],
});

/** Run 1362356's sessions. */
const run1362356: ClassDaySlot[] = [
  { date: '2026-12-22', startTime: '09:15', endTime: '13:15' },
  { date: '2026-12-22', startTime: '14:00', endTime: '18:00' },
  { date: '2026-12-23', startTime: '09:15', endTime: '13:15' },
  { date: '2026-12-23', startTime: '14:00', endTime: '18:00' },
];

test('a non-WSQ class on the same days and hours is a clash', () => {
  const clashes = storefrontClashes(run1362356, parseStorefrontTrainerClasses(reply()));
  assert.deepEqual(clashes, [{
    classId: 'C004172', courseTitle: 'Copilot Studio and Power Automate', date: '2026-12-22', startTime: '09:30', endTime: '17:30',
  }]);
});

test('a day class and a night class on the same day do not clash', () => {
  const night = parseStorefrontTrainerClasses(reply({ start_time: '19:00', end_time: '22:00' }));
  assert.deepEqual(storefrontClashes(run1362356, night), []);
});

test('other days do not clash', () => {
  const later = parseStorefrontTrainerClasses(reply({ start_date: '2026-12-24', end_date: '2026-12-25' }));
  assert.deepEqual(storefrontClashes(run1362356, later), []);
});

test('a side with no hours counts as the whole day', () => {
  const noHours = parseStorefrontTrainerClasses(reply({ start_time: null, end_time: null }));
  const c = storefrontClashes(run1362356, noHours);
  assert.equal(c.length, 1);
  assert.equal(c[0].startTime, '');
  // A TMS class with no sessions yet: every day from its start to its end date, all day.
  const slots = wholeDaySlots('2026-12-22', '2026-12-23');
  assert.deepEqual(slots.map((s) => s.date), ['2026-12-22', '2026-12-23']);
  assert.equal(storefrontClashes(slots, parseStorefrontTrainerClasses(reply({ start_time: '19:00', end_time: '22:00' }))).length, 1);
  assert.deepEqual(wholeDaySlots('2026-12-22', null).map((s) => s.date), ['2026-12-22']);
});

test('only an assigned non-WSQ class with a learner counts', () => {
  const one = (over: Record<string, unknown>) => parseStorefrontTrainerClasses(reply(over))[0];
  assert.equal(storefrontClassCounts(one({})), true);
  // A funded class is the TMS's own class: public.trainer_run_clashes already covers it.
  assert.equal(storefrontClassCounts(one({ course_sku: 'TGS-2023039923' })), false);
  assert.equal(storefrontClassCounts(one({ learners_enrolled: 0 })), false);
  assert.equal(storefrontClassCounts(one({ assigned_to_trainer: false })), false);
  assert.deepEqual(storefrontClashes(run1362356, [one({ learners_enrolled: 0 })]), []);
});

test('a reply that is not the class list is an error, never "no classes"', () => {
  assert.throws(() => parseStorefrontTrainerClasses({ success: false, error: 'unauthorized' }));
  assert.throws(() => parseStorefrontTrainerClasses(null));
  assert.deepEqual(parseStorefrontTrainerClasses({ success: true, classes: [] }), []);
});

test('two accounts are one trainer only by a full name', () => {
  assert.equal(sameTrainerName('Govindarajulu Rajamohan', 'GOVINDARAJULU  RAJAMOHAN'), true);
  assert.equal(sameTrainerName('Raja', 'raja'), false);
  assert.equal(sameTrainerName('Alan Tan', 'Alan Tay'), false);
  assert.deepEqual(distinctEmails(['A@x.com', ' a@x.com ', null, 'not-an-email', 'b@y.sg']), ['a@x.com', 'b@y.sg']);
});

test('every clash check goes through findTrainerClashes, which asks every account and the storefront', () => {
  const rule = fs.readFileSync('lib/trainers/trainerClashRule.ts', 'utf8');
  assert.match(rule, /trainerIdentities\(trainer\)/);
  assert.match(rule, /fetchStorefrontTrainerClasses\(email\)/);
  assert.match(rule, /public\.trainer_run_clashes/);
  // The reader never fails an invitation: an unreadable storefront is "not known".
  const reader = fs.readFileSync('lib/trainers/storefrontTrainerClasses.ts', 'utf8');
  assert.match(reader, /return null;/);
  assert.match(reader, /TRAINER_CLASH_STOREFRONT/);
  // The invitation cycle walks past a clashing trainer and the accept page refuses one.
  assert.match(fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8'), /findTrainerClashes\(courseRunUuid, \{ id: resolved\.id, email: resolved\.email \}\)/);
  assert.match(fs.readFileSync('pages/api/public/trainer-invitation/respond.ts', 'utf8'), /findTrainerClashes\(invitation\.course_run_id/);
});
