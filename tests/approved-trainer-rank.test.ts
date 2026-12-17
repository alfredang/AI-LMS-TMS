import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { averageScore, rankApprovedTrainers, responseRatings, starredSet, trainerKey } from '../lib/trainers/approvedTrainerRankRule';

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

test('starred trainers lead, then the default trainer; equal scores fall back to classes conducted, then the order added', () => {
  const ranked = rankApprovedTrainers([t('A', 4.5, 2, {}, 0), t('B', 4.5, 6, {}, 1), t('C', 4.5, 2, {}, 2), t('D', 1.0, 0, { isDefault: true }, 3), t('E', 5, 1, { starred: true }, 4)]);
  assert.deepEqual(ranked.map((r) => r.name), ['E', 'D', 'B', 'A', 'C']);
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

test('the subflow invites in the ranked order, the first trainer not yet invited for the class', () => {
  const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
  assert.match(sender, /rankedApprovedTrainerNames\(classRow\.course_id, classRow\.trainers_list\)/);
  assert.match(sender, /status <> 'reset'/);
  assert.match(sender, /invitedSet\.has\(normalized\)/);
  assert.doesNotMatch(sender, /startIndex = idx \+ 1/);
});
