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
  /** TPGateway refused to move the enrolment and a new one was made: what was done, as one sentence. */
  reEnrolNote?: string | null;
}

/**
 * TPGateway answered and refused to move the enrolment ('error'): a new enrolment is made on the new
 * course run. No enrolment found in the TMS ('not_found') is not a refusal: nothing to re-create.
 */
export function shouldReEnrol(tpgStatus: string | null | undefined): boolean {
  return tpgStatus === 'error';
}

/** The employer of an SSG enrolment on record (raw TPGateway data), for the new enrolment. Null when not complete. */
export function employerFromSsgRecord(raw: unknown): { uen: string; contactName: string; contactEmail: string; contactNumber: string } | null {
  const r: any = raw && typeof raw === 'object' ? raw : null;
  const e = r?.employer ?? r?.trainee?.employer ?? r?.enrolment?.employer ?? r?.enrolment?.trainee?.employer;
  const uen = String(e?.uen ?? '').trim();
  if (!uen) return null;
  const c = e?.contact ?? {};
  const phone = c?.contactNumber;
  const number = String((phone && typeof phone === 'object' ? phone.phoneNumber : phone) ?? '').replace(/\D/g, '');
  const contactName = String(c?.fullName ?? '').trim();
  const contactEmail = String(c?.emailAddress ?? '').trim();
  if (!contactName || !contactEmail || !number) return null;
  return { uen, contactName, contactEmail, contactNumber: number };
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
  if (o.reEnrolNote) parts.push(o.reEnrolNote);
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
