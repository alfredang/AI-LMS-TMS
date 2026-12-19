import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';

// User rule, 2026-12-17: a website-order learner joins the class in the TMS (TMS enrolment, Google
// Calendar, trainer invitation) only after the TPGateway enrolment AND after the enrolment result has
// been emailed to Finance and Operations. The company path must wait like the self-sponsored one;
// company applications from no website order keep setting the class up at once.

const read = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// The rule is read from the source and compiled here: importing lib/autoEnrolCompanyApplications.ts
// would load lib/db.ts, which connects to the database in .env.local and runs its start-up schema guards.
interface CompanyOrderLink { live: boolean; companyForm: boolean; flowEnabled: boolean; classReady: boolean }
const companyClassSetupTiming: (link: CompanyOrderLink | null) => string = (() => {
  const src = read('lib/autoEnrolCompanyApplications.ts');
  const start = src.indexOf('export function companyClassSetupTiming(');
  const fn = src.slice(start, src.indexOf('\n}\n', start) + 2).replace(/^export /, '');
  const js = transformSync(fn, { loader: 'ts' }).code;
  return new Function(`${js}; return companyClassSetupTiming;`)();
})();
const link = (over: Partial<CompanyOrderLink> = {}): CompanyOrderLink =>
  ({ live: true, companyForm: true, flowEnabled: true, classReady: false, ...over });

test('a company application with no website order is set up now, as before', () => {
  assert.equal(companyClassSetupTiming(null), 'now');
});

test('a website-order company learner waits until the order flow says the class is ready', () => {
  assert.equal(companyClassSetupTiming(link()), 'after_order_result');
  assert.equal(companyClassSetupTiming(link({ classReady: true })), 'now');
});

test('an order the flow no longer runs does not hold the class back', () => {
  assert.equal(companyClassSetupTiming(link({ live: false })), 'now');
  assert.equal(companyClassSetupTiming(link({ companyForm: false })), 'now');
  assert.equal(companyClassSetupTiming(link({ flowEnabled: false })), 'now');
});

test('processCompanyApplication sets the class up only through the timing rule', () => {
  const src = read('lib/autoEnrolCompanyApplications.ts');
  const body = src.slice(src.indexOf('export async function processCompanyApplication('), src.indexOf('export async function bulkProcessCompanyApplications('));
  // The Google guest and the TMS enrolment (which invites the trainer) are behind the timing.
  assert.doesNotMatch(body, /addCaLearnerToCalendar\(/);
  assert.doesNotMatch(body, /createNativeEnrolment\(/);
  assert.match(body, /row\.order_intake_id \? await companyClassTimingFor\(row\.order_intake_id\) : 'now'/);
  assert.match(body, /if \(timing === 'now'\) \{\s*await setUpCompanyLearnerClass\(/);
  // A failed order read waits rather than settling early.
  assert.match(src, /order link read failed, class set-up waits[\s\S]{0,120}return 'after_order_result'/);
});

test('the deferred set-up is idempotent and keeps dry runs read-only', () => {
  const src = read('lib/autoEnrolCompanyApplications.ts');
  const fn = src.slice(src.indexOf('export async function setUpCompanyOrderClass('), src.indexOf('export async function processCompanyApplication('));
  assert.match(fn, /if \(onClass && calendarAdded\) \{ out\.already\+\+; continue; \}/);
  const dry = fn.indexOf('if (options.dryRun)');
  assert.ok(dry > 0 && dry < fn.indexOf('addCaLearnerToCalendar(') && dry < fn.indexOf('setUpCompanyLearnerClass('));
  // Already enrolled in the TMS: only the Google guest is written, never a second enrolment or invitation.
  assert.match(fn, /if \(onClass\) \{[\s\S]*?addCaLearnerToCalendar\([\s\S]*?\} else \{\s*await setUpCompanyLearnerClass\(/);
});

test('the order flow sets the company class up only after the result email', () => {
  const src = read('lib/orderIntake/orderIntake.ts');
  const company = src.slice(src.indexOf("if (row.form_kind === 'company') {\n    const learners"), src.indexOf('const requests = (await pool.query('));
  const reported = company.indexOf('await reportEnrolmentResult(');
  const settle = company.indexOf('if (settleClassNow(');
  const setUp = company.indexOf('await setUpCompanyLearners(row, report, dryRun)');
  assert.ok(reported > 0 && settle > reported && setUp > settle, 'result email → settleClassNow → company learners on the class');
  assert.match(company, /resultEmailOwed\(decision, reported, dryRun\)\) return stopForBilling\(RESULT_NOT_REPORTED_REASON/);
  // An enrolled company order catches up only with its result reported and no class wait (invoice, SFEC claim).
  assert.match(src, /row\.form_kind === 'company' && await companyResultReported\(row\)\) \{[\s\S]{0,200}classWait = await companyClassWaitFor\(row\);[\s\S]{0,120}else await setUpCompanyLearners/);
  // The result email, then the Enhanced SFEC guide, then the class wait, then the class.
  const guide = company.indexOf('await sendCompanySfecGuide(');
  const wait = company.indexOf('classWait = await companyClassWaitFor(row)');
  assert.ok(reported < guide && guide < wait && wait < settle, 'result → SFEC guide → class wait → class');
  assert.match(src, /decision\.done && decision\.enrolled > 0 && !!row\.enrolment_result_key && decision\.key === row\.enrolment_result_key/);
});
