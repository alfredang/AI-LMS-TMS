import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { remainingStages, type StageTrainer } from '../lib/trainers/invitationStageRule';
import { buildInvitationReplacements } from '../lib/trainerInvitations';

// User rule, 2026-12-25: the default trainer; then ALL the starred trainers at the same time; then
// ALL the unstarred trainers at the same time; then the default last trainer; 7 days each; then staff
// are alerted to source a trainer. The first to accept takes the class and the other links close.

const COURSE: StageTrainer[] = [
  { name: 'Default', isDefault: true }, { name: 'Star 1', starred: true }, { name: 'Star 2', starred: true },
  { name: 'A' }, { name: 'B' }, { name: 'Backup', isLast: true },
];
const next = (ranked: StageTrainer[], invited: string[], lastInvited = false, declined: string[] = []) => {
  const g = remainingStages(ranked, invited, lastInvited, declined)[0];
  return g ? [g.stage, g.names] : null;
};

test('the four stages, in order, then nobody', () => {
  assert.deepEqual(next(COURSE, []), ['default', ['Default']]);
  assert.deepEqual(next(COURSE, ['default']), ['star', ['Star 1', 'Star 2']]);
  assert.deepEqual(next(COURSE, ['Default', 'Star 1', 'Star 2']), ['ranked', ['A', 'B']]);
  assert.deepEqual(next(COURSE, ['Default', 'Star 1', 'Star 2', 'A', 'B']), ['last', ['Backup']]);
  assert.equal(next(COURSE, ['Default', 'Star 1', 'Star 2', 'A', 'B', 'Backup'], true), null);
});

test('a reserved trainer is in no stage: only staff invite them (user rules, 2026-12-29 and 2027-01-01)', () => {
  const ranked = [...COURSE.slice(0, 5), { name: 'By hand', isReserved: true }, COURSE[5]];
  assert.deepEqual(next(ranked, ['Default', 'Star 1', 'Star 2']), ['ranked', ['A', 'B']]);
  assert.deepEqual(next(ranked, ['Default', 'Star 1', 'Star 2', 'A', 'B']), ['last', ['Backup']]);
});

test('a stage with nobody in it is passed over', () => {
  const noStars = COURSE.filter((t) => !t.starred);
  assert.deepEqual(next(noStars, ['Default']), ['ranked', ['A', 'B']]);
  assert.deepEqual(next(noStars, ['Default', 'A']), ['ranked', ['B']]);
});

test('no default trainer: the first of the ranked list is invited first, alone', () => {
  const ranked = COURSE.filter((t) => !t.isDefault);
  assert.deepEqual(next(ranked, []), ['default', ['Star 1']]);
  assert.deepEqual(next(ranked, ['Star 1']), ['star', ['Star 2']]);
});

test('a class invited one at a time under the older rule carries on with everyone left', () => {
  assert.deepEqual(next([{ name: 'K', isDefault: true }, { name: 'Allen' }, { name: 'James' }, { name: 'S' }, { name: 'T' }, { name: 'Alfred', isLast: true }],
    ['Allen', 'Alfred', 'K', 'James']), ['ranked', ['S', 'T']]);
});

test('default and default last in one: asked first, and once more only after others were asked', () => {
  const ranked: StageTrainer[] = [{ name: 'Both', isDefault: true, isLast: true }, { name: 'A' }];
  assert.deepEqual(next(ranked, []), ['default', ['Both']]);
  assert.deepEqual(next(ranked, ['Both']), ['ranked', ['A']]);
  assert.deepEqual(next(ranked, ['Both', 'A']), ['last', ['Both']]);
  assert.equal(next(ranked, ['Both', 'A'], true), null);
  // The only trainer of the course who declined is not asked again; one who did not answer is, as the last.
  const only: StageTrainer[] = [{ name: 'Both', isDefault: true, isLast: true }];
  assert.equal(next(only, ['Both'], false, ['Both']), null);
  assert.deepEqual(next(only, ['Both']), ['last', ['Both']]);
  // A course with nobody but the backup invites the backup.
  assert.deepEqual(next([{ name: 'Backup', isLast: true }], []), ['last', ['Backup']]);
});

test('several trainers hold an invitation: each is told the first to accept takes the class', () => {
  const base = { classRow: { course_title: 'X', start_date: '2027-01-08', end_date: '2027-01-08' } as any, trainerName: 'T', companyShortName: 'TP', acceptUrl: 'a', declineUrl: 'd' };
  assert.notEqual(buildInvitationReplacements(base).SHARED_INVITATION, 'yes');
  assert.equal(buildInvitationReplacements({ ...base, shared: true }).SHARED_INVITATION, 'yes');
  assert.ok(buildInvitationReplacements({ ...base, shared: true }).INVITATION_EXPIRES);
  assert.match(fs.readFileSync('lib/trainerInvitations.ts', 'utf8'), /the first to accept takes it/);
});

test('the invitations of a stage are saved under a lock on the class, before any email', () => {
  const sender = fs.readFileSync('lib/trainerInvitationSender.ts', 'utf8');
  const at = (s: string) => { const i = sender.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('FROM course_run WHERE id = $1 FOR UPDATE') < at('INSERT INTO trainer_invitation'));
  assert.ok(at('INSERT INTO trainer_invitation') < at('await sendGmail(tp, m.trainer.email'));
  // One message per trainer: an address of another trainer is never on it.
  assert.match(sender, /sendGmail\(tp, m\.trainer\.email, m\.subject, m\.htmlBody, ccList\)/);
});

test('the first to accept takes the class and closes the other links, in one locked step', () => {
  const respond = fs.readFileSync('pages/api/public/trainer-invitation/respond.ts', 'utf8');
  const record = respond.slice(respond.indexOf('async function recordAnswer'), respond.indexOf('async function sendFollowUpEmail'));
  assert.match(record, /FROM course_run WHERE id = \$1 FOR UPDATE/);
  assert.match(record, /ti\.status = 'accepted' AND ti\.id != \$3/);
  // An accepted invitation counts only while the class still has a trainer (2027-01-01, run 1386108).
  assert.match(record, /ti\.status = 'accepted' AND ti\.id != \$3\s+AND EXISTS \(SELECT 1 FROM course_run held WHERE held\.id = ti\.course_run_id AND \$\{hasTrainerSql\}\)/);
  assert.match(record, /SET status = 'closed'[\s\S]{0,120}status = 'pending' AND id != \$2/);
});

test('opening a link answers nothing: only the Confirm button does', () => {
  const respond = fs.readFileSync('pages/api/public/trainer-invitation/respond.ts', 'utf8');
  const handler = respond.slice(respond.indexOf('export default async function handler'));
  const gate = handler.indexOf("if (req.method !== 'POST')");
  assert.ok(gate > 0);
  assert.doesNotMatch(handler.slice(0, gate), /UPDATE trainer_invitation|recordAnswer\(|inviteNextStage\(/);
  assert.match(respond, /<form method="post"/);
});
