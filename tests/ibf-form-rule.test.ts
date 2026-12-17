import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  enrolmentFormName, formRequestKey, ibfCompanyRows, ibfPersonalRows, isIbfCourseType, validateIbfCompany, validateIbfPersonal,
} from '../lib/forms/ibfFormRule';
import {
  DEFAULT_ORDER_EMAIL_TEMPLATES, ORDER_EMAIL_GROUP, ORDER_EMAIL_LABELS, ORDER_EMAIL_REQUIRED_VARIABLE, ORDER_EMAIL_VARIABLES,
} from '../lib/orderIntake/orderIntakeRule';
import { ORDER_EMAIL_KEYS } from '../lib/orderIntake/orderIntakeSettings';

// User rules, 2026-12-17: "There should be IBF form for personal and company similar to the SWDA form for
// personal and company"; "for IBF, also auto enrol the learners for IBF funding after receiving the SWDA IBF info".

test('an IBF course is told apart by its course type', () => {
  assert.equal(isIbfCourseType('IBF'), true);
  assert.equal(isIbfCourseType(' ibf '), true);
  assert.equal(isIbfCourseType('WSQ'), false);
  assert.equal(isIbfCourseType(null), false);
});

test('the forms are named Personal / Company, SWDA or IBF', () => {
  assert.equal(enrolmentFormName('personal', false), 'SWDA Personal Form');
  assert.equal(enrolmentFormName('company', false), 'Company SWDA Form');
  assert.equal(enrolmentFormName('personal', true), 'IBF Personal Form');
  assert.equal(enrolmentFormName('company', true), 'Company IBF Form');
});

test('an IBF class gets the IBF form email, any other class the SWDA form email', () => {
  assert.equal(formRequestKey('personal', false), 'swda_form_request');
  assert.equal(formRequestKey('company', false), 'company_form_request');
  assert.equal(formRequestKey('personal', true), 'ibf_form_request');
  assert.equal(formRequestKey('company', true), 'ibf_company_form_request');
  const flow = readFileSync('lib/orderIntake/orderIntake.ts', 'utf8');
  assert.match(flow, /sendFormRequestEmail\(formRequestKey\(kind, ctx\.ibf\)/);
});

test('the IBF form emails are editable templates with the QR code first, in the order flow', () => {
  for (const key of ['ibf_form_request', 'ibf_company_form_request'] as const) {
    assert.ok(ORDER_EMAIL_KEYS.includes(key), key);
    assert.equal(ORDER_EMAIL_GROUP[key], 'order');
    assert.ok(ORDER_EMAIL_LABELS[key].title.startsWith('IBF'));
    assert.equal(ORDER_EMAIL_REQUIRED_VARIABLE[key]?.name, 'FORM_LINK');
    const body = DEFAULT_ORDER_EMAIL_TEMPLATES[key].body;
    assert.match(body, /IBF-STS/);
    assert.ok(body.indexOf('{FORM_QR}') > 0 && body.indexOf('{FORM_QR}') < body.indexOf('{FORM_LINK}'), key);
    for (const used of `${body} ${DEFAULT_ORDER_EMAIL_TEMPLATES[key].subject}`.match(/\{[A-Z_]+\}/g) || []) {
      assert.ok(ORDER_EMAIL_VARIABLES[key].includes(used.slice(1, -1)), `${key}: ${used}`);
    }
  }
});

test('the IBF Personal Form asks where the learner is based, who they work for and their job title', () => {
  const ok = validateIbfPersonal({ ibfBasedInSingapore: 'yes', ibfEmployerType: 'Financial institution regulated by MAS', ibfJobTitle: ' Analyst ', ibfDeclaration: true });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.data, { basedInSingapore: true, employerType: 'Financial institution regulated by MAS', jobTitle: 'Analyst', declaration: true });

  const notEmployed = validateIbfPersonal({ ibfBasedInSingapore: 'no', ibfEmployerType: 'Not employed', ibfJobTitle: 'ignored', ibfDeclaration: 'on' });
  assert.ok(notEmployed.ok);
  if (notEmployed.ok) assert.equal(notEmployed.data.jobTitle, '');

  const bad = validateIbfPersonal({ ibfEmployerType: 'Other organisation' });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(Object.keys(bad.errors).sort(), ['ibfBasedInSingapore', 'ibfDeclaration', 'ibfJobTitle']);
});

test('the IBF Company Form asks the kind of company; "Not employed" is not a company', () => {
  assert.ok(validateIbfCompany({ ibfCompanyType: 'Other organisation', ibfDeclaration: true }).ok);
  const bad = validateIbfCompany({ ibfCompanyType: 'Not employed', ibfDeclaration: false });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(Object.keys(bad.errors).sort(), ['ibfCompanyType', 'ibfDeclaration']);
});

test('the IBF-STS answers are facts for staff, never a reason to refuse an enrolment', () => {
  assert.deepEqual(ibfPersonalRows(null), []);
  assert.equal(ibfPersonalRows({ basedInSingapore: false, employerType: 'Not employed', jobTitle: '', declaration: true })[0][1], 'No');
  assert.deepEqual(ibfCompanyRows({ companyType: 'Other organisation', declaration: true })[0], ['IBF-STS: company type', 'Other organisation']);
  // The submit paths store the answers and carry on to the same auto-enrolment as the SWDA forms.
  const personal = readFileSync('pages/api/public/enrolment-request.ts', 'utf8');
  assert.match(personal, /validateIbfPersonal/);
  assert.match(personal, /ibf_info/);
  const company = readFileSync('pages/api/public/company-enrolment.ts', 'utf8');
  assert.match(company, /validateIbfCompany/);
  const submission = readFileSync('lib/orderIntake/companySubmission.ts', 'utf8');
  assert.match(submission, /ibfCompanyRows/);
  assert.match(submission, /releaseCompanyLearners/);
  assert.match(readFileSync('lib/orderIntake/orderIntake.ts', 'utf8'), /ibfPersonalRows\(request\.ibf_info\)/);
});
