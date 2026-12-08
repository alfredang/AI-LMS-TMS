import assert from 'node:assert/strict';
import test from 'node:test';
import { feedbackSubmittedKeys, namesMatch } from '../lib/feedback/feedbackMatch';

test('namesMatch: the ways learners write their names on the feedback form', () => {
  assert.ok(namesMatch('Goh Hui Min Felicia', 'GOH HUI MIN, FELICIA'));
  assert.ok(namesMatch('Beng Nah Seah', 'SEAH BENG NAH'));
  assert.ok(namesMatch('DENG GANG', 'Gang Deng'));
  assert.ok(namesMatch('Liangshixi', 'Liang shixi'));
  assert.ok(namesMatch('Janet Chong Lien Hao', 'Janet Chong'));
  assert.ok(namesMatch('Nico Mathew Sia', 'Nico Mathew Hernandez Sia'));
  assert.ok(namesMatch('PASQUAL STUART N', 'PASQUAL STUART NICOLAY'));
  assert.ok(namesMatch('Fang Xingui Samuel', 'FANG XINGUI, SAMUEL'));
});

test('namesMatch: refuses weak or different names', () => {
  assert.ok(!namesMatch('Zong dezhi', 'victor zong'));
  assert.ok(!namesMatch('As', 'Amirul Helmy'));
  assert.ok(!namesMatch('Vinod', 'VINOD KUMAR VASUDEVAN'));
  assert.ok(!namesMatch('T K', 'Tan Kim'));
  assert.ok(!namesMatch('', 'Tan Kim'));
  assert.ok(!namesMatch('Tan Wei Ming', 'Tan Wei Liang'));
});

const roster = [
  { key: 'e1', user_id: 'u1', emails: ['a@x.com', null], name: 'SEAH BENG NAH' },
  { key: 'e2', user_id: 'u2', emails: ['B@x.com', 'b2@y.com'], name: 'Janet Chong' },
  { key: 'e3', user_id: 'u3', emails: ['c@x.com'], name: 'TAN WEI MING' },
  { key: 'e4', user_id: 'u4', emails: ['d@x.com'], name: 'TAN WEI LIANG' },
  { key: 'e5', user_id: 'u5', emails: ['e@x.com'], name: 'Lim Ah Kow' },
  { key: 'e5b', user_id: 'u6', emails: ['e2@x.com'], name: 'LIM AH KOW' },
];

test('feedbackSubmittedKeys: account, email, then a name that fits one learner', () => {
  const done = feedbackSubmittedKeys(roster, [
    { user_id: 'u1', learner_email: null, learner_name: null },
    { user_id: null, learner_email: ' b2@Y.com ', learner_name: 'whatever' },
    { user_id: null, learner_email: '', learner_name: 'Tan Wei' },
    { user_id: null, learner_email: null, learner_name: 'Lim Ah Kow' },
  ]);
  assert.deepEqual([...done].sort(), ['e1', 'e2', 'e5', 'e5b']);
});

test('feedbackSubmittedKeys: nothing submitted, nothing ticked', () => {
  assert.equal(feedbackSubmittedKeys(roster, []).size, 0);
});

test('feedbackSubmittedKeys: an exact name wins over a shorter second account (run 1464483, 2026-12-07)', () => {
  const kelvin = [
    { key: 'gmail', user_id: 'k1', emails: ['kelvinwee11@gmail.com'], name: 'Wee Chu En Kelvin' },
    { key: 'gmsil', user_id: 'k2', emails: ['kelvinwee11@gmsil.com'], name: 'WEE CHU EN KELVIN' },
    { key: 'gmai', user_id: 'k3', emails: ['kelvinwee11@gmai.com'], name: 'Kelvin Wee ' },
    { key: 'other', user_id: 'o1', emails: ['x@x.com'], name: 'Tan Wei Ming' },
  ];
  const one = (n: string) => [...feedbackSubmittedKeys(kelvin, [{ user_id: null, learner_email: null, learner_name: n }])].sort();
  assert.deepEqual(one('Wee Chu En Kelvin'), ['gmail', 'gmsil']);
  assert.deepEqual(one('Kelvin Wee'), ['gmai']);
  // No exact name: still only a name that fits one person.
  assert.deepEqual(one('Kelvin Chu Wee'), []);
});

test('sameName: a given name split or joined (run 1464483, 2026-12-07)', () => {
  const roster2 = [
    { key: 'g1', user_id: 'g1', emails: ['grmohan68@gmail.com'], name: 'GOVINDARAJULU RAJAMOHAN' },
    { key: 'g2', user_id: 'g2', emails: ['grmohan68@yahoo.com'], name: 'Govindarajulu Rajamohan' },
    { key: 'x', user_id: 'x', emails: [], name: 'Raja Kumar' },
  ];
  const done = feedbackSubmittedKeys(roster2, [{ user_id: null, learner_email: null, learner_name: 'Raja Mohan Govindarajulu' }]);
  assert.deepEqual([...done].sort(), ['g1', 'g2']);
  assert.ok(namesMatch('Tan Weiming', 'TAN WEI MING'));
  assert.ok(!namesMatch('Tan Wei Ming', 'Tan Wei Liang'));
});
