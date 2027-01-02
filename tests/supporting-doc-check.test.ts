import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSupportingDocuments, docCheckHtml, docCheckLines, docCheckNextStep, documentNamesCompany, documentNamesLearner, documentsCoverEveryLearner } from '../lib/orderIntake/supportingDocCheckRule';

// User rule, 2026-12-17: the system checks the company's supporting documents and declaration.

const learners = [{ fullName: 'Tan Mei Ling', nric: 'S1234567D' }, { fullName: 'Lim Ah Kow', nric: 'T0123456G' }];

test('a learner is found by full NRIC, by every name word, or by the masked NRIC with a name word', () => {
  assert.equal(documentNamesLearner('CPF statement S1234567D', learners[0]), true);
  assert.equal(documentNamesLearner('Employee: LIM, AH KOW', learners[1]), true);
  assert.equal(documentNamesLearner('SXXXX456G Lim', learners[1]), true);
  assert.equal(documentNamesLearner('Lim Mei', learners[0]), false);
});

test('complete only when every learner is named and both declarations are ticked', () => {
  const docs = [{ name: 'cpf.pdf', text: 'TAN MEI LING S1234567D\nLIM AH KOW TXXXX456G' }];
  const ok = checkSupportingDocuments({ learners, docs, declarationTrue: true, declarationDocuments: true });
  assert.equal(ok.status, 'complete');
  const missing = checkSupportingDocuments({ learners, docs: [{ name: 'cpf.pdf', text: 'TAN MEI LING' }], declarationTrue: true, declarationDocuments: true });
  assert.equal(missing.status, 'check');
  assert.equal(missing.learners[1].status, 'not_named');
  const scan = checkSupportingDocuments({ learners, docs: [{ name: 'scan.jpg', text: null }], declarationTrue: true, declarationDocuments: true });
  assert.equal(scan.status, 'check');
  assert.deepEqual(scan.learners.map((l) => l.status), ['unreadable', 'unreadable']);
  assert.equal(checkSupportingDocuments({ learners, docs, declarationTrue: true, declarationDocuments: false }).status, 'incomplete');
  assert.match(docCheckHtml(missing), /NOT found/);
  assert.doesNotMatch(docCheckHtml(missing), /S1234567D/);
});

test('the company is enrolled at once only when the documents cover every learner (user rule, 2026-12-17)', () => {
  const check = (docs: Array<{ name: string; text: string | null; learnerNric?: string }>, declarations = true) =>
    documentsCoverEveryLearner(checkSupportingDocuments({ learners, docs, declarationTrue: true, declarationDocuments: declarations }));
  // Every learner named in a readable document.
  assert.equal(check([{ name: 'cpf.pdf', text: 'TAN MEI LING S1234567D\nLIM AH KOW TXXXX456G' }]), true);
  // A scan received for the company covers everyone; Finance checks it against the result.
  assert.equal(check([{ name: 'scan.jpg', text: null }]), true);
  // One learner named, the other with their own scan.
  assert.equal(check([{ name: 'cpf.pdf', text: 'TAN MEI LING' }, { name: 'lim.jpg', text: null, learnerNric: 'T0123456G' }]), true);
  // A readable document that never names a learner: that learner waits for staff.
  assert.equal(check([{ name: 'cpf.pdf', text: 'TAN MEI LING' }]), false);
  // A scan attached to the other learner does not cover this one.
  assert.equal(check([{ name: 'cpf.pdf', text: 'TAN MEI LING' }, { name: 'tan.jpg', text: null, learnerNric: 'S1234567D' }]), false);
  // No documents, or a declaration not ticked.
  assert.equal(check([]), false);
  assert.equal(check([{ name: 'cpf.pdf', text: 'TAN MEI LING S1234567D LIM AH KOW' }], false), false);
});

test('documents that come by email: nobody is enrolled before staff check them', () => {
  const none = checkSupportingDocuments({ learners, docs: [], declarationTrue: true, declarationDocuments: true });
  assert.equal(none.status, 'incomplete');
  assert.equal(documentsCoverEveryLearner(none), false);
});

// User request, 2027-01-02: the staff email opens with a summary of the supporting document check.
const marks = (r: ReturnType<typeof checkSupportingDocuments>) => Object.fromEntries(docCheckLines(r).map((l) => [l.label, l.mark]));
const run = (docs: Array<{ name: string; text: string | null; learnerNric?: string }>) => checkSupportingDocuments({
  learners, docs, company: { name: 'Example Foods Pte. Ltd.', uen: '201912345K' }, declarationTrue: true, declarationDocuments: true });

test('the company is seen by its UEN or its name without "Pte Ltd"', () => {
  assert.equal(documentNamesCompany('Employer: EXAMPLE FOODS PRIVATE LIMITED', { name: 'Example Foods Pte. Ltd.' }), true);
  assert.equal(documentNamesCompany('UEN 201912345K', { name: 'Something Else', uen: '201912345K' }), true);
  assert.equal(documentNamesCompany('Example Bakery', { name: 'Example Foods Pte Ltd', uen: '201912345K' }), false);
  assert.equal(documentNamesCompany('any text', { name: 'Pte Ltd' }), false);
});

test('a full set passes every check', () => {
  const ok = run([{ name: 'cpf.pdf', text: 'EXAMPLE FOODS PTE LTD\nTAN MEI LING S1234567D\nLIM AH KOW TXXXX456G' }]);
  assert.deepEqual([...new Set(docCheckLines(ok).map((l) => l.mark))], ['pass']);
  assert.match(docCheckNextStep(ok), /checks passed/);
});

test('the summary names what is missing, unread or not seen, and the next step', () => {
  const r = run([{ name: 'S1234567D_payslip.pdf', text: 'TAN MEI LING' }]);
  assert.equal(marks(r)['Every learner named'], 'fail');
  assert.equal(marks(r)['Company name visible'], 'check');
  assert.equal(marks(r)['Last 4 characters of NRIC / FIN visible'], 'check');
  const html = docCheckHtml(r);
  assert.match(html, /not found: Lim Ah Kow/);
  assert.match(html, /Ask the company for a document/);
  assert.match(html, /\*{4}567D_payslip\.pdf/);
  assert.doesNotMatch(html, /S1234567D|T0123456G/);
  const scan = run([{ name: 'scan.jpg', text: null }]);
  assert.equal(marks(scan)['Files the system could read'], 'check');
  assert.match(docCheckNextStep(scan), /by eye/);
  assert.match(docCheckNextStep(run([])), /No document to check yet/);
});

test('a company name not seen is for staff to check: it never holds back an enrolment', () => {
  const r = run([{ name: 'cpf.pdf', text: 'TAN MEI LING S1234567D LIM AH KOW TXXXX456G' }]);
  assert.equal(marks(r)['Company name visible'], 'check');
  assert.equal(r.status, 'complete');
  assert.equal(documentsCoverEveryLearner(r), true);
});

test('a form checked before this summary still renders', () => {
  const { docs, ...old } = run([{ name: 'cpf.pdf', text: 'TAN MEI LING' }]);
  assert.match(docCheckHtml(old), /Supporting document check/);
});
