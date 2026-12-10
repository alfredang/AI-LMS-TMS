import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateGroups, manualMergeRefusal, nricsCompatible, pairMatch, pickKeep, type LearnerAccount,
} from '../lib/account/samePersonRule';

const acc = (userId: string, name: string, email: string, extra: Partial<LearnerAccount> = {}): LearnerAccount =>
  ({ userId, name, emails: [email], nrics: [], ...extra });

// Run 1494051, 2026-12-10: the two cases the user reported.
const jimmySsg = acc('j1', 'TAN CHOON KIAN JIMMY', 'jimmy_c_k_tan@ite.edu.sg', { nrics: ['S7336907Z'], ssgEnrolled: true, recordCount: 9 });
const jimmyMe = acc('j2', 'TAN CHOON KIAN, JIMMY', 'jimmytan@me.com', { nrics: ['Sxxxx907Z'], recordCount: 1 });
const ellyaSsg = acc('e1', 'Ellya Hafsah Binte Abdullah', 'ellya_hafsah_abdullah@ite.edu.sg', { nrics: ['S8213144B'], ssgEnrolled: true });
const ellyaHot = acc('e2', 'Ellya Abdullah', 'classyposhrock@hotmail.com');
const others = [
  acc('o1', 'Chan Kam Soon', 'kenny_chan@ite.edu.sg', { nrics: ['S8227564I'], ssgEnrolled: true }),
  acc('o2', 'Tan Lijuan', 'tan_lijuan@ite.edu.sg', { nrics: ['S8216938E'], ssgEnrolled: true }),
  acc('o3', 'Tan Soo Ping', 'angela_tan@ite.edu.sg', { nrics: ['S7602321B'], ssgEnrolled: true }),
];

test('the reported duplicates are found and the SSG account is kept', () => {
  const groups = findDuplicateGroups([jimmySsg, jimmyMe, ellyaSsg, ellyaHot, ...others]);
  assert.equal(groups.length, 2);
  const jimmy = groups.find(g => g.keep.userId === 'j1');
  const ellya = groups.find(g => g.keep.userId === 'e1');
  assert.deepEqual(jimmy?.merge.map(m => [m.account.userId, m.match]), [['j2', 'nric']]);
  assert.deepEqual(ellya?.merge.map(m => [m.account.userId, m.match]), [['e2', 'subset']]);
});

test('kinds of match', () => {
  assert.equal(pairMatch(acc('a', 'TAN CHOON KIAN, JIMMY', 'x@a.com'), acc('b', 'Jimmy Tan Choon Kian', 'y@b.com')), 'name');
  assert.equal(pairMatch(acc('a', 'Kelvin Wee', 'kelvinwee11@gmail.com'), acc('b', 'Wee Chu En Kelvin', 'kelvinwee11@gmsil.com')), 'email');
  assert.equal(pairMatch(acc('a', 'Terrez Tam', 'terrez_tam@ite.edu.sh'), acc('b', 'Tam Lai Han Terrez', 'terrez_tam@ite.edu.sg')), 'email');
  assert.equal(pairMatch(acc('a', 'Tan Wei', 'a@x.com'), acc('b', 'Lim Mei Ling', 'b@y.com')), null);
  // An email match alone, with no name in common, is not enough.
  assert.equal(pairMatch(acc('a', 'Admin Office', 'training@abc.com'), acc('b', 'Lim Mei Ling', 'training@xyz.com')), null);
});

test('different full NRICs are never the same person', () => {
  const a = acc('a', 'Tan Wei Ming', 'twm@gmail.com', { nrics: ['S1234567A'] });
  const b = acc('b', 'Tan Wei Ming', 'twm@gmail.com', { nrics: ['S7654321B'] });
  assert.equal(nricsCompatible(a, b), false);
  assert.equal(pairMatch(a, b), null);
  assert.deepEqual(findDuplicateGroups([a, b]), []);
  // A masked NRIC matches on its last 4 characters only.
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['Sxxxx907Z'] }), acc('d', '', '', { nrics: ['S7336907Z'] })), true);
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['Sxxxx907Z'] }), acc('d', '', '', { nrics: ['S7336908Z'] })), false);
  // A self-registration placeholder is not an NRIC.
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['_uid_123'] }), acc('d', '', '', { nrics: ['S7336908Z'] })), true);
});

test('a short name that fits two learners in the class is left alone', () => {
  const short = acc('s', 'Tan Wei', 'tanwei@gmail.com');
  const a = acc('a', 'Tan Wei Ming', 'a@ite.edu.sg', { ssgEnrolled: true, nrics: ['S1111111A'] });
  const b = acc('b', 'Tan Wei Jie', 'b@ite.edu.sg', { ssgEnrolled: true, nrics: ['S2222222B'] });
  assert.deepEqual(findDuplicateGroups([short, a, b]), []);
  assert.equal(findDuplicateGroups([short, a]).length, 1);
});

test('two SSG enrolments are merged only when both NRICs are known and agree', () => {
  const a = acc('a', 'Lim Mei Ling', 'mei@a.com', { ssgEnrolled: true });
  const b = acc('b', 'LIM MEI LING', 'mei@b.com', { ssgEnrolled: true });
  assert.deepEqual(findDuplicateGroups([a, b]), []);
  const c = { ...a, nrics: ['S1234567A'] }, d = { ...b, nrics: ['S1234567A'] };
  assert.equal(findDuplicateGroups([c, d]).length, 1);
});

test('the account kept: SSG, then full NRIC, then records, then the older one', () => {
  assert.equal(pickKeep([jimmyMe, jimmySsg]).userId, 'j1');
  const old = acc('old', 'A B', 'a@x.com', { createdAt: '2025-01-01' });
  const recent = acc('new', 'A B', 'b@x.com', { createdAt: '2026-01-01' });
  assert.equal(pickKeep([recent, old]).userId, 'old');
  assert.equal(pickKeep([old, { ...recent, recordCount: 3 }]).userId, 'new');
});

test('manual merge: refused for different people, allowed for a shared name or email', () => {
  assert.equal(manualMergeRefusal([jimmySsg, jimmyMe]), null);
  assert.equal(manualMergeRefusal([acc('a', 'Jimy Tan Choon Kian', 'j@x.com'), acc('b', 'Jimmy Tan Choon Kian', 'k@y.com')]), null);
  assert.equal(manualMergeRefusal([acc('a', 'Ellya', 'a@x.com'), acc('b', 'Ellya Hafsah', 'b@y.com')]), null);
  // One shared surname is not enough.
  assert.match(manualMergeRefusal([acc('a', 'Tan Wei Ming', 'a@x.com'), acc('b', 'Tan Mei Ling', 'b@y.com')]) || '', /do not look like the same learner/);
  assert.match(manualMergeRefusal([others[0], others[1]]) || '', /different NRICs/);
  assert.match(manualMergeRefusal([acc('a', 'Ellya', 'a@x.com'), acc('b', 'Ramesh Kumar', 'b@y.com')]) || '', /do not look like the same learner/);
});
