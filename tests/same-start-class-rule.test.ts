import test from 'node:test';
import assert from 'node:assert/strict';
import { pickByEndDate } from '../lib/orderIntake/sameStartClassRule';

// Order 100043072, 24 Dec 2026: TGS-2021007827 had a one-day run (1382062, ends 4 Jan 2027)
// and a two-day run (1382061, ends 5 Jan) starting 4 Jan. The order ends 4 Jan, so it is 1382062.

const oneDay = { id: 'a', course_run_id: '1382062', end_day: '2027-01-04' };
const twoDay = { id: 'b', course_run_id: '1382061', end_day: '2027-01-05' };

test('the run that ends on the order end date is chosen among same-start runs', () => {
  assert.deepEqual(pickByEndDate([twoDay, oneDay], '2027-01-04').map((r) => r.course_run_id), ['1382062']);
});

test('no end date on the order: nothing is chosen, staff still decide', () => {
  assert.equal(pickByEndDate([oneDay, twoDay], null).length, 2);
});

test('no run or several runs end on the order end date: left as is', () => {
  const alsoOneDay = { id: 'c', course_run_id: '1', end_day: '2027-01-04' };
  assert.equal(pickByEndDate([oneDay, twoDay, alsoOneDay], '2027-01-04').length, 3);
  assert.equal(pickByEndDate([oneDay, twoDay], '2027-02-01').length, 2);
});

test('a single run is returned unchanged', () => {
  assert.deepEqual(pickByEndDate([twoDay], '2027-01-04'), [twoDay]);
});
