import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REGISTERED_LEARNER_JOIN_SQL, displayPersonName, nricCertificateName, registeredLearnerEmails } from '../lib/learner/registeredLearner';

test('SSG capitals are put in title case; particles stay lower case', () => {
  assert.equal(displayPersonName('TAN CHENG HUI'), 'Tan Cheng Hui');
  assert.equal(displayPersonName('AFIQ MUDRIKAH BIN ABDUL MALIK'), 'Afiq Mudrikah bin Abdul Malik');
  assert.equal(displayPersonName('RAJ KUMAR S/O MUTHU'), 'Raj Kumar s/o Muthu');
  assert.equal(displayPersonName("O'NEIL MARY-ANNE"), "O'Neil Mary-Anne");
  assert.equal(displayPersonName('  LIM   KIAN CHUAN  '), 'Lim Kian Chuan');
});

test('a mixed-case name is kept as written', () => {
  assert.equal(displayPersonName('Tan Cheng Hui (Jane)'), 'Tan Cheng Hui (Jane)');
  assert.equal(displayPersonName('mukul jain'), 'mukul jain');
  assert.equal(displayPersonName(null), '');
});

test('registered emails: TMS first, SSG added only when different, invalid dropped', () => {
  assert.deepEqual(registeredLearnerEmails('a@x.com', 'A@X.com'), ['a@x.com']);
  assert.deepEqual(registeredLearnerEmails('a@x.com', 'b@work.sg'), ['a@x.com', 'b@work.sg']);
  assert.deepEqual(registeredLearnerEmails(null, 'b@work.sg'), ['b@work.sg']);
  assert.deepEqual(registeredLearnerEmails('not-an-email', ''), []);
});

test('SSG records match by full NRIC, masked NRIC only on first letter + last four', () => {
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /UPPER\(BTRIM\(s\.learner_nric\)\) = UPPER\(me\.nric\)/);
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /RIGHT\(BTRIM\(s\.learner_nric\), 4\)/);
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /personal_data_masked, false\) = false/);
});

// User rule, 2026-12-19: a WSQ, CASL or IBF certificate carries the name as per NRIC, from the
// details the learner gave at enrolment.
test('the NRIC is the enrolment\'s, else the learner profile\'s', () => {
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /NULLIF\(BTRIM\(e\.nric\), ''\),\s+\(SELECT NULLIF\(BTRIM\(lp\.nric\), ''\) FROM learner_profile lp WHERE lp\.user_id = e\.user_id/);
});

test('name order: SSG enrolment by NRIC, then the Personal Form, then SSG by email', () => {
  const order = REGISTERED_LEARNER_JOIN_SQL.match(/COALESCE\(\s+NULLIF\(BTRIM\(ser\.learner_name\)[\s\S]*?\) AS ssg_name/)?.[0] || '';
  const at = (s: string) => order.indexOf(s);
  assert.ok(at('ser.learner_name') >= 0 && at('ser.learner_name') < at('se.trainee_name'));
  assert.ok(at('se.trainee_name') < at('form.trainee_name'));
  assert.ok(at('form.trainee_name') < at('mail.learner_name'));
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /FROM enrolment_detail_request f[\s\S]*?f\.status <> 'dismissed'[\s\S]*?f\.enrollment_uuid = e\.id/);
});

test('an SSG enrolment is matched by email only with no NRIC, and only when one learner has that email', () => {
  const mail = REGISTERED_LEARNER_JOIN_SQL.slice(REGISTERED_LEARNER_JOIN_SQL.lastIndexOf('FROM ssg_enrolment_record s'));
  assert.match(mail, /me\.nric IS NULL/);
  assert.match(mail, /additional_emails/);
  assert.match(mail, /COUNT\(DISTINCT UPPER\(BTRIM\(o\.learner_nric\)\)\)[\s\S]*?\) = 1/);
});

test('every certificate writer uses the rule, the learner\'s own download included', () => {
  for (const file of ['../lib/services/certificateService.ts', '../lib/services/certificateDelivery.ts', '../pages/api/external/auto-create-certificates.ts']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(src, /REGISTERED_LEARNER_JOIN_SQL/, file);
    assert.match(src, /ensureEnrolmentDetailRequestTable\(\)/, file);
  }
});

test('the certificate prints the NRIC name in capitals, exactly as on the NRIC', () => {
  assert.equal(nricCertificateName('TAN CHENG HUI'), 'TAN CHENG HUI');
  assert.equal(nricCertificateName('AFIQ MUDRIKAH BIN ABDUL MALIK'), 'AFIQ MUDRIKAH BIN ABDUL MALIK');
  assert.equal(nricCertificateName('  Raj Kumar s/o   Muthu '), 'RAJ KUMAR S/O MUTHU');
  assert.equal(nricCertificateName(null), '');
  const service = readFileSync('lib/services/certificateService.ts', 'utf8');
  // The NRIC name wins over the name a caller passes in (the email greeting is title case).
  assert.match(service, /nricCertificateName\(data\.registered_name\) \|\| overrideLearnerName \|\| data\.full_name/);
  assert.doesNotMatch(service, /displayPersonName/);
});
