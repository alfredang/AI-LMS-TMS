import test from 'node:test';
import assert from 'node:assert/strict';
import { roleOnClass } from '../lib/attendance/checkinProfileRule';

test('a remembered trainer check-in opens as Trainer on its own class', () => {
  assert.equal(roleOnClass({ role: 'trainer', run: '1362104' }, '1362104'), 'trainer');
});

test('a trainer of one class opens as Learner on another class (runs 1362104 then 1225216)', () => {
  assert.equal(roleOnClass({ role: 'trainer', run: '1362104' }, '1225216'), 'learner');
});

test('a trainer profile saved without its class opens as Learner', () => {
  assert.equal(roleOnClass({ role: 'trainer' }, '1225216'), 'learner');
});

test('learners stay learners, and nothing is Trainer before the class is known', () => {
  assert.equal(roleOnClass({ role: 'learner', run: '1225216' }, '1225216'), 'learner');
  assert.equal(roleOnClass({}, '1225216'), 'learner');
  assert.equal(roleOnClass({ role: 'trainer', run: '1225216' }, undefined), 'learner');
});
