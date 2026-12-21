import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DA_ESCALATION_ORDER, DA_ESCALATION_POINTS, buildDaEscalationEmail, dedupeEscalations, escalationKey,
  escalationsFromRunErrors, splitRecipients,
} from '../lib/directApplicationEscalationRule';

test('every decision point has a question, a title and an admin action', () => {
  assert.equal(DA_ESCALATION_ORDER.length, 14);
  for (const kind of DA_ESCALATION_ORDER) {
    const p = DA_ESCALATION_POINTS[kind];
    assert.ok(p.decision.endsWith('?'), kind);
    assert.ok(p.title && p.action, kind);
  }
});

test('run errors: fetch problems become one item, imports one per application, deferrals none', () => {
  const items = escalationsFromRunErrors([
    { step: 'fetch', message: 'Incomplete TPGateway retrieval; sync cursor retained for retry.' },
    { step: 'import', applicationId: 'A1', message: 'Application was not imported; review possible duplicate learner/course run.' },
    { step: 'import', applicationId: 'A2', message: 'Application is processing; source update deferred to the next pull.' },
    { step: 'cancellation', applicationId: 'A3', message: 'Calendar: x' },
  ], 'completed_with_errors');
  assert.deepEqual(items.map((i) => i.kind), ['fetch_failed', 'import_failed']);
  assert.equal(items[1].applicationId, 'A1');
});

test('a failed run escalates as TPGateway not read', () => {
  const items = escalationsFromRunErrors([{ step: 'enrol', message: 'boom' }], 'failed');
  assert.equal(items[0].kind, 'fetch_failed');
  assert.match(items[0].detail!, /enrol: boom/);
});

test('same issue listed once; keys differ by kind', () => {
  const a = { kind: 'missing_id' as const, applicationId: 'X' };
  assert.equal(dedupeEscalations([a, { ...a }, { kind: 'not_on_calendar', applicationId: 'X' }]).length, 2);
  assert.notEqual(escalationKey(a), escalationKey({ kind: 'class_missing', applicationId: 'X' }));
});

test('recipients: first is To, rest Cc, deduped and lower-cased', () => {
  assert.deepEqual(splitRecipients('Danny@x.com, angch@x.com; danny@x.com'), ['danny@x.com', 'angch@x.com']);
  assert.deepEqual(splitRecipients(''), []);
});

test('email: none when nothing to report; otherwise sections with the admin action, escaped', () => {
  assert.equal(buildDaEscalationEmail({ items: [] }), null);
  const mail = buildDaEscalationEmail({ items: [
    { kind: 'enrolment_refused', applicationId: 'APP-1', learner: 'Tan <b>', course: 'AI', runId: '1234567', startDate: '2026-12-20', detail: 'enrolment: TGS-403' },
    { kind: 'fetch_failed', detail: 'certificate expired' },
  ] })!;
  assert.match(mail.subject, /^Direct Applications need action: 1 tpgateway could not be read; 1 ssg refused the enrolment/);
  assert.ok(mail.html.indexOf('TPGateway could not be read') < mail.html.indexOf('SSG refused the enrolment'));
  assert.match(mail.html, /What to do:/);
  assert.match(mail.html, /Tan &lt;b&gt;/);
  assert.match(mail.html, /20 Dec 2026/);
});
