/**
 * Class Reschedule workflow, the WSQ half (user request 2026-12-20): what the storefront (ai-mms)
 * is told after a learner is moved to another class. Pure: no database, no network.
 * The flow is drawn in ai-mms: Agentic Workflows → Training → Reschedule.
 */

export interface RescheduleOutcome {
  currentRunId: string;
  targetRunId: string;
  /** The learner was already in the target class and not in the current one (a repeated request). */
  alreadyMoved: boolean;
  calendarSynced: boolean;
  /** The target class had a trainer before the move. */
  targetHasTrainer: boolean;
  /** What the Trainer Assignment trigger answered for the target class, when it had no trainer. */
  trainerInvite?: string | null;
  /** The old class still has a learner. */
  oldClassHasLearners: boolean;
  /** The old class was set to Cancelled by this request. */
  oldClassCancelled: boolean;
  /** Calendar events removed for a cancelled old class, as text ("removed 2", "skipped: ..."). */
  oldClassCalendar?: string | null;
}

/** An emptied old class is cancelled unless it is cancelled already or has ended. */
export function shouldCancelOldClass(input: { hasLearners: boolean; classStatus: string | null | undefined; ended: boolean }): boolean {
  if (input.hasLearners || input.ended) return false;
  return String(input.classStatus ?? '').trim().toLowerCase() !== 'cancelled';
}

/** One line for the storefront's Reschedule Requests grid (What Happened). */
export function rescheduleSummary(o: RescheduleOutcome): string {
  const parts = [
    o.alreadyMoved
      ? `Already in class ${o.targetRunId} in the LMS.`
      : `Moved from class ${o.currentRunId} to ${o.targetRunId} in the LMS.`,
  ];
  if (!o.calendarSynced && !o.alreadyMoved) parts.push('Google Calendar guests not updated yet: check the class calendar.');
  if (!o.targetHasTrainer) {
    parts.push(`The new class has no trainer: Trainer Assignment ${o.trainerInvite ? `(${o.trainerInvite})` : 'started'}.`);
  }
  if (o.oldClassCancelled) {
    parts.push(`Old class ${o.currentRunId} had no learner left and was cancelled${o.oldClassCalendar ? `; calendar events ${o.oldClassCalendar}` : ''}.`);
  } else if (!o.oldClassHasLearners) {
    parts.push(`Old class ${o.currentRunId} has no learner left.`);
  }
  return parts.join(' ');
}
