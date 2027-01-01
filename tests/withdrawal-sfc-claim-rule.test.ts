import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CancelClaimsCode } from '../lib/ssg/constants';
import {
  formSaysSfcClaimed, isSfecClaimId, learnerSfcClaims, sfcCancelPlan, sfcLine, sfcNoticeDue,
  withdrawalSfcCancelCode, withdrawalSfcCancelEnabled, WITHDRAWAL_SFC_CANCEL_CODE, WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL,
  type LearnerSfcClaim,
} from '../lib/reschedule/withdrawalSfcClaimRule';
import { withdrawalSummary } from '../lib/reschedule/withdrawalRequestRule';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_STAFF_KEYS, ORDER_EMAIL_VARIABLES, renderOrderEmail,
} from '../lib/orderIntake/orderIntakeRule';
import { ORDER_EMAIL_KEYS } from '../lib/orderIntake/orderIntakeSettings';
import { ccWithTeams } from '../lib/staffTeams/staffTeamRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { CLASS_WITHDRAWAL_PHASES } from '../components/training-provider/sharedSubflowPhases';

// User rule 2026-12-21: "For the Withdrawal, also check if the learner has any SkillsFuture claim
// with the claim ID, if yes, need to cancel the SkillsFuture claim for the learner. If SFC is
// canceled, also inform the learner."

const root = path.join(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const claim: LearnerSfcClaim = { claimId: '2600012345', nric: 'S1234567A', source: 'personal_form' };
const open = { kind: 'found' as const, status: 'Approved', courseCode: 'TGS-2026061312' };

test('the cancel codes are SSG\'s own, and a withdrawal is "not enrolled for the course" (55)', () => {
  assert.deepEqual(Object.values(CancelClaimsCode), ['51', '52', '53', '54', '55']);
  assert.equal(WITHDRAWAL_SFC_CANCEL_CODE, '55');
  assert.equal(withdrawalSfcCancelCode(undefined), '55');
  assert.equal(withdrawalSfcCancelCode('51'), '51');
  assert.equal(withdrawalSfcCancelCode('NE'), '55'); // not one of SSG's codes
  assert.equal(withdrawalSfcCancelEnabled(undefined), true);
  assert.equal(withdrawalSfcCancelEnabled('false'), false);
});

test('each claim once, with an NRIC when any copy has one; an Enhanced SFEC claim is set aside', () => {
  const { claims, sfec } = learnerSfcClaims([
    { claimId: ' 2600012345 ', nric: null, source: 'direct_application' },
    { claimId: '2600012345', nric: 's1234567a', source: 'personal_form' },
    { claimId: '', nric: 'S1234567A', source: 'personal_form' },
    { claimId: 'SFEC-2026-0000001', nric: 'S1234567A', source: 'company_application' },
  ]);
  assert.deepEqual(claims, [{ claimId: '2600012345', nric: 'S1234567A', source: 'direct_application' }]);
  assert.deepEqual(sfec, ['SFEC-2026-0000001']);
  assert.equal(isSfecClaimId('sfec-2026-0000001'), true);
  assert.equal(isSfecClaimId('2600012345'), false);
  assert.equal(learnerSfcClaims([{ claimId: 'A1', nric: null, source: 'direct_application' }], 'T7654321Z').claims[0].nric, 'T7654321Z');
});

test('only a claim SSG shows as the learner\'s, open and for this course is cancelled', () => {
  const codes = ['TGS-2024048312', 'TGS-2026061312'];
  assert.deepEqual(sfcCancelPlan(claim, open, codes), { cancel: true });
  assert.deepEqual(sfcCancelPlan(claim, { ...open, status: 'Ready for Payout' }, codes), { cancel: true });
  assert.deepEqual(sfcCancelPlan(claim, { ...open, courseCode: null }, codes), { cancel: true });
  // The old code of a renewed course is the same course.
  assert.deepEqual(sfcCancelPlan(claim, { ...open, courseCode: 'tgs-2024048312' }, codes), { cancel: true });

  const stopped = (plan: ReturnType<typeof sfcCancelPlan>) => { assert.equal(plan.cancel, false); return (plan as any).outcome; };
  assert.equal(stopped(sfcCancelPlan(claim, { ...open, status: 'Cancelled' }, codes)).status, 'already_cancelled');
  assert.match(stopped(sfcCancelPlan(claim, { ...open, status: 'Paid' }, codes)).message, /refunded on TPGateway/);
  assert.match(stopped(sfcCancelPlan(claim, { ...open, courseCode: 'TGS-2020000001' }, codes)).message, /for course TGS-2020000001/);
  assert.equal(stopped(sfcCancelPlan(claim, { kind: 'not_found' }, codes)).status, 'not_found');
  // Nothing is cancelled unread: SSG down, no NRIC, or the switch off.
  assert.match(stopped(sfcCancelPlan(claim, { kind: 'unavailable', reason: 'SSG returned 500' }, codes)).message, /SSG could not be read: SSG returned 500/);
  assert.match(stopped(sfcCancelPlan(claim, null, codes)).message, /SSG could not be read/);
  assert.match(stopped(sfcCancelPlan({ ...claim, nric: null }, open, codes)).message, /no NRIC/);
  assert.match(stopped(sfcCancelPlan(claim, open, codes, false)).message, /switched off/);
});

test('the learner is told only about a claim the flow cancelled', () => {
  assert.equal(sfcNoticeDue({ claimId: 'A', status: 'cancelled', message: '' }), true);
  for (const status of ['already_cancelled', 'not_found', 'not_cancelled'] as const) {
    assert.equal(sfcNoticeDue({ claimId: 'A', status, message: '' }), false);
  }
});

test('What happened says what was done with each claim and what is left for Finance', () => {
  const none = { outcomes: [], sfec: [], notices: {} };
  assert.equal(sfcLine(none), 'SkillsFuture Credit: no claim ID on record.');
  assert.match(sfcLine({ ...none, formSaysClaimed: true }), /the form says a claim was made, but the TMS holds no claim ID; Finance to check/);
  assert.equal(sfcLine(null), '');
  assert.equal(
    sfcLine({ ...none, outcomes: [{ claimId: 'A1', status: 'cancelled', message: 'x' }], notices: { A1: 'emailed' } }),
    'SkillsFuture Credit claim A1 cancelled on SSG; learner emailed.');
  assert.match(sfcLine({ ...none, outcomes: [{ claimId: 'A1', status: 'cancelled', message: 'x' }] }), /learner NOT emailed\./);
  assert.match(sfcLine({ ...none, outcomes: [{ claimId: 'A1', status: 'not_cancelled', message: 'SSG returned 400' }] }),
    /claim A1 NOT cancelled \(SSG returned 400\): Finance to cancel it on TPGateway\./);
  assert.match(sfcLine({ ...none, outcomes: [{ claimId: 'A1', status: 'already_cancelled', message: 'already Cancelled on SSG' }] }), /nothing to cancel/);
  assert.match(sfcLine({ ...none, sfec: ['SFEC-2026-0000001'] }), /Enhanced SFEC claim SFEC-2026-0000001 is the company's and is not cancelled here/);

  assert.equal(formSaysSfcClaimed('$120.00'), true);
  assert.equal(formSaysSfcClaimed('Yes'), true);
  for (const no of ['', '0', '$0.00', 'No', null]) assert.equal(formSaysSfcClaimed(no), false);

  // It is the last part of the withdrawal's summary; a repeat that checked nothing adds nothing.
  const base = { runId: 'R1', alreadyRemoved: false, classHasLearners: true, classCancelled: false, tpg: { status: 'synced', message: 'Cancelled on TPGateway (ENR-1)' } };
  assert.match(withdrawalSummary({ ...base, sfc: { ...none, outcomes: [{ claimId: 'A1', status: 'cancelled', message: 'x' }], notices: { A1: 'emailed' } } }),
    /TPGateway: Cancelled on TPGateway \(ENR-1\)\. SkillsFuture Credit claim A1 cancelled on SSG; learner emailed\.$/);
  assert.match(withdrawalSummary({ ...base, alreadyRemoved: true, sfc: null }), /^Already off class R1 in the LMS\.$/);
});

test('the learner\'s email is a template: To the learner, Cc the Finance team', () => {
  const key = 'withdrawal_sfc_cancelled';
  assert.ok(ORDER_EMAIL_KEYS.includes(key));
  assert.ok(!ORDER_EMAIL_STAFF_KEYS.includes(key));
  const t = DEFAULT_ORDER_EMAIL_TEMPLATES[key];
  assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE[key]?.name, 'SFC_CLAIM_ID');
  for (const used of `${t.subject} ${t.body}`.match(/\{[A-Z_]+\}/g) || []) {
    assert.ok(ORDER_EMAIL_VARIABLES[key].includes(used.slice(1, -1)), used);
  }
  const mail = renderOrderEmail(t, { LEARNER_NAME: 'Tan Ah Kow', COURSE_TITLE: 'AI Course', COURSE_CODE: 'TGS-1', COURSE_DATES: '10 Jan 2027',
    COURSE_RUN_ID: '1234567', SFC_CLAIM_ID: '2600012345', COMPANY_NAME: 'TP', COMPANY_EMAIL: 'a@b.c', COMPANY_PHONE: '1' });
  assert.match(mail.subject, /claim 2600012345 has been cancelled/);
  assert.match(mail.html, /Dear Tan Ah Kow/);
  assert.doesNotMatch(mail.html, /\{[A-Z_]+\}/);
  const cc = ccWithTeams(key, ['x@y.z'], { finance: [{ name: 'F', email: 'Fin@tp.sg' }] } as any, ['learner@mail.com']);
  assert.deepEqual(cc, ['x@y.z', 'fin@tp.sg']);
});

test('the flow, its chart and its emails list say the same thing', () => {
  const flow = read('lib/reschedule/withdrawalRequest.ts');
  assert.match(flow, /cancelWithdrawnLearnerSfcClaims\(/);
  // After the TPGateway cancel and the removal: the learner is off the class whatever SSG answers.
  assert.ok(flow.indexOf('cancelWithdrawnLearnerSfcClaims({') > flow.indexOf(`enrolment_status = 'Admin Removed'`));
  const apply = read('lib/reschedule/withdrawalSfcClaim.ts');
  // The claim is read from SSG before it is cancelled, and a repeat starts on nothing new.
  assert.ok(apply.indexOf('lookupSfcClaim(') < apply.indexOf('cancelSfcClaim(claim.claimId'));
  assert.match(apply, /if \(!removedNow\)/);
  // The cancel goes out encrypted with the certificate, as SSG's sample application sends it.
  const ssg = read('lib/ssg/sfcClaimCancel.ts');
  assert.match(ssg, /createCipheriv\('aes-256-cbc'/);
  assert.match(ssg, /withCertificate\(/);

  const ids = CLASS_WITHDRAWAL_PHASES.flatMap((p) => p.nodes.map((n) => n.id));
  // Since 2027-01-02 the claim is in the learner's one withdrawal email (w-mail), not in an email of its own.
  for (const id of ['w-sfc', 'w-sfc-open', 'w-sfc-cancel', 'w-mail']) assert.ok(ids.includes(id), id);
  assert.ok(ids.indexOf('w-sfc') > ids.indexOf('w-class') && ids.indexOf('w-sfc-cancel') < ids.indexOf('w-done'));
  const nodes = CLASS_WITHDRAWAL_PHASES.flatMap((p) => p.nodes);
  assert.equal(nodes.find((n) => n.id === 'w-sfc-cancel')?.no?.escalate, true);
  assert.ok(SOP_EMAILS['class-withdrawal'].some((e) => (e.cc as any)?.template === 'withdrawal_sfc_cancelled'));

  assert.match(WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL, /claim_id TEXT PRIMARY KEY/);
  const strip = (sql: string) => sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
  assert.equal(strip(read('database/migrations/withdrawal_sfc_cancel.sql')), strip(WITHDRAWAL_SFC_CANCEL_SCHEMA_SQL));
});
