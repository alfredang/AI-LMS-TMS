import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HELD_ASR_PREFIX, NO_TEMPLATE_REASON, asrEmailClassSql, heldAsrReason, lateSignedAsrSql, summaryTemplateUrl, templateAlertEmail, templateUrlToSave,
} from '../lib/assessment/summaryRecordTemplateRule';
import { assessorEmailSubject } from '../lib/assessment/summaryRecordEmailRule';
import { asrClassFacts, asrJobSteps, type AsrClassRow } from '../lib/assessment/asrExecutionRule';
import { executionStatus, settleSteps } from '../lib/sop/workflowExecutionRule';
import { EMAIL_TEAM_CC } from '../lib/staffTeams/staffTeamRule';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';

const DOC = 'https://docs.google.com/document/d/1MdDOGpLXCWg13hHZEcGiUr_lYEzejC8B/edit';
const src = (p: string) => readFileSync(p, 'utf8');

test('only a link to a Drive file is an ASR template (2026-12-30: "N/A" was taken for one)', () => {
  for (const no of ['N/A', '', ' ', null, undefined, '-', 'https://example.com/x', 'https://drive.google.com/drive/folders/1vH_bLcx9f_f1cF8GDb4kVQk']) {
    assert.equal(summaryTemplateUrl(no), null, String(no));
  }
  assert.equal(summaryTemplateUrl(` ${DOC} `), DOC);
  assert.ok(summaryTemplateUrl('https://drive.google.com/file/d/1MdDOGpLXCWg13hHZEcGiUr/view'));
  assert.ok(summaryTemplateUrl('https://drive.google.com/open?id=1MdDOGpLXCWg13hHZEcGiUr'));
  assert.equal(templateUrlToSave('N/A'), null);
  assert.equal(templateUrlToSave(DOC), DOC);
});

test('a class whose records could not be made is held and tried again, never passed over', () => {
  assert.equal(heldAsrReason(['a', 'a', ' b ']), `${HELD_ASR_PREFIX}a; b`);
  assert.ok(heldAsrReason([]).length > HELD_ASR_PREFIX.length);
  assert.match(asrEmailClassSql('cr'), /cr\.end_date = [\s\S]*OR[\s\S]*emailed_at IS NULL/);
  const job = src('pages/api/external/auto-send-asr-to-assessor.ts');
  for (const used of ['asrEmailClassSql', 'rebuildMissingSummaryRecords', 'checkSummaryRecordTemplates', 'asrJobSteps']) assert.ok(job.includes(`${used}(`), used);
  for (const file of ['lib/assessment/summaryRecord.ts', 'pages/api/trainer/class-students.ts', 'components/trainer/AssessmentSummarySection.tsx']) {
    assert.ok(src(file).includes('summaryTemplateUrl('), file);
  }
});

test('a record signed after the class email is emailed at the next 7 PM run (2026-12-30: run 1572631)', () => {
  assert.ok(asrEmailClassSql('cr').includes(lateSignedAsrSql('cr')));
  assert.match(lateSignedAsrSql('cr'), /INTERVAL '14 days'/);
  assert.match(lateSignedAsrSql('cr'), /COALESCE\(sent\.emailed_at, \(cr\.end_date::date \+ TIME '19:00'\) AT TIME ZONE 'Asia\/Singapore'\)/);
  assert.ok(src('pages/api/external/auto-send-asr-to-assessor.ts').includes("OR ${lateSignedAsrSql('cr')}"), 'an emailed class signed later is sent again');
  const waiting = run({ ended: true, email_due_passed: true, late_email_due: true });
  assert.equal(waiting.s[4].status, 'processing');
  assert.match(waiting.s[4].detail!, /sent at the next 7 PM run/);
  assert.equal(run({ emailed_at: '2026-12-30T11:00:00Z', late_email_due: true }).s[4].status, 'processing');
  const input = { courseTitle: 'Course', runCode: '1', noTrainer: false };
  assert.match(assessorEmailSubject('TIA', { ...input, updated: true }), /^\[TIA\] Updated: Assessment Summary Records/);
  assert.doesNotMatch(assessorEmailSubject('TIA', input), /Updated/);
});

const row = (o: Partial<AsrClassRow>): AsrClassRow => ({
  learners: [], reminded_at: null, template: DOC, records: 5, learner_signed: 5, trainer_signed: 5, last_signed_at: '2026-12-30T08:00:00Z', missing: 0, missing_names: null, errors: null,
  last_made_at: '2026-12-30T08:01:00Z', ended: false, email_due_passed: false, emailed_at: null, email_error: null, ...o,
});
const NOW = new Date('2026-12-30T10:00:00Z');
const run = (o: Partial<AsrClassRow>, now = NOW) => { const s = settleSteps(asrClassFacts(row(o), now)); return { s, status: executionStatus(s) }; };

test('the Execution tab flags a class whose signed records were not made, with who and why', () => {
  const bad = run({ template: 'N/A', missing: 5, missing_names: 'Learner One, Learner Two' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.s[3].status, 'failed');
  assert.match(bad.s[3].detail!, /5 of 5 not made \(Learner One, Learner Two\)/);
  assert.ok(bad.s[3].detail!.includes(NO_TEMPLATE_REASON));
  assert.match(run({ missing: 1, errors: 'Drive quota' }).s[3].detail!, /Drive quota/);
  // Somebody signed a moment ago: the PDF is being made, not missing.
  assert.equal(run({ missing: 1 }, new Date('2026-12-30T08:02:00Z')).status, 'processing');
});

test('a class that is signed, made and emailed is Completed; a failed email is Failed', () => {
  assert.equal(run({}).status, 'processing');
  assert.equal(run({ emailed_at: '2026-12-30T11:00:00Z' }).status, 'completed');
  assert.equal(run({ email_error: 'Gmail refused' }).status, 'failed');
  assert.equal(run({ ended: true, email_due_passed: true }).status, 'completed');
  const held = run({ missing: 5, email_error: `${HELD_ASR_PREFIX}x` });
  assert.deepEqual(held.s.map((x) => x.status), ['completed', 'completed', 'skipped', 'failed', 'waiting']);
});

test('each problem of the 7 PM run is on the step it belongs to', () => {
  const ok = asrJobSteps({ classes: 2, notMade: [], madeRecords: 6, emailed: 2, emailErrors: [], rebuilt: { classes: 0, regenerated: 0, errors: [] }, templates: { courses: 59, problems: [], unchecked: [] } });
  assert.equal(executionStatus(ok), 'completed');
  const problem = { courseId: 'x', courseCode: 'TGS-1', courseTitle: 'Course', reason: NO_TEMPLATE_REASON, classes: [{ runCode: '1386046', startDate: '2027-01-09' }] };
  const bad = asrJobSteps({ classes: 1, notMade: [], madeRecords: 1, emailed: 1, emailErrors: [], templates: { courses: 59, problems: [problem] } });
  assert.deepEqual(bad.filter((s) => s.status === 'failed').map((s) => s.name), ['Check the templates of classes in the next 14 days']);
  assert.match(bad.at(-1)!.detail!, /run 1386046 from 2027-01-09/);
});

test('staff get one alert, Cc the Operations team, listed with the workflow emails and drawn on the chart', () => {
  const mail = templateAlertEmail('TIA', [{ courseId: 'x', courseCode: 'TGS-1', courseTitle: 'A <b>', reason: NO_TEMPLATE_REASON, classes: [{ runCode: '1', startDate: '2027-01-09' }] }], []);
  assert.match(mail.subject, /1 item to fix/);
  assert.ok(mail.html.includes('A &lt;b&gt;') && !mail.html.includes('A <b>'));
  assert.deepEqual(EMAIL_TEAM_CC.asr_template_alert, ['operations']);
  assert.ok(SOP_EMAILS['lesson-delivery'].some((e) => /cannot be made/.test(e.name)));
  const chart = src('components/training-provider/TrainingDeliveryFlowChart.tsx');
  for (const id of ['a-asr-template', 'a-asr-make', 'a-asr-made']) assert.ok(chart.includes(`id: '${id}'`), id);
  assert.match(src('lib/sop/workflowExecutions.ts'), /'lesson-delivery': \[summaryRecords\]/);
});

test('a missing template never blocks signing: the signature is saved and the PDF made later', () => {
  const page = src('components/trainer/AssessmentSummarySection.tsx');
  assert.equal((page.match(/disabled=\{[^}]*noTemplate/g) || []).length, 1, 'only Generate PDFs needs the template');
});
