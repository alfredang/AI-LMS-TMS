import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// SOP flow chart nodes are boxes (user request, 2026-12-17): a rounded-full / rounded-3xl start or end
// node turns a multi-line box into an oval and its text runs over the edge.
const CHARTS = ['DirectApplicationFlowChart', 'OrderEnrolmentFlowChart', 'TrainerAssignmentFlowChart', 'TrainingDeliveryFlowChart'];

for (const name of CHARTS) {
  test(`${name}: start and end nodes are boxes, not ovals`, () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'training-provider', `${name}.tsx`), 'utf8');
    assert.doesNotMatch(src, /'end' \? 'rounded-(full|3xl)'/);
    assert.doesNotMatch(src, /rounded-(full|3xl) border-2/);
  });
}
