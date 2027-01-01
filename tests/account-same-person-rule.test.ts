import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateGroups, manualMergeRefusal, nricsCompatible, pairMatch, pickKeep, type LearnerAccount,
} from '../lib/account/samePersonRule';

const acc = (userId: string, name: string, email: string, extra: Partial<LearnerAccount> = {}): LearnerAccount =>
  ({ userId, name, emails: [email], nrics: [], ...extra });

// Run 1494051, 2026-12-10: the two cases the user reported.
const danielSsg = acc('j1', 'LEE JUN HAO DANIEL', 'daniel_j_h_lee@example.edu.sg', { nrics: ['S0000001I'], ssgEnrolled: true, recordCount: 9 });
const danielMe = acc('j2', 'LEE JUN HAO, DANIEL', 'daniellee@example.com', { nrics: ['Sxxxx001I'], recordCount: 1 });
const nadiaSsg = acc('e1', 'Nadia Sofea Binte Rahman', 'nadia_sofea_rahman@example.edu.sg', { nrics: ['S0000003H'], ssgEnrolled: true });
const nadiaHot = acc('e2', 'Nadia Rahman', 'sunnyday@example.com');
const others = [
  acc('o1', 'Chan Boon Teck', 'peter_chan@example.edu.sg', { nrics: ['S0000004F'], ssgEnrolled: true }),
  acc('o2', 'Ng Huimin', 'ng_huimin@example.edu.sg', { nrics: ['S0000005D'], ssgEnrolled: true }),
  acc('o3', 'Koh Li Fen', 'susan_koh@example.edu.sg', { nrics: ['S0000006B'], ssgEnrolled: true }),
];

test('the reported duplicates are found and the SSG account is kept', () => {
  const groups = findDuplicateGroups([danielSsg, danielMe, nadiaSsg, nadiaHot, ...others]);
  assert.equal(groups.length, 2);
  const daniel = groups.find(g => g.keep.userId === 'j1');
  const nadia = groups.find(g => g.keep.userId === 'e1');
  assert.deepEqual(daniel?.merge.map(m => [m.account.userId, m.match]), [['j2', 'nric']]);
  assert.deepEqual(nadia?.merge.map(m => [m.account.userId, m.match]), [['e2', 'subset']]);
});

test('kinds of match', () => {
  assert.equal(pairMatch(acc('a', 'LEE JUN HAO, DANIEL', 'x@a.com'), acc('b', 'Daniel Lee Jun Hao', 'y@b.com')), 'name');
  assert.equal(pairMatch(acc('a', 'Marcus Goh', 'marcusgoh11@gmail.com'), acc('b', 'Goh Jia Le Marcus', 'marcusgoh11@gmsil.com')), 'email');
  assert.equal(pairMatch(acc('a', 'Joanna Low', 'joanna_low@example.edu.sh'), acc('b', 'Low Pei Shan Joanna', 'joanna_low@example.edu.sg')), 'email');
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
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['Sxxxx001I'] }), acc('d', '', '', { nrics: ['S0000001I'] })), true);
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['Sxxxx001I'] }), acc('d', '', '', { nrics: ['S0000002J'] })), false);
  // A self-registration placeholder is not an NRIC.
  assert.equal(nricsCompatible(acc('c', '', '', { nrics: ['_uid_123'] }), acc('d', '', '', { nrics: ['S0000002J'] })), true);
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
  assert.equal(pickKeep([danielMe, danielSsg]).userId, 'j1');
  const old = acc('old', 'A B', 'a@x.com', { createdAt: '2025-01-01' });
  const recent = acc('new', 'A B', 'b@x.com', { createdAt: '2026-01-01' });
  assert.equal(pickKeep([recent, old]).userId, 'old');
  assert.equal(pickKeep([old, { ...recent, recordCount: 3 }]).userId, 'new');
});

test('manual merge: refused for different people, allowed for a shared name or email', () => {
  assert.equal(manualMergeRefusal([danielSsg, danielMe]), null);
  assert.equal(manualMergeRefusal([acc('a', 'Danyel Lee Jun Hao', 'j@x.com'), acc('b', 'Daniel Lee Jun Hao', 'k@y.com')]), null);
  assert.equal(manualMergeRefusal([acc('a', 'Nadia', 'a@x.com'), acc('b', 'Nadia Sofea', 'b@y.com')]), null);
  // One shared surname is not enough.
  assert.match(manualMergeRefusal([acc('a', 'Tan Wei Ming', 'a@x.com'), acc('b', 'Tan Mei Ling', 'b@y.com')]) || '', /do not look like the same learner/);
  assert.match(manualMergeRefusal([others[0], others[1]]) || '', /different NRICs/);
  assert.match(manualMergeRefusal([acc('a', 'Nadia', 'a@x.com'), acc('b', 'Ramesh Kumar', 'b@y.com')]) || '', /do not look like the same learner/);
});

test('a returning learner with a masked profile NRIC is the same person, not another learner', async () => {
  const { nricClashes } = await import('../lib/account/samePersonRule');
  const { isMaskedValue } = await import('../lib/security/piiMaskRule');
  for (const masked of ['****567D', 'Sxxxx567D', 'SXXXX567D', 'xxxxx567D']) {
    assert.equal(nricClashes(masked, 'S1234567D'), false, masked);
    assert.equal(nricClashes(masked, 'S1234568A'), true, masked);
    assert.equal(isMaskedValue(masked), true, masked);
  }
  assert.equal(nricClashes('S1234567D', 'S1234567D'), false);
  assert.equal(nricClashes('S7654567D', 'S1234567D'), true);
  assert.equal(nricClashes(null, 'S1234567D'), false);
  assert.equal(isMaskedValue('S1234567D'), false);
});
