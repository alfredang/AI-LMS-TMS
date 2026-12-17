import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOP_SIDEBAR_ITEMS, SOP_SIDEBAR_LABEL_MAX } from '../lib/sop/sopSidebarItems';
import { SOP_WORKFLOW_TITLES } from '../lib/sop/sopFlowStatus';

// User request, 2026-12-17: the sidebar shows a short name on one row ("Web Registration"),
// the workflow page the full title ("Website Course Registration Agentic Flow").

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const items = Object.values(SOP_SIDEBAR_ITEMS).flat();

test('every sidebar name is short enough for one row', () => {
  for (const item of items) assert.ok(item.label.length <= SOP_SIDEBAR_LABEL_MAX, `${item.id}: "${item.label}" is too long`);
  assert.equal(SOP_SIDEBAR_ITEMS.admin.find((i) => i.id === 'storefront-order')?.label, 'Web Registration');
});

test('each workflow appears once and its full title is the title on the workflow page', () => {
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
  const view = read('components/training-provider/WorkflowGuidesView.tsx');
  for (const item of items) {
    const at = view.indexOf(`    id: '${item.id}',`);
    assert.ok(at >= 0, `${item.id} is not a workflow on the page`);
    const title = /\n    title: '([^']+)'/.exec(view.slice(at))?.[1];
    assert.equal(title, item.title, `${item.id}: sidebar tooltip and page title differ`);
  }
});

test('a main workflow is titled "... Agentic Flow", a subflow "... Subflow", and the stopped alert uses the same title', () => {
  for (const item of items) assert.match(item.title, /( Agentic Flow| Subflow)$/, item.id);
  for (const [id, title] of Object.entries(SOP_WORKFLOW_TITLES)) {
    const item = items.find((i) => i.id === id);
    if (item) assert.equal(title, item.title, `${id}: alert title differs from the page title`);
  }
});

test('all three sidebars take the shared list, never their own', () => {
  for (const file of ['components/admin/AdminSidebar.tsx', 'components/training-provider/TrainingProviderSidebar.tsx', 'layouts/FinanceLayout.tsx']) {
    const src = read(file);
    for (const cat of ['admin', 'training', 'finance']) assert.match(src, new RegExp(`SOP_SIDEBAR_ITEMS\\.${cat}\\.map`), `${file} ${cat}`);
    assert.doesNotMatch(src, /\{ id: 'storefront-order', label:/, file);
  }
});
