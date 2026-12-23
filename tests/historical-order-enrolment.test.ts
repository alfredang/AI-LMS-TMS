// User rule, 2026-12-23: "make sure always enrol learners in the future". A storefront booking that
// came in through the one-time Admin Calendar backfill (historical_calendar_only) put the learner on the
// class but never enrolled them on TPGateway or billed them (Goh Soon Heng, order 100042755, run 1361800).
// Such an order joins the normal flow while its learner is not enrolled: enrolled from the order's own
// details, or sent the SWDA / company form, then enrolled and invoiced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { historicalOrderLearnerEnrolledSql, historicalOrdersOwedEnrolmentSql } from '../lib/orderIntake/orderIntakeRule';

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a learner already enrolled for the class keeps the backfilled order calendar-only', () => {
  // TPGateway (email or name, active only), Direct Application, an enrolled form, a company application.
  assert.match(historicalOrderLearnerEnrolledSql, /ssg_enrolment_record/);
  assert.match(historicalOrderLearnerEnrolledSql, /NOT IN \('Cancelled', 'Withdrawn'\)/);
  assert.match(historicalOrderLearnerEnrolledSql, /learner_name/);
  assert.match(historicalOrderLearnerEnrolledSql, /employer,uen/);
  assert.match(historicalOrderLearnerEnrolledSql, /da_application/);
  assert.match(historicalOrderLearnerEnrolledSql, /enrolment_detail_request[\s\S]*status = 'enrolled'/);
  assert.match(historicalOrderLearnerEnrolledSql, /company_application/);
});

test('only upcoming, open, not enrolled backfilled orders are owed an enrolment', () => {
  assert.match(historicalOrdersOwedEnrolmentSql, /oi\.historical_calendar_only AND oi\.cancelled_at IS NULL/);
  assert.match(historicalOrdersOwedEnrolmentSql, /oi\.start_date >= \$1::date/);
  assert.match(historicalOrdersOwedEnrolmentSql, /NOT IN \('cancelled', 'skipped', 'enrolled'\)/);
  assert.match(historicalOrdersOwedEnrolmentSql, /AND NOT \(/);
});

test('every run, and every order reached directly, moves owed backfilled orders into the flow', () => {
  const flow = read('lib/orderIntake/orderIntake.ts');
  assert.match(flow, /export async function promoteHistoricalOrders/);
  assert.match(flow, /report\.promotedHistorical = promoted\.length/);
  assert.match(flow, /row\.historical_calendar_only && !options\.calendarOnly && \(await promoteHistoricalOrders/);
});

test('a submitted SWDA or company form takes a backfilled order into the flow', () => {
  const flow = read('lib/orderIntake/orderIntake.ts');
  const start = flow.indexOf('export async function onOrderSwdaFormSubmitted');
  assert.ok(start > 0);
  assert.match(flow.slice(start, start + 1200), /historical_calendar_only = false/);
  assert.match(read('lib/orderIntake/companySubmission.ts'), /historical_calendar_only = false/);
});

test('the plain SWDA form of a learner with an open order runs that order', () => {
  const api = read('pages/api/public/enrolment-request.ts');
  assert.match(api, /openOrderForLearnerEmail\(run\.id, d\.email\)/);
  assert.match(api, /onOrderSwdaFormSubmitted\(plainFormOrderId, row\.id\)/);
});

test('a backfilled order is billed from the day its learner joined the flow', () => {
  const billing = read('lib/orderIntake/orderInvoice.ts');
  assert.match(billing, /SELECT MIN\(submitted_at\) AS at FROM enrolment_detail_request WHERE order_intake_id = \$1/);
  assert.match(billing, /GREATEST\(oi\.created_at, COALESCE\(\(SELECT MIN\(q\.submitted_at\)/);
});
