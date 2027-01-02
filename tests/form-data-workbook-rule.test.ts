import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  formDataFileName, formDataWorkbook, formLearnerCounts, formSummaryHtml, formSummaryRows, pendingLabel,
  type FormLearner, type FormSubmissionSummary,
} from '../lib/orderIntake/formDataWorkbookRule';

const learner = (name: string, state: FormLearner['state'], extra?: FormLearner['extra']): FormLearner =>
  ({ fullName: name, nric: `S${name.length}234567A`, email: `${name.toLowerCase()}@example.com`, state, enrolmentId: state === 'enrolled' ? 'ENR-1' : null, extra });

const company: FormSubmissionSummary = {
  form: 'Company SWDA Form', sponsorship: 'Company-sponsored', courseTitle: 'Python Basics', courseCode: 'TGS-2026000001',
  courseDates: '5 Jan 2027', courseRunId: '1500001', orderNumber: '100000123',
  company: [['Company', 'Acme Pte Ltd'], ['UEN', '201200001A'], ['Contact person', 'Jane Tan']],
  learners: [learner('Alice', 'enrolled'), learner('Bob', 'enrolling'), learner('Carol', 'enrolling'), learner('Dan', 'waiting', [['Document check', 'Not named in any document']])],
};

test('counts: enrolled on TPGateway and pending (enrolling + waiting)', () => {
  const c = formLearnerCounts(company.learners);
  assert.deepEqual(c, { learners: 4, enrolled: 1, pending: 3, enrolling: 2, waiting: 1, refused: 0 });
  assert.equal(pendingLabel(c), '3 (2 being enrolled now, 1 waiting for staff to enrol)');
  assert.equal(pendingLabel(formLearnerCounts([learner('A', 'enrolled')])), '0');
});

test('summary rows carry the company, the number of learners, enrolled and pending', () => {
  const rows = Object.fromEntries(formSummaryRows(company));
  assert.equal(rows['Company'], 'Acme Pte Ltd');
  assert.equal(rows['Number of learners'], '4');
  assert.equal(rows['Enrolled on TPGateway'], '1');
  assert.match(rows['Pending'], /^3 /);
  assert.equal(rows['Refused by TPGateway'], undefined, 'no refused row when nobody was refused');
});

test('the email body summarises and names the attached Excel file, never listing the learners', () => {
  const html = formSummaryHtml(company, 'Enrolment_Form_x.xlsx');
  assert.match(html, /Acme Pte Ltd/);
  assert.match(html, /Enrolled on TPGateway/);
  assert.match(html, /Pending/);
  assert.match(html, /Enrolment_Form_x\.xlsx/);
  assert.doesNotMatch(html, /Alice|S5234567A/, 'learner details go in the Excel file');
});

test('the workbook has a Summary sheet and a Learners sheet with one row per learner', () => {
  const book = XLSX.read(formDataWorkbook(company), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Summary', 'Learners']);
  const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Learners, { header: 1 });
  assert.equal(rows.length, 5);
  const head = rows[0];
  assert.ok(head.includes('TPGateway status') && head.includes('Enrolment ID') && head.includes('Document check'));
  assert.equal(rows[1][head.indexOf('Full name')], 'Alice');
  assert.equal(rows[1][head.indexOf('TPGateway status')], 'Enrolled on TPGateway');
  assert.equal(rows[4][head.indexOf('Document check')], 'Not named in any document');
  const summary = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Summary, { header: 1 });
  assert.ok(summary.some((r) => r[0] === 'Number of learners' && String(r[1]) === '4'));
});

test('file name: run, company and the SGT day, safe for an attachment', () => {
  assert.equal(formDataFileName('1500001', 'Acme Pte. Ltd / SG', new Date('2026-12-19T17:00:00Z')), 'Enrolment_Form_1500001_Acme_Pte_Ltd_SG_2026-12-20.xlsx');
});

test('both form senders attach the Excel file and summarise in the body', () => {
  const root = path.join(__dirname, '..');
  const company = fs.readFileSync(path.join(root, 'lib/orderIntake/companySubmission.ts'), 'utf8');
  const personal = fs.readFileSync(path.join(root, 'lib/orderIntake/orderIntake.ts'), 'utf8');
  for (const src of [company, personal]) {
    assert.match(src, /formSummaryHtml\(/);
    assert.match(src, /formDataWorkbook\(/);
  }
  assert.match(company, /dataFile: \{/);
  assert.match(personal, /dataFile: \{/);
  assert.doesNotMatch(company, /htmlRowTable\(/, 'the company email no longer lists every learner in the body');
});

test('a company form: the form and documents to staff first, then the enrolment, then the result after the grants; SFEC never holds back the enrolment', () => {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'lib/orderIntake/companySubmission.ts'), 'utf8');
  const bulk = fs.readFileSync(path.join(root, 'lib/autoEnrolCompanyApplications.ts'), 'utf8');
  const page = fs.readFileSync(path.join(root, 'pages/company-enrol/[token].tsx'), 'utf8');
  // User flow 2026-12-19: the staff email (form, Excel, documents) goes at submit, BEFORE the release.
  const mail = src.indexOf('await sendStaffFormEmail(');
  const release = src.indexOf('await releaseCompanyLearners(applicationIds, AUTO_DOC_CHECK_VERIFIER)');
  assert.ok(mail > 0 && release > mail, 'staff email → release to enrolment');
  assert.doesNotMatch(src, /afterEnrolment|markOrderResultReported/);
  // The enrolment result (ID and grant, as Excel) goes from the order flow once the grants are in,
  // before the invoice sweep, and puts the learners on the class; the flow runs again after the invoice step to close the order out.
  const flow = bulk.indexOf("await runOrderFlowFor(uniqueIds, 'order enrolment result')");
  assert.ok(flow > bulk.indexOf('Grant materialisation polling') && flow < bulk.indexOf('generateInvoicesForApplications(uniqueIds)'));
  assert.ok(bulk.indexOf("await runOrderFlowFor(uniqueIds, 'order close-out')") > bulk.indexOf('await finaliseAutoEnrolStatus(uniqueIds);'));
  // Released or not depends on the documents and the auto-enrol switch only, never on the SFEC answer.
  assert.match(src, /const willEnrol = !!classRun && coverAll && settings\.autoEnrol && !stopped;/);
  // The form: a switch, Off by default.
  assert.match(page, /plansSfec: false/);
  assert.match(page, /role="switch"/);
});
