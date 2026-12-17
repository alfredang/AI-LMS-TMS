/**
 * Escalation checkpoints of the Website Course Registration flow (user request, 2026-12-17:
 * "add the Escalation checkpoint like the direct application workflow"). Numbered E1..E6 in the
 * order the flow reaches them (E6, a class change, is found when a changed order reaches the TMS
 * again after its form was emailed); the flow chart, the Needs Attention Alert email and the Recent
 * orders table all read them from here. Pure: no database, no email.
 *
 * Not every Needs attention reason is a checkpoint: an enrolment result email to Finance and
 * Operations that could not be sent (RESULT_NOT_REPORTED_REASON) stops the order with no E-number,
 * and a failed company invoice email is only logged on the company enrolment pipeline.
 *
 * Every checkpoint but E1 stops the order at Needs attention (order_intake.state = 'review') with
 * the reason the code wrote; the Needs Attention Alert then goes to the template's To and Cc (else
 * the Scheduler Escalation Recipients) plus the Operations team (orderReviewRecipients in
 * lib/staffTeams/staffTeamRule.ts), once a day per order until it is fixed. E1 is sent by the
 * storefront (ai-mms), because the TMS never saw the order.
 */

export type OrderEscalationKind = 'not_received' | 'class_not_ready' | 'form_not_sent' | 'enrolment_refused' | 'invoice_failed' | 'class_changed';

export interface OrderEscalationPoint {
  no: string;
  /** The checkpoint, as a question the flow answers. */
  decision: string;
  /** What the alert says happened. */
  title: string;
  /** What staff do about it. */
  action: string;
  /** Who is emailed. */
  emailed: 'operations' | 'storefront';
}

export const ORDER_ESCALATION_ORDER: OrderEscalationKind[] = ['not_received', 'class_not_ready', 'form_not_sent', 'enrolment_refused', 'invoice_failed', 'class_changed'];

export const ORDER_ESCALATION_POINTS: Record<OrderEscalationKind, OrderEscalationPoint> = {
  not_received: {
    no: 'E1', decision: 'Did the TMS receive the order?', emailed: 'storefront',
    title: 'The TMS did not confirm it holds the order, 45 seconds after it was placed or cancelled',
    action: 'Check the LMS address and key in the storefront settings; the order comes in with the next order, or resend it from the storefront',
  },
  class_not_ready: {
    no: 'E2', decision: 'Is the class ready in the TMS?', emailed: 'operations',
    title: 'No class: the course is not in the TMS, the order has no class dates, several runs start that day, or the course run could not be imported or created on TPGateway',
    action: 'Add the course, or import the right run (Upcoming Classes → Import Course Run; see Admin → WSQ Schedule Sync), then press Retry on the order',
  },
  form_not_sent: {
    no: 'E3', decision: 'Was the SWDA form emailed?', emailed: 'operations',
    title: 'The form email could not be sent: no email address on the order, the site address or the supporting documents folder is not set, or Gmail refused it',
    action: 'Add the missing address or setting (Order Enrolment Emails page), then press Retry',
  },
  enrolment_refused: {
    no: 'E4', decision: 'Enrolled on TPGateway?', emailed: 'operations',
    title: 'TPGateway refused the enrolment of one or more learners, with its reason',
    action: 'Correct the learner\'s details (NRIC, date of birth, email, company UEN), then press Retry',
  },
  invoice_failed: {
    no: 'E5', decision: 'Invoices made and emailed?', emailed: 'operations',
    title: 'Enrolled, but a QuickBooks invoice could not be made (for example a QuickBooks item that does not exist), a self-sponsored learner\'s invoice email failed, or the SSG grant or the SkillsFuture Credit claim ID is still missing after the wait. A failed company invoice email is only logged on the company enrolment pipeline, not escalated',
    action: 'Read the error, fix it in QuickBooks or Finance, then press Retry; an invoice is never made twice',
  },
  class_changed: {
    no: 'E6', decision: 'Did the order keep its class?', emailed: 'operations',
    title: 'The buyer moved the order to another class after the form was emailed',
    action: 'Move the learner to the new class, then press Retry',
  },
};

/** Which checkpoint stopped an order, from the reason the flow wrote. Null when it is none of them. */
export function orderEscalationKindOf(reason: string | null | undefined): OrderEscalationKind | null {
  const r = String(reason || '');
  if (!r) return null;
  if (/^TPGateway did not enrol /.test(r)) return 'enrolment_refused';
  if (/^QuickBooks invoice/i.test(r)) return 'invoice_failed';
  if (/^The order moved from /.test(r)) return 'class_changed';
  if (/form email could not be sent|no email address|NEXT_PUBLIC_BASE_URL|supporting documents folder/i.test(r)) return 'form_not_sent';
  if (/course run|class date|class end date|is not in the TMS|classes of .* start on|runs of .* starting|class of this order/i.test(r)) return 'class_not_ready';
  return null;
}

/** "E4 Enrolled on TPGateway?" for a stopped order, or '' when its reason is none of the checkpoints. */
export function orderEscalationLabel(reason: string | null | undefined): string {
  const kind = orderEscalationKindOf(reason);
  return kind ? `${ORDER_ESCALATION_POINTS[kind].no} ${ORDER_ESCALATION_POINTS[kind].decision}` : '';
}
