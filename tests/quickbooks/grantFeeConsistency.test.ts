import assert from 'node:assert/strict';
import test from 'node:test';
import { assertGrantFeeConsistency } from '../../lib/quickbooks/assertGrantFeeConsistency';

const enrolmentId = 'ENR-0000-000001';
const wsqPair = [
  { itemName: 'WSQ Funding (Baseline)', amount: 1075 },
  { itemName: 'WSQ Funding (SMEs)', amount: 430 },
];

test('blocks invoicing when both grants imply a higher course fee', () => {
  assert.throws(() => assertGrantFeeConsistency(2000, enrolmentId, wsqPair), /S\$2150\.00.*S\$2000\.00/);
  assert.throws(() => assertGrantFeeConsistency(700, enrolmentId, [
    { itemName: 'CASL Funding (Baseline)', amount: 360 },
    { itemName: 'CASL Funding (MCES/SME)', amount: 144 },
  ]), /S\$720\.00.*S\$700\.00/);
});

test('accepts matching fees, lower eligible fees, and grants with no consistent implied fee', () => {
  assert.doesNotThrow(() => assertGrantFeeConsistency(2150, enrolmentId, wsqPair));
  assert.doesNotThrow(() => assertGrantFeeConsistency(2300, enrolmentId, wsqPair));
  assert.doesNotThrow(() => assertGrantFeeConsistency(2000, enrolmentId, wsqPair.slice(0, 1)));
  assert.doesNotThrow(() => assertGrantFeeConsistency(2000, enrolmentId, [
    wsqPair[0],
    { ...wsqPair[1], amount: 400 },
  ]));
});
