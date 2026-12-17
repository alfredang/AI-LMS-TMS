import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORDER_ESCALATION_ORDER, ORDER_ESCALATION_POINTS, orderEscalationKindOf, orderEscalationLabel,
} from '../lib/orderIntake/orderEscalationRule';
import { orderReviewItemsHtml } from '../lib/orderIntake/orderIntakeRule';

// User request, 2026-12-17: escalation checkpoints on the Website Course Registration flow, numbered like the Direct Application ones.

test('checkpoints are numbered E1.. in flow order', () => {
  assert.deepEqual(ORDER_ESCALATION_ORDER.map((k) => ORDER_ESCALATION_POINTS[k].no), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
  assert.equal(ORDER_ESCALATION_POINTS.not_received.emailed, 'storefront');
  for (const k of ORDER_ESCALATION_ORDER.slice(1)) assert.equal(ORDER_ESCALATION_POINTS[k].emailed, 'operations');
});

test('every reason the order flow writes maps to its checkpoint', () => {
  const cases: [string, string][] = [
    ['Course TGS-2024000001 is not in the TMS. Add the course, then retry the order.', 'class_not_ready'],
    ['The order has no readable class date.', 'class_not_ready'],
    ['2 classes of TGS-1 start on 2026-12-20 (runs 1, 2). Choose the class for this order.', 'class_not_ready'],
    ['TPGateway has 2 runs of TGS-1 starting 2026-12-20 (1, 2). Import the right one (Upcoming Classes → Import Course Run), then retry the order.', 'class_not_ready'],
    ['Could not import course run 123 from TPGateway: HTTP 500', 'class_not_ready'],
    ['TPGateway has no course run for TGS-1 starting 2026-12-20, and creating runs automatically is off.', 'class_not_ready'],
    ['The order has no class end date, so its course run cannot be created.', 'class_not_ready'],
    ['The class of this order is no longer in the TMS.', 'class_not_ready'],
    ['The order has no email address to send the enrolment form to.', 'form_not_sent'],
    ['The site address (NEXT_PUBLIC_BASE_URL) is not set, so the form link cannot be built.', 'form_not_sent'],
    ['Set the supporting documents folder (Training Provider → Order Enrolment Emails) before the company form is sent.', 'form_not_sent'],
    ['The form email could not be sent: quota', 'form_not_sent'],
    ['TPGateway did not enrol Tan Ah Kow (NRIC invalid). Fix the details, then Retry.', 'enrolment_refused'],
    ['QuickBooks invoice not made: item "Course Fee" not found', 'invoice_failed'],
    ['The order moved from TGS-1 2026-12-20 to TGS-1 2026-12-27 after its form was emailed. Move the learner to the new class.', 'class_changed'],
  ];
  for (const [reason, kind] of cases) assert.equal(orderEscalationKindOf(reason), kind, reason);
  assert.equal(orderEscalationKindOf(null), null);
  assert.equal(orderEscalationKindOf('Something else'), null);
  assert.equal(orderEscalationLabel('TPGateway did not enrol X. Fix the details, then Retry.'), 'E4 Enrolled on TPGateway?');
});

test('the Needs Attention Alert lists each order with its checkpoint', () => {
  const html = orderReviewItemsHtml([{
    id: '1', orderNumber: '100', buyerName: 'A', buyerEmail: 'a@example.com', courseCode: 'TGS-1', courseTitle: 'C',
    startDate: '20 Dec 2026', sponsorship: 'self', reason: 'TPGateway did not enrol A. Fix the details, then Retry.', stoppedAt: null,
  }]);
  assert.match(html, /Checkpoint/);
  assert.match(html, /E4 Enrolled on TPGateway\?/);
});
