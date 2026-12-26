import test from 'node:test';
import assert from 'node:assert/strict';
import { samePersonKeys } from '../lib/attendance/samePerson';

const shares = (a: string[], b: string[]) => a.some(k => b.includes(k));

test('same person across case, bracketed nickname and email typo', () => {
  assert.ok(shares(samePersonKeys('SUBRAMANIAM KUMARAN', 'skumaran68@gmail.com'), samePersonKeys('Subramaniam Kumaran', 'skumaran68@yahoo.com')));
  assert.ok(shares(samePersonKeys('Ong Shu Ting (Jane)', 'a@x.com'), samePersonKeys('ONG SHU TING', 'b@y.com')));
  assert.ok(shares(samePersonKeys('Marcus Goh ', 'marcusgoh11@gmai.com'), samePersonKeys('Goh Jia Le Marcus', 'marcusgoh11@gmail.com')));
  assert.ok(shares(samePersonKeys('YEO ZHI HAO, KEVIN', ''), samePersonKeys('Kevin Yeo Zhi Hao', '')));
});

test('different people and weak keys do not match', () => {
  assert.ok(!shares(samePersonKeys('PHUA WEI QIANG', 'weiqiang@gmail.com'), samePersonKeys('LIM XIN XUAN', 'grace.limxx@gmail.com')));
  assert.deepEqual(samePersonKeys('Madonna', 'ab@x.com'), []);
  assert.deepEqual(samePersonKeys('', 'not-an-email'), []);
});

import { mergeSamePerson, type PersonRow } from '../lib/attendance/samePerson';
const png = (n: number) => Buffer.from([n]);
const row = (o: Partial<PersonRow>): PersonRow => ({ name: '', email: '', phone: '', userId: null, accountIds: [], nric: null, keys: [], att: {}, sig: {}, sigFrom: {}, ...o });
const mark = (present: boolean, via: string | null) => ({ present, reason: present ? '' : 'x', updatedAt: null, via });

test('two accounts of one learner become one row with the SSG identity', () => {
  const selfReg = row({ name: 'Subramaniam Kumaran', email: 'skumaran68@yahoo.com', userId: 'u-yahoo', accountIds: ['u-yahoo'], keys: ['_uid_u-yahoo'],
    att: { s1: mark(true, 'checkin'), s3: mark(false, null) }, sig: { s1: png(1) }, sigFrom: { s1: 'checkin' } });
  const ssg = row({ name: 'SUBRAMANIAM KUMARAN', email: 'skumaran68@gmail.com', userId: 'u-gmail', accountIds: ['u-gmail', 'u-gmail-2'], nric: 'S0000007J', keys: ['S0000007J'],
    att: { s1: mark(true, 'ssg'), s3: mark(true, 'ssg') } });
  const other = row({ name: 'LIM XIN XUAN', email: 'grace.limxx@gmail.com', userId: 'u-chua', att: { s1: mark(true, 'checkin') } });
  const rows = mergeSamePerson([selfReg, ssg, other]);
  assert.equal(rows.length, 2);
  const g = rows[0];
  assert.equal(g.name, 'SUBRAMANIAM KUMARAN');
  assert.equal(g.nric, 'S0000007J');
  assert.equal(g.email, 'skumaran68@gmail.com');
  assert.deepEqual(g.accountIds, ['u-yahoo', 'u-gmail', 'u-gmail-2']);
  assert.deepEqual(g.att.s1, { present: true, reason: '', updatedAt: null, via: 'checkin' });
  assert.equal(g.att.s3.present, true);
  assert.equal(g.att.s3.via, 'ssg');
  assert.equal(g.sigFrom.s1, 'checkin');
});

test('email typo accounts merge; an absent placeholder never hides a present mark', () => {
  const a = row({ name: 'Marcus Goh ', email: 'marcusgoh11@gmai.com', nric: 'S0000008I', userId: 'k1', att: { s1: mark(false, null) } });
  const b = row({ name: 'Goh Jia Le Marcus', email: 'marcusgoh11@gmail.com', userId: 'k2', att: { s1: mark(true, 'checkin') }, sig: { s1: png(2) }, sigFrom: { s1: 'checkin' } });
  const c = row({ name: 'GOH JIA LE MARCUS', email: 'marcusgoh11@gmsil.com', userId: 'k3', att: { s1: mark(false, null) } });
  const rows = mergeSamePerson([a, b, c]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Marcus Goh ');
  assert.equal(rows[0].att.s1.present, true);
  assert.equal(rows[0].sig.s1[0], 2);
});
