import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCHEDULER_EMAIL_TEMPLATES, isSchedulerEmailTemplate, requireSchedulerEmailTemplate } from '../lib/scheduler/emailTemplateRule';

const read = (p: string) => readFileSync(p, 'utf8');

test('only a known template name is accepted, because it becomes a column name in SQL', () => {
  for (const name of SCHEDULER_EMAIL_TEMPLATES) {
    assert.match(name, /^[a-z_]+$/);
    assert.equal(requireSchedulerEmailTemplate(name), name);
  }
  const bad: unknown[] = ['', 'x', 'x TEXT; SELECT 1; --', 'final_course_confirmation; --', ' final_course_confirmation',
    'final_course_confirmation\n', 'FINAL_COURSE_CONFIRMATION', null, undefined, 1, {}, ['final_course_confirmation']];
  for (const value of bad) {
    assert.equal(isSchedulerEmailTemplate(value), false);
    assert.throws(() => requireSchedulerEmailTemplate(value), /^Error: Unknown email template$/);
  }
});

test('every template the Scheduler sets by default, or offers on its page, is on the list', () => {
  const used = Array.from(read('lib/scheduler/scheduler.ts').matchAll(/email_template: '([^']+)'/g), (m) => m[1]);
  const page = read('components/admin/SchedulerView.tsx');
  const block = page.slice(page.indexOf('const EMAIL_TEMPLATES'));
  const offered = Array.from(block.slice(0, block.indexOf('];')).matchAll(/value: '([^']+)'/g), (m) => m[1]);
  assert.ok(used.length > 0 && offered.length > 0);
  for (const name of [...used, ...offered]) assert.ok(isSchedulerEmailTemplate(name), name);
});

test('the name is checked when it is saved and before the job builds SQL from it', () => {
  const save = read('lib/scheduler/scheduler.ts');
  assert.match(save, /requireSchedulerEmailTemplate\(updates\.email_template\)/);
  assert.doesNotMatch(save, /values\.push\(updates\.email_template\)/);
  const job = read('pages/api/external/auto-send-course-confirmation.ts');
  const check = job.indexOf('templatePrefix = requireSchedulerEmailTemplate(templatePrefix)');
  assert.ok(check > 0);
  assert.ok(check < job.indexOf('const subjectCol ='));
  assert.ok(check < job.indexOf('Using email template'));
});
