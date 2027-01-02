import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOP_SIDEBAR_CATEGORIES, SOP_SIDEBAR_ITEMS, SOP_SIDEBAR_LABEL_MAX } from '../lib/sop/sopSidebarItems';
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

test('all three sidebars loop over the shared categories and list, never their own', () => {
  for (const file of ['components/admin/AdminSidebar.tsx', 'components/training-provider/TrainingProviderSidebar.tsx', 'layouts/FinanceLayout.tsx']) {
    const src = read(file);
    assert.match(src, /SOP_SIDEBAR_CATEGORIES\.map\(/, `${file} does not loop over the categories`);
    assert.match(src, /SOP_SIDEBAR_ITEMS\[cat\.id\]\.map/, `${file} does not take each category's list`);
    assert.doesNotMatch(src, /\{ id: 'storefront-order', label:/, file);
    assert.doesNotMatch(src, /title="(Admin|Training)"/, `${file} still names a category by hand`);
  }
});

// User request, 2026-12-17: Admin → Enrollment & Grant, Training → Class Delivery, a General category after
// Finance for Support Ticketing and SSG Process Steps, and Payroll under Finance.
test('the categories, their names, their order and their flows', () => {
  // User request, 2026-12-22: a Security category, last, with the Data Sanitisation Agentic Flow.
  assert.deepEqual(SOP_SIDEBAR_CATEGORIES.map((c) => c.title), ['Enrollment & Grant', 'Class Delivery', 'Finance', 'Marketing', 'General', 'Security']);
  // User request, 2026-12-21: Finance opens with the website's SWDA Personal Form flow; the Company Form flow moved to Enrollment & Grant on 2027-01-02.
  // User request, 2026-12-25: Enrollment & Grant ends with the Enrollment Cancellation Agentic Flow.
  const labels = (id: keyof typeof SOP_SIDEBAR_ITEMS) => SOP_SIDEBAR_ITEMS[id].map((i) => i.label);
  assert.deepEqual(labels('admin'), ['Direct Application', 'Web Registration', 'Web Reg - Personal', 'Web Reg - Company', 'SWDA Company Form', 'TPG Enrollment', 'Enhanced SFEC', 'Reschedule', 'Withdrawal', 'Cancellation', 'Learner Cancellation']);
  assert.deepEqual(labels('training'), ['Class Creation', 'Trainer Assignment', 'Assignment Subflow', 'Ranking Subflow', 'Pre Class Info', 'Delivery & Assessment', 'ASR Signing Subflow', 'Course Feedback', 'Evaluation Subflow', 'Certificate Subflow', 'Certificate Request']);
  assert.deepEqual(labels('finance'), ['SWDA Personal Form', 'Proforma Subflow', 'Invoice Subflow', 'Company Invoice', 'Invoice Due Dates', 'Receipt', 'Billing History', 'Payroll']);
  // User request, 2026-12-21: a Marketing category with the Upload Reach Subscribers Subflow.
  assert.deepEqual(labels('marketing'), ['Upload Subscribers']);
  assert.deepEqual(labels('general'), ['Support Ticketing', 'SSG Process Steps']);
  assert.deepEqual(labels('security'), ['Data Sanitisation']);
});

test('each workflow on the page sits in the same category as in the sidebar, and every Finance one is an animated chart', () => {
  const view = read('components/training-provider/WorkflowGuidesView.tsx');
  for (const [cat, list] of Object.entries(SOP_SIDEBAR_ITEMS)) {
    for (const item of list) {
      const at = view.indexOf(`    id: '${item.id}',`);
      assert.equal(/\n    category: '([^']+)'/.exec(view.slice(at))?.[1], cat, `${item.id} is in another category on the page`);
      if (cat === 'finance') assert.equal(/\n    flowChart: '([^']+)'/.exec(view.slice(at, view.indexOf('\n  },', at)))?.[1], 'phases', `${item.id} has no animated chart`);
    }
  }
});

test('every box that opens another workflow names one that exists', () => {
  const ids = new Set(items.map((i) => i.id));
  const opens = ['financeFlowPhases.ts', 'sharedSubflowPhases.ts', 'courseFeedbackPhases.ts'].flatMap((f) => [...read(`components/training-provider/${f}`).matchAll(/opens: \{ id: '([^']+)'/g)].map((m) => m[1]));
  assert.ok(opens.length > 0);
  for (const id of opens) assert.ok(ids.has(id), `${id} is not a workflow`);
});
