/**
 * The steps of one website order (WSQ / funded), as the storefront's admin order page draws them
 * (user request, 2026-12-17: "when click into individual order, can view the visual steps which
 * stage the order is at"). The TMS owns the flow, so it says which steps there are and where the
 * order is; ai-mms only draws them (GET /api/external/mms-order?orderItemIds=…, `tracker`).
 * Pure: no database. No personal data in the result.
 */
import { ORDER_ESCALATION_POINTS, orderEscalationKindOf, type OrderEscalationKind } from './orderEscalationRule';

export type TrackerStepStatus = 'done' | 'current' | 'waiting' | 'failed' | 'skipped';

export interface TrackerStep {
  key: string;
  label: string;
  status: TrackerStepStatus;
  /** For a failed step: the escalation checkpoint, e.g. "E4 Enrolled on TPGateway?". */
  note?: string;
}

export interface OrderTracker {
  steps: TrackerStep[];
  /** One line for the order page: where the order is now. */
  summary: string;
  /** The escalation checkpoint that stopped it, when it is at Needs attention. */
  checkpoint: string | null;
}

export interface OrderTrackerFacts {
  state: string;
  sponsorship: string;
  formKind: string | null;
  hasClass: boolean;
  courseRunId: string | null;
  formEmailedAt: string | null;
  formSubmittedAt: string | null;
  enrolledAt: string | null;
  calendarStatus: string | null;
  /** QuickBooks invoices made and emailed; null when billing is not on for this order (the step is left out). */
  invoiced?: boolean | null;
  lastError: string | null;
  cancelledAt: string | null;
}

/** Which step a checkpoint stops. */
const STEP_OF_CHECKPOINT: Record<OrderEscalationKind, string> = {
  not_received: 'received',
  class_not_ready: 'class',
  form_not_sent: 'form',
  enrolment_refused: 'enrol',
  invoice_failed: 'invoice',
  class_changed: 'class',
};

export function orderTracker(f: OrderTrackerFacts): OrderTracker {
  const company = f.formKind === 'company' || (!f.formKind && f.sponsorship === 'company');
  const enrolled = f.state === 'enrolled' || !!f.enrolledAt;
  const defs: { key: string; label: string; done: boolean }[] = [
    { key: 'received', label: 'Order received by the TMS', done: true },
    { key: 'class', label: f.courseRunId ? `Class ready (course run ${f.courseRunId})` : 'Class ready in the TMS', done: f.hasClass },
    { key: 'form', label: company ? 'Company SWDA form emailed to the company' : 'SWDA Personal form emailed to the learner', done: !!f.formEmailedAt },
    { key: 'submitted', label: company ? 'Company form submitted with supporting documents' : 'Learner submitted the SWDA form', done: !!f.formSubmittedAt },
    ...(company ? [{ key: 'verified', label: 'Documents checked by Finance and Operations', done: enrolled }] : []),
    { key: 'enrol', label: 'Enrolled on TPGateway', done: enrolled },
    ...(f.invoiced === null || f.invoiced === undefined ? [] : [{ key: 'invoice', label: company ? 'QuickBooks invoice emailed to the company' : 'QuickBooks invoices emailed to the learner and Finance', done: !!f.invoiced }]),
    { key: 'calendar', label: 'On the Admin Calendar', done: f.calendarStatus === 'admin_saved' || f.calendarStatus === 'verified' || (enrolled && f.calendarStatus === 'provisional') },
  ];

  const kind = f.state === 'review' ? orderEscalationKindOf(f.lastError) : null;
  const checkpoint = f.state === 'review'
    ? (kind ? `${ORDER_ESCALATION_POINTS[kind].no} ${ORDER_ESCALATION_POINTS[kind].decision}` : 'Needs attention')
    : null;
  // The step that stopped: the checkpoint's step, else the first step not done.
  const firstOpen = defs.find((d) => !d.done)?.key ?? null;
  const failedKey = f.state === 'review' ? (kind ? STEP_OF_CHECKPOINT[kind] : firstOpen) : null;
  const cancelled = f.state === 'cancelled' || !!f.cancelledAt;

  let reachedOpen = false;
  const steps: TrackerStep[] = defs.map((d) => {
    if (d.key === failedKey) { reachedOpen = true; return { key: d.key, label: d.label, status: 'failed', note: checkpoint || undefined }; }
    if (d.done && !reachedOpen) return { key: d.key, label: d.label, status: 'done' };
    if (cancelled) { reachedOpen = true; return { key: d.key, label: d.label, status: 'skipped' }; }
    if (!reachedOpen && !failedKey) { reachedOpen = true; return { key: d.key, label: d.label, status: 'current' }; }
    reachedOpen = true;
    return { key: d.key, label: d.label, status: 'waiting' };
  });

  const current = steps.find((s) => s.status === 'current' || s.status === 'failed');
  const summary = cancelled ? 'Order cancelled'
    : f.state === 'skipped' ? 'Not a funded course: handled by the storefront'
      : checkpoint ? `Needs attention at ${checkpoint}`
        : current ? `Now: ${current.label}`
          : 'Enrolled and on the Admin Calendar';
  return { steps, summary, checkpoint };
}
