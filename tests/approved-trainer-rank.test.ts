import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sendTrainerInvitation } from '../lib/trainers/sendInvitationClient';
import { averageScore, canStarAnother, capStarred, MAX_STARRED_TRAINERS, namesWithDefaultTrainer, rankApprovedTrainers, responseRatings, starredSet, trainerKey } from '../lib/trainers/approvedTrainerRankRule';

// User rule, 2026-12-17: the approved trainers of a course show how many times each conducted the
// course and their average score, ranked by score (highest first), starred trainers at the top;
// the Trainer Assignment Subflow always invites in the order listed.

const t = (name: string, averageScoreValue: number | null, classesConducted = 0, extra: object = {}, listIndex = 0) =>
  ({ name, starred: false, averageScore: averageScoreValue, classesConducted, responses: 0, listIndex, ...extra });

test('ranked by average score, highest first; no score yet comes last', () => {
  const ranked = rankApprovedTrainers([t('A', 4.2, 3, {}, 0), t('B', null, 9, {}, 1), t('C', 4.8, 1, {}, 2), t('D', 3.9, 5, {}, 3)]);
  assert.deepEqual(ranked.map((r) => r.name), ['C', 'A', 'D', 'B']);
  assert.deepEqual(ranked.map((r) => r.rank), [1, 2, 3, 4]);
});

test('starred trainers lead the list, among themselves by score', () => {
  const ranked = rankApprovedTrainers([t('A', 4.9, 1, {}, 0), t('B', 3.0, 1, { starred: true }, 1), t('C', 4.0, 1, { starred: true }, 2)]);
  assert.deepEqual(ranked.map((r) => r.name), ['C', 'B', 'A']);
});

test('the default trainer leads (the star of the stars), then starred, then by score; ties by classes conducted, then order added', () => {
  const ranked = rankApprovedTrainers([t('A', 4.5, 2, {}, 0), t('B', 4.5, 6, {}, 1), t('C', 4.5, 2, {}, 2), t('D', 1.0, 0, { isDefault: true }, 3), t('E', 5, 1, { starred: true }, 4)]);
  assert.deepEqual(ranked.map((r) => r.name), ['D', 'E', 'B', 'A', 'C']);
  // A starred default trainer is still first, once.
  const both = rankApprovedTrainers([t('X', 5, 9, { starred: true }, 0), t('D', null, 0, { isDefault: true, starred: true }, 1)]);
  assert.deepEqual(both.map((r) => r.name), ['D', 'X']);
});

test('at most 3 starred trainers', () => {
  assert.equal(MAX_STARRED_TRAINERS, 3);
  assert.equal(canStarAnother(['A', 'B']), true);
  assert.equal(canStarAnother(['A', 'B', 'c ']), false);
  assert.equal(canStarAnother(['A', 'a', 'B']), true);
  assert.deepEqual(capStarred(['A', 'a', 'B', 'C', 'D']), ['A', 'B', 'C']);
  const stats = fs.readFileSync('lib/trainers/approvedTrainerStats.ts', 'utf8');
  assert.match(stats, /HAND_GROUP_LIMIT\[g\]/);
  assert.match(fs.readFileSync('pages/api/courses/update-course.ts', 'utf8'), /capStarred\(/);
});

test('the default trainer is invited, never assigned without asking', () => {
  const sql = fs.readFileSync('database/migrations/default_trainer_is_invited.sql', 'utf8');
  const body = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.apply_course_default_trainer_to_run'));
  assert.match(body, /RETURN false;/);
  assert.doesNotMatch(body, /INSERT INTO|UPDATE public\.course_run/);
  assert.match(sql, /COMMENT ON FUNCTION public\.apply_course_default_trainer_to_run\(uuid\) IS\s+'default-trainer-invited/);
  const ensure = fs.readFileSync('lib/trainers/courseDefaultTrainer.ts', 'utf8');
  assert.match(ensure, /DEFAULT_TRAINER_INVITED_MARK = 'default-trainer-invited'/);
  assert.match(ensure, /default_trainer_is_invited\.sql/);
  // The two triggers make the database agree before inviting.
  assert.match(fs.readFileSync('lib/trainers/trainerInvitationTrigger.ts', 'utf8'), /ensureCourseDefaultTrainerSchema\(\)/);
  assert.match(fs.readFileSync('pages/api/external/auto-send-trainer-invitations.ts', 'utf8'), /ensureCourseDefaultTrainerSchema\(\)/);
  // Setting a default trainer invites them; it never assigns.
  const api = fs.readFileSync('pages/api/course/default-trainer.ts', 'utf8');
  assert.match(api, /inviteTrainerForClassNow\(run\.id/);
  assert.doesNotMatch(api, /assignTrainerToRun|class_status = 'Confirmed'/);
});

test('a score is the mean of the 1 to 5 ratings of the form; other answers are ignored', () => {
  assert.deepEqual(responseRatings({ q1: 5, q2: '4', q3: 'Great class', q4: 0, name: 'x' }, ['q1', 'q2', 'q3', 'q4']), [5, 4]);
  assert.equal(averageScore([5, 4, 4]), 4.33);
  assert.equal(averageScore([]), null);
});

test('stars are matched by name, whatever the spacing, case or list separator', () => {
  assert.ok(starredSet('Dr.  Alfred Ang | Tan Ah Kow').has(trainerKey('dr. alfred ang')));
  assert.ok(starredSet('A B, C D').has('c d'));
  assert.equal(starredSet(null).size, 0);
});

test('the subflow invites the ranked list by stage, never a trainer already invited for the class', () => {
  const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
  assert.match(sender, /rankedTrainersToInvite\(classRow\.course_id, classRow\.trainers_list\)/);
  assert.match(sender, /status NOT IN \('reset', 'closed'\)/);
  assert.match(sender, /remainingStages\(\s*ranked,/);
  assert.doesNotMatch(sender, /startIndex = idx \+ 1/);
});

test('a new class is offered to the default trainer first, then starred, then ranked (user rule, 2026-12-18)', () => {
  // The default trainer leads even when the approved list leaves them out, and is listed once.
  assert.deepEqual(namesWithDefaultTrainer(['Tan Ah Kow', 'Lim Bee'], 'Dr. Alfred Ang'), ['Dr. Alfred Ang', 'Tan Ah Kow', 'Lim Bee']);
  assert.deepEqual(namesWithDefaultTrainer(['Tan Ah Kow', 'dr.  alfred ang'], 'Dr. Alfred Ang'), ['Tan Ah Kow', 'dr.  alfred ang']);
  assert.deepEqual(namesWithDefaultTrainer(['Tan Ah Kow'], null), ['Tan Ah Kow']);
  assert.deepEqual(namesWithDefaultTrainer([], 'Dr. Alfred Ang'), ['Dr. Alfred Ang']);
  const ranked = rankApprovedTrainers([
    { name: 'Best Score', starred: false, classesConducted: 30, averageScore: 4.9, responses: 90, listIndex: 0 },
    { name: 'Starred', starred: true, classesConducted: 1, averageScore: 3.1, responses: 3, listIndex: 1 },
    { name: 'Default', isDefault: true, starred: false, classesConducted: 0, averageScore: null, responses: 0, listIndex: 2 },
  ]).map((t) => t.name);
  assert.deepEqual(ranked, ['Default', 'Starred', 'Best Score']);
  const stats = fs.readFileSync('lib/trainers/approvedTrainerStats.ts', 'utf8');
  assert.match(stats, /namesWithDefaultTrainer\(splitTrainerList\(course\.trainers_list\), defaultName\)/);
  // The chart draws the same order and says the default trainer must accept.
  const chart = fs.readFileSync('components/training-provider/TrainerAssignmentFlowChart.tsx', 'utf8');
  assert.match(chart, /1\. The course\\?'s default trainer/);
  assert.match(chart, /2\. All the starred trainers at once/);
  assert.match(chart, /3\. All the unstarred trainers at once/);
  assert.match(chart, /4\. The default last trainer/);
  assert.match(chart, /default trainer too must accept/i);
});

test('limits: 1 default, 3 starred, 5 unstarred, 1 default last, the rest reserved (user rules, 2026-12-26 and 2027-01-01)', () => {
  const many = Array.from({ length: 12 }, (_, i) => t(`T${i + 1}`, null, 0, {}, i + 1));
  const marks = (list: any[]) => {
    const r = rankApprovedTrainers(list);
    const names = (f: (x: any) => boolean) => r.filter(f).map((x) => x.name);
    return { stars: names((x) => x.starred), unstarred: names((x) => x.isUnstarred), reserved: names((x) => x.isReserved) };
  };
  const full = marks([t('D', null, 0, { isDefault: true }, 0), ...many, t('L', null, 0, { isLast: true }, 99)]);
  assert.deepEqual(full, { stars: ['T1', 'T2', 'T3'], unstarred: ['T4', 'T5', 'T6', 'T7', 'T8'], reserved: ['T9', 'T10', 'T11', 'T12'] });
  // No default trainer set: the best ranked is invited first and is not one of the 8.
  assert.deepEqual(marks(many).stars, ['T2', 'T3', 'T4']);
  assert.deepEqual(marks(many).reserved, ['T10', 'T11', 'T12']);
  // A score beats the order added; a star by hand beats both.
  const scored = many.map((x) => x.name === 'T12' ? { ...x, averageScore: 4.5, classesConducted: 3 } : x.name === 'T11' ? { ...x, starred: true } : x);
  assert.deepEqual(marks([t('D', null, 0, { isDefault: true }, 0), ...scored]).stars, ['T11', 'T12', 'T1']);
});

// User rule, 2027-01-01: "the grouping must be course level as every course has different Default, Star,
// Unstar, Default last and reserved trainers".
test('a trainer placed in a group by hand stays there; the ranking fills the places left', () => {
  const many = Array.from({ length: 10 }, (_, i) => t(`T${i + 1}`, 5 - i / 10, 1, {}, i + 1));
  const place: Record<string, object> = { T1: { placed: 'reserved' }, T2: { placed: 'unstarred' }, T10: { starred: true } };
  const ranked = rankApprovedTrainers([t('D', null, 0, { isDefault: true }, 0), ...many.map((x) => ({ ...x, ...place[x.name] })), t('L', 5, 9, { isLast: true }, 99)]);
  const group = (g: string) => ranked.filter((x) => x.group === g).map((x) => x.name);
  assert.deepEqual(group('default'), ['D']);
  assert.deepEqual(group('star').sort(), ['T10', 'T3', 'T4']);
  assert.deepEqual(group('unstarred'), ['T2', 'T5', 'T6', 'T7', 'T8']);
  assert.deepEqual(group('reserved'), ['T1', 'T9']);
  assert.deepEqual(group('last'), ['L']);
  assert.equal(ranked[ranked.length - 1].name, 'L');
  assert.deepEqual(ranked.filter((x) => x.byHand).map((x) => x.name).sort(), ['D', 'L', 'T1', 'T10', 'T2']);
  // With no default trainer, a trainer staff reserved is never the one invited first.
  assert.equal(rankApprovedTrainers([t('R', 5, 9, { placed: 'reserved' } as any, 0), t('A', 1, 0, {}, 1)])[0].name, 'A');
  // The course editor and the class page name the groups.
  assert.match(fs.readFileSync('components/CourseEditor.tsx', 'utf8'), /<TrainerGroups/);
  assert.match(fs.readFileSync('components/admin/ClassManagementViews.tsx', 'utf8'), /<ClassTrainerGroups/);
});

test('a reserved trainer is invited by hand, once staff confirm; a failed ranking keeps the limits', async () => {
  assert.match(fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8'), /!confirmBackup && ranked\.some\(\(t\) => t\.isReserved && normalizeTrainerName\(t\.name\) === overrideNormalized\)/);
  // The screens ask first, then send again with the confirmation; "no" sends nothing more.
  const bodies: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(init.body); bodies.push(body);
    return { json: async () => body.confirmBackup ? { success: true, message: 'sent' } : { success: false, code: 'BACKUP_TRAINER', error: 'X is a reserved trainer.' } };
  }) as any;
  try {
    const call = { courseRunUuid: 'u', overrideTrainerName: 'X' };
    assert.deepEqual(await sendTrainerInvitation('/x', call, () => false), { success: false, cancelled: true });
    assert.deepEqual(bodies, [call]);
    assert.equal((await sendTrainerInvitation('/x', call, () => true)).success, true);
    assert.deepEqual(bodies.slice(1), [call, { ...call, confirmBackup: true }]);
  } finally { globalThis.fetch = realFetch; }
  // Neither class list pre-selects a trainer from the typed list order.
  for (const f of ['pages/api/admin/upcoming-classes.ts', 'lib/class/adminClassDays.ts']) {
    assert.match(fs.readFileSync(f, 'utf8'), /const nextAvailableTrainer = pendingInvitation\?\.trainer_name \|\| '';/);
  }
  assert.match(fs.readFileSync('lib/trainers/approvedTrainerStats.ts', 'utf8'), /return rankApprovedTrainers\(splitTrainerList\(fallbackList\)/);
});
