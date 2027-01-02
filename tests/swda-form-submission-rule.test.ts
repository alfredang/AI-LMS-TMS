import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SWDA_FORM_SOURCE, swdaCompanyHeldReason, swdaFormCourse, swdaFormItemId, swdaFormOrderSponsorships, swdaFormReference, swdaPersonalPayload,
} from '../lib/orderIntake/swdaFormSubmissionRule';
import { SOP_SIDEBAR_ITEMS } from '../lib/sop/sopSidebarItems';
import { SOP_EMAILS } from '../lib/sop/sopEmailRule';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';

// User request, 2026-12-21: the website's SWDA Personal Form and SWDA Company Form are sent to the TMS and
// run as a website order (Finance → SWDA Personal / Company Form Submission).

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

test('the course of a form: a funded course code, a real start date, an optional order number', () => {
  const ok = swdaFormCourse({ courseCode: ' tgs-2026066894 ', courseTitle: 'A course', startDate: '2027-01-11', orderNumber: '100012345' });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.data.courseCode, 'TGS-2026066894');
    assert.equal(ok.data.startDate, '2027-01-11');
    assert.equal(ok.data.orderNumber, '100012345');
  }
  const nonWsq = swdaFormCourse({ courseCode: 'C138', startDate: '2027-01-11' });
  assert.ok(!nonWsq.ok && nonWsq.errors.courseCode, 'a non-WSQ course never comes to the TMS');
  const noDate = swdaFormCourse({ courseCode: 'TGS-2026066894', startDate: 'soon' });
  assert.ok(!noDate.ok && noDate.errors.startDate);
  const badOrder = swdaFormCourse({ courseCode: 'TGS-2026066894', startDate: '2027-01-11', orderNumber: 'a b' });
  assert.ok(!badOrder.ok && badOrder.errors.orderNumber);
});

test('a form with no website order gets its own order row: the same person and class is the same row', () => {
  const a = swdaFormItemId('personal', 'TGS-2026066894', '2027-01-11', 'S1234567D');
  assert.equal(a, swdaFormItemId('personal', 'tgs-2026066894', '2027-01-11', ' s1234567d '));
  assert.notEqual(a, swdaFormItemId('personal', 'TGS-2026066894', '2027-02-08', 'S1234567D'));
  assert.notEqual(a, swdaFormItemId('company', 'TGS-2026066894', '2027-01-11', 'S1234567D'));
  assert.ok(Number.isSafeInteger(a) && a > 0);
  assert.match(swdaFormReference(a), /^FORM-\d{6}$/);
  assert.equal(SWDA_FORM_SOURCE, 'swda-form');
  // Rows of this source are never reported back to the storefront as one of its orders.
  assert.doesNotMatch(read('lib/orderIntake/swdaFormSubmission.ts'), /source = 'ai-mms'[^`]*INSERT/);
});

test('a form continues a website order only of the same sponsorship', () => {
  assert.deepEqual(swdaFormOrderSponsorships('company'), ['company']);
  assert.deepEqual(swdaFormOrderSponsorships('personal'), ['self', 'unknown']);
});

test('the personal payload is shaped as the website receipt, so the order flow reads it', () => {
  const course = { courseCode: 'TGS-2026066894', courseTitle: 'A course', startDate: '2027-01-11', orderNumber: '' };
  const p: any = swdaPersonalPayload(course, {
    traineeName: 'Tan Ah Kow', nric: 'S1234567D', dateOfBirth: '1990-01-02', nationality: 'Singapore Citizen',
    email: 'a@example.com', contactNumber: '91234567', sponsorshipType: 'Individual', usesSfc: true,
  } as any);
  assert.equal(p.swdaForm, 'personal');
  assert.equal(p.learner.nric, 'S1234567D');
  assert.equal(p.learner.usesSfc, true);
});

test('a company form with no class says who and how many, for staff', () => {
  const why = swdaCompanyHeldReason('Acme Pte Ltd', 3, 'The class is not in the LMS yet.');
  assert.match(why, /Acme Pte Ltd/);
  assert.match(why, /3 learners/);
});

test('the endpoint is service-key only and takes the three kinds', () => {
  const src = read('pages/api/external/swda-form-submission.ts');
  assert.match(src, /export default withServiceAuth\(handler\)/);
  for (const kind of ['personal', 'company', 'claim']) assert.ok(src.includes(`'${kind}'`), kind);
});

// User requests: the Personal Form flow is first under Finance (2026-12-21); the Company Form flow sits under
// Enrollment & Grant (2027-01-02). There is no WSQ Processes category in the TMS (the storefront keeps one).
test('each flow is in its category, with a status entry, its emails and its chart', () => {
  assert.equal(SOP_SIDEBAR_ITEMS.finance[0].id, 'swda-personal-form');
  assert.ok(SOP_SIDEBAR_ITEMS.admin.some((i) => i.id === 'swda-company-form'));
  assert.ok(!SOP_SIDEBAR_ITEMS.finance.some((i) => i.id === 'swda-company-form'));
  assert.ok(!('wsq' in SOP_SIDEBAR_ITEMS), 'no WSQ Processes category');
  const view = read('components/training-provider/WorkflowGuidesView.tsx').replace(/\r\n/g, '\n');
  for (const id of ['swda-personal-form', 'swda-company-form']) {
    // The website calls both; the company form's jobs keep the companies' document folders open and email what is added to them.
    assert.deepEqual(SOP_FLOW_JOBS[id], id === 'swda-company-form' ? ['check_company_docs_folders', 'email_company_folder_documents'] : [], id);
    const names = SOP_EMAILS[id].map((e) => e.name);
    assert.ok(names.includes('Form not taken by the TMS (to staff)'), id);
    assert.ok(names.includes('Order needs attention alert (escalation to Operations)'), id);
    assert.ok(!names.some((n) => /form to the (learner|company)$/i.test(n)), `${id}: no form request email, the form is already in`);
    const category = id === 'swda-company-form' ? 'admin' : 'finance';
    assert.ok(view.includes(`    id: '${id}',\n    category: '${category}',`), `${id} is under ${category}`);
  }
  assert.ok(SOP_EMAILS['swda-personal-form'].some((e) => e.name === 'Invoice to the learner (website order)'));
  assert.ok(SOP_EMAILS['swda-company-form'].some((e) => e.name === 'Invoice to the company'));
});

test('the Company Form chart draws every automatic document check the staff email reports (2027-01-02)', async () => {
  const { checkSupportingDocuments, docCheckLines } = await import('../lib/orderIntake/supportingDocCheckRule');
  const { SWDA_COMPANY_FORM_PHASES } = await import('../components/training-provider/sharedSubflowPhases');
  const node: any = SWDA_COMPANY_FORM_PHASES.flatMap((p) => p.nodes).find((n: any) => n.id === 'sc-check');
  const drawn = node.lines.join(' ').toLowerCase();
  const result = checkSupportingDocuments({
    learners: [{ fullName: 'Tan Mei Ling', nric: 'S1234567D' }], company: { name: 'Example Foods' },
    docs: [{ name: 'cpf.pdf', text: 'EXAMPLE FOODS TAN MEI LING S1234567D' }], declarationTrue: true, declarationDocuments: true,
  });
  const lines = docCheckLines(result);
  assert.equal(lines.length, 6);
  for (const word of ['documents received', 'declarations ticked', 'the system could read', 'every learner named', 'visible', 'company name visible']) assert.ok(drawn.includes(word), word);
});
