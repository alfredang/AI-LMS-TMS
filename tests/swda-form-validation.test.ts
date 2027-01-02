import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSgPhone, emailValid, learnerDobValid, nricFinValid, nricFitsIdentityType, nricFitsNationality, personNameValid,
  sgMobileValid, uenValid,
} from '../lib/forms/swdaFieldRules';
import { validateEnrolmentDetails } from '../lib/learner/enrolmentDetailRules';
import { companyDocumentsError, supportingDocAllowed, validateCompanySubmission } from '../lib/orderIntake/orderIntakeRule';

// User rule, 2026-12-17: "The SWDA form must have validation for all the entries".

test('NRIC/FIN check letters are verified', () => {
  assert.equal(nricFinValid('S1234567D'), true);
  assert.equal(nricFinValid('S1234567A'), false);
  assert.equal(nricFinValid('T0123456G'), true);
  assert.equal(nricFinValid('F1234567N'), true);
  assert.equal(nricFinValid('G1234567X'), true);
  assert.equal(nricFinValid('G1234567A'), false);
  assert.equal(nricFinValid('M1234567K'), true); // M series: format only
  assert.equal(nricFinValid('12345'), false);
});

test('the NRIC prefix fits the nationality and identity type', () => {
  assert.equal(nricFitsNationality('S1234567D', 'Singapore Citizen'), true);
  assert.equal(nricFitsNationality('F1234567N', 'Singapore PR'), false);
  assert.equal(nricFitsNationality('S1234567D', 'Foreigner'), false);
  assert.equal(nricFitsIdentityType('G1234567X', 'FIN'), true);
  assert.equal(nricFitsIdentityType('G1234567X', 'NRIC'), false);
});

test('UEN, names, phones, emails and dates of birth', () => {
  assert.equal(uenValid('201200696W'), true);
  assert.equal(uenValid('53123456A'), true);
  assert.equal(uenValid('T08LL1234A'), true);
  assert.equal(uenValid('ABCDEFGHI'), false);
  assert.equal(personNameValid('Tan Mei Ling'), true);
  assert.equal(personNameValid("Nur Aisyah d/o Ahmad"), true);
  assert.equal(personNameValid('Tan 123'), false);
  assert.equal(cleanSgPhone('+65 9123 4567'), '91234567');
  assert.equal(sgMobileValid('91234567'), true);
  assert.equal(sgMobileValid('61234567'), false);
  assert.equal(emailValid('a@b.co'), true);
  assert.equal(emailValid('a@b'), false);
  assert.equal(emailValid('a..b@c.com'), false);
  const today = new Date('2026-12-17T00:00:00Z');
  assert.equal(learnerDobValid('1990-02-01', today), true);
  assert.equal(learnerDobValid('2020-02-01', today), false);
  assert.equal(learnerDobValid('1990-02-30', today), false);
});

const personal = {
  traineeName: 'Tan Mei Ling', nric: 'S1234567D', contactNumber: '9123 4567', email: 'mei@example.com',
  dateOfBirth: '1990-02-01', nationality: 'Singapore Citizen', sponsorshipType: 'Individual', usesSfc: 'no',
};

test('the SWDA Personal form checks every entry', () => {
  assert.equal(validateEnrolmentDetails(personal).ok, true);
  const bad = validateEnrolmentDetails({ ...personal, traineeName: 'T4n', nric: 'S1234567A', contactNumber: '6123', email: 'x', dateOfBirth: '' });
  assert.equal(bad.ok, false);
  if (!bad.ok) for (const k of ['traineeName', 'nric', 'contactNumber', 'email', 'dateOfBirth']) assert.ok(bad.errors[k], k);
  const foreigner = validateEnrolmentDetails({ ...personal, nationality: 'Foreigner' });
  assert.equal(foreigner.ok, false);
  if (!foreigner.ok) assert.match(foreigner.errors.nric, /F, G or M/);
});

test('the Company SWDA form needs both declarations and checks each learner', () => {
  const company = {
    companyName: 'Acme Pte Ltd', uen: '201200696W', contactName: 'Jane Lim', contactDesignation: 'HR', contactPhone: '61234567',
    contactEmail: 'jane@acme.com', consentTerms: true, declarationTrue: true, declarationDocuments: true, documentTypes: ['cpf_contribution'], declarationVisible: true, plansSfec: 'yes',
  };
  const learner = {
    fullName: 'Tan Mei Ling', identityType: 'NRIC', idType: 'Singapore Pink Identification Card', nric: 'S1234567D', dateOfBirth: '01-02-1990',
    email: 'mei@example.com', mobile: '91234567', qualification: 'Diploma', fundedBefore: 'No',
  };
  assert.equal(validateCompanySubmission({ ...company, learners: [learner] }).ok, true);
  // The supporting document ticks (user rule, 2026-12-21): the kind of document and the three visible facts.
  const noTicks = validateCompanySubmission({ ...company, documentTypes: ['made-up'], declarationVisible: false, learners: [learner] });
  assert.equal(noTicks.ok, false);
  if (!noTicks.ok) {
    assert.ok(noTicks.errors.documentTypes);
    assert.ok(noTicks.errors.declarationVisible);
  }
  const v = validateCompanySubmission({ ...company, declarationDocuments: false, learners: [learner, { ...learner, nric: 'G1234567X' }] });
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.ok(v.errors.declarationDocuments);
    assert.match(v.errors['learners.1.nric'], /S or T/);
    assert.ok(v.errors['learners.1.email']);
  }
});

// 30 Dec 2026: a hospital group's secure browser blocks every upload ("Uploads Disabled"), so it could not send the form.
test('a company whose network blocks uploads may send the form without a file', () => {
  assert.match(companyDocumentsError(0, undefined) ?? '', /send the documents after this form/);
  assert.match(companyDocumentsError(0, false) ?? '', /Upload at least one/);
  assert.equal(companyDocumentsError(0, true), null);
  assert.equal(companyDocumentsError(1, false), null);
  for (const name of ['a.pdf', 'a.DOCX', 'a.xlsx', 'a.jpg', 'a.jpeg', 'a.png', 'a.webp', 'a.gif', 'a.bmp', 'a.tif', 'a.tiff', 'a.heic', 'a.heif']) {
    assert.equal(supportingDocAllowed(name), true, name); // every format the website's form accepts
  }
  // PDF, DOCX, XLSX and images only (user rule, 2027-01-02).
  for (const name of ['a.exe', 'a.zip', 'a.csv', 'a.doc', 'a.xls', 'a.pptx', 'a.svg', 'a.pdf.html', 'pdf']) assert.equal(supportingDocAllowed(name), name === 'pdf', name);
});
