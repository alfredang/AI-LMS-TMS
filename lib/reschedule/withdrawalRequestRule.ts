/**
 * Class Withdrawal workflow, the WSQ half (user request 2026-12-21): what the storefront (ai-mms
 * MMD_Refund_Model_Service) is told after a learner is taken off a class. Pure: no database, no
 * network. The flow is drawn here (SOP → Enrollment & Grant → Withdrawal Subflow) and in ai-mms
 * (Agentic Workflows → Training → Withdrawal).
 *
 * The learner leaves the class (so the TMS Admin Calendar no longer lists them) and its Google
 * Calendar events; a class with nobody left is Cancelled and its calendar events removed. The
 * learner's TPGateway enrolment is cancelled by the flow (user rule 2026-12-21); when TPGateway
 * refuses, the summary says so and staff cancel it on Admin → Reschedule & Cancel. No refund is
 * paid here: the refund alert to Finance and Operations is ai-mms's.
 *
 * The learner's SkillsFuture Credit claim is checked and cancelled too, and the learner told (user
 * rule 2026-12-21; ./withdrawalSfcClaimRule.ts): what was done, and what is left for Finance, is the
 * last part of the summary.
 */
import { sfcLine, type WithdrawalSfcResult } from './withdrawalSfcClaimRule';

export interface WithdrawalOutcome {
  runId: string;
  /** The learner was already off the class (a repeated request). */
  alreadyRemoved: boolean;
  /** What the TPGateway enrolment cancel answered (lib/ssg/mutateEnrolmentForLearner.ts). */
  tpg?: { status: string; message: string } | null;
  /** What the Google Calendar guest removal answered ("removed from 2 event(s)", "skipped: ..."). */
  calendarGuest?: string | null;
  /** The class still has a learner. */
  classHasLearners: boolean;
  /** The class was set to Cancelled by this request. */
  classCancelled: boolean;
  /** Calendar events removed for a cancelled class, as text ("removed 2", "skipped: ..."). */
  classCalendar?: string | null;
  /** The SkillsFuture Credit claim check: each claim's outcome and the learner's email (null: not checked). */
  sfc?: WithdrawalSfcResult | null;
}

/** A learner can only be withdrawn by the form from a class that has not started. */
export function withdrawalBlocker(input: { found: boolean; startDate: string | null; today: string; inClass: boolean; everInClass: boolean }): string | null {
  if (!input.found) return 'The class was not found in the LMS';
  if (!input.inClass && !input.everInClass) return 'The learner is not in this class';
  if (input.inClass && (!input.startDate || input.startDate <= input.today)) {
    return 'The class has already started: staff decide the withdrawal on Reschedule & Cancel';
  }
  return null;
}

/** One line for the storefront's Withdrawal Requests grid and the TMS Learner requests page (What happened). */
export function withdrawalSummary(o: WithdrawalOutcome): string {
  const parts = [
    o.alreadyRemoved
      ? `Already off class ${o.runId} in the LMS.`
      : `Removed from class ${o.runId} in the LMS (off the Admin Calendar).`,
  ];
  if (o.calendarGuest && !o.classCancelled) parts.push(`Google Calendar guest ${o.calendarGuest}.`);
  if (o.classCancelled) {
    parts.push(`Class ${o.runId} had no learner left and was cancelled${o.classCalendar ? `; calendar events ${o.classCalendar}` : ''}.`);
  } else if (!o.classHasLearners) {
    parts.push(`Class ${o.runId} has no learner left.`);
  }
  if (!o.alreadyRemoved) parts.push(tpgLine(o.tpg));
  if (o.sfc) parts.push(sfcLine(o.sfc));
  return parts.join(' ');
}

/** The TPGateway part of the summary: done, nothing to cancel, or left for staff. */
export function tpgLine(tpg: WithdrawalOutcome['tpg']): string {
  if (tpg?.status === 'synced') return `TPGateway: ${tpg.message}.`;
  if (tpg?.status === 'skipped_no_enrolment_id' || tpg?.status === 'not_found') return 'TPGateway: no enrolment to cancel.';
  return `TPGateway enrolment NOT cancelled${tpg?.message ? ` (${tpg.message})` : ''}: cancel it on Reschedule & Cancel.`;
}
