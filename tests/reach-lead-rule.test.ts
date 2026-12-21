import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOP_FLOW_JOBS } from '../lib/sop/sopFlowStatusRule';
import {
  REACH_LEAD_CANDIDATES_SQL, REACH_LEAD_DEFAULT_DAYS, REACH_LEAD_MAX_PER_RUN, REACH_LEAD_PACE_MS, REACH_LEAD_START,
  clampLeadDays, leadSkipReason, leadWindowStart, subscriberOutcome, subscriberUrlFrom, validSubscriberUrl,
} from '../lib/marketing/reachLeadRule';

test('gov.sg and invalid addresses are never sent', () => {
  assert.equal(leadSkipReason('jane@gmail.com'), null);
  assert.equal(leadSkipReason('officer@swda.gov.sg'), 'gov.sg');
  assert.equal(leadSkipReason('someone@gov.sg'), 'gov.sg');
  assert.equal(leadSkipReason('not-an-email'), 'invalid');
  assert.equal(leadSkipReason(''), 'invalid');
});

test('the window starts at the rollout moment unless a backfill', () => {
  const now = new Date('2026-12-20T00:00:00Z');
  assert.equal(leadWindowStart(30, now).toISOString(), new Date(REACH_LEAD_START).toISOString());
  assert.equal(leadWindowStart(30, now, true).toISOString(), '2026-11-20T00:00:00.000Z');
  const later = new Date('2027-03-01T00:00:00Z');
  assert.equal(leadWindowStart(1, later).toISOString(), '2027-02-28T00:00:00.000Z');
  assert.equal(clampLeadDays('abc'), REACH_LEAD_DEFAULT_DAYS);
  assert.equal(clampLeadDays(99999), 3650);
});

test('the job stays under the Reach rate limit (90 requests a minute, shared)', () => {
  assert.ok(REACH_LEAD_PACE_MS >= 1500);
  assert.ok(REACH_LEAD_MAX_PER_RUN <= 300);
});

test('subscriber API answers: done, permanent, retry or stop', () => {
  assert.deepEqual(subscriberOutcome(200, { ok: true, status: 'added' }), { kind: 'added' });
  assert.deepEqual(subscriberOutcome(200, { ok: true, status: 'skipped', reason: 'government address' }),
    { kind: 'skipped', reason: 'government address' });
  assert.equal(subscriberOutcome(400, { error: 'missing_email' }).kind, 'rejected');
  assert.equal(subscriberOutcome(502, { error: 'reach_error' }).kind, 'retry');
  assert.equal(subscriberOutcome(0, null).kind, 'retry');
  for (const code of [401, 403, 404, 405, 503]) assert.equal(subscriberOutcome(code, {}).kind, 'stop');
});

test('the URL is the one set, else the storefront + /courses/api_subscriber, https only', () => {
  assert.equal(subscriberUrlFrom('', 'https://www.example.com/'), 'https://www.example.com/courses/api_subscriber');
  assert.equal(subscriberUrlFrom('https://shop.example.com/courses/api_subscriber', 'https://x.com'), 'https://shop.example.com/courses/api_subscriber');
  assert.equal(subscriberUrlFrom('', ''), null);
  assert.equal(validSubscriberUrl('http://insecure.example.com/x'), null);
  assert.equal(validSubscriberUrl('https://u:p@example.com/x'), null);
});

test('every lead source is in the query, each address once, never re-sent', () => {
  for (const table of ['da_application', 'enrolment_detail_request', 'company_application', 'order_intake_company_submission', 'app_user']) {
    assert.match(REACH_LEAD_CANDIDATES_SQL, new RegExp(`FROM ${table}`));
  }
  assert.match(REACH_LEAD_CANDIDATES_SQL, /DISTINCT ON \(l\.email\)/);
  assert.match(REACH_LEAD_CANDIDATES_SQL, /NOT EXISTS \(SELECT 1 FROM reach_synced_email/);
  assert.match(REACH_LEAD_CANDIDATES_SQL, /status <> 'dismissed'/);
  assert.match(REACH_LEAD_CANDIDATES_SQL, /account_status = 'active'/);
});

// User request, 2026-12-21: Marketing → Upload Reach Subscribers Subflow, called by every enrolment flow.
test('the Upload Reach Subscribers Subflow is drawn, runs on the hourly job and is opened from each enrolment flow', () => {
  const read = (f: string) => readFileSync(join(__dirname, '..', 'components/training-provider', f), 'utf8');
  assert.deepEqual(SOP_FLOW_JOBS['reach-subscriber'], ['sync_leads_to_reach']);
  const shared = read('sharedSubflowPhases.ts');
  for (const id of ['sp-reach', 'sc-reach']) assert.match(shared, new RegExp(`id: '${id}'[^\\n]*opens: \\{ id: 'reach-subscriber'`));
  for (const f of ['DirectApplicationFlowChart.tsx', 'OrderEnrolmentFlowChart.tsx']) {
    assert.match(read(f), /title: 'Upload Reach Subscribers Subflow', opens: REACH_SUBFLOW/, f);
  }
  for (const id of ['s-reach', 'c-reach']) assert.match(read('OrderEnrolmentFlowChart.tsx'), new RegExp(`id: '${id}', kind: 'process'`), id);
  const chart = shared.slice(shared.indexOf('export const REACH_SUBSCRIBER_PHASES'));
  for (const tag of ['src-da', 'src-enrolment', 'src-company', 'src-lms', 'src-order', 'src-enquiry']) assert.ok(chart.includes(tag), tag);
});
