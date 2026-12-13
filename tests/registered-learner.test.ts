import test from 'node:test';
import assert from 'node:assert/strict';
import { REGISTERED_LEARNER_JOIN_SQL, displayPersonName, registeredLearnerEmails } from '../lib/learner/registeredLearner';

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
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /UPPER\(BTRIM\(s\.learner_nric\)\) = UPPER\(BTRIM\(e\.nric\)\)/);
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /RIGHT\(BTRIM\(s\.learner_nric\), 4\)/);
  assert.match(REGISTERED_LEARNER_JOIN_SQL, /personal_data_masked, false\) = false/);
});
