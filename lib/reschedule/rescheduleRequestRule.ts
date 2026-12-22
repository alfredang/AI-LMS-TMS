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

/**
 * The course run was published too recently: TPGateway lists it but does not take enrolments on it
 * for some hours (TGS-407 "Course run not found"). The learner's details are fine, so the request
 * waits and is asked again; it is not a refusal. 2026-12-21: run 1569808, published minutes before.
 * Once SSG has the run it can still say "Enrolment cannot be created prior to the enrolment start
 * date" to an enrolment dated the day it was published: the next day's date is accepted (same run,
 * 22 Dec 2026, although its registration opened on the 21st), so that waits too.
 */
export function runNotReadyOnTpg(message: string | null | undefined): boolean {
  return /TGS-407|course run not found|prior to the enrolment start date/i.test(String(message ?? ''));
}

/**
 * SSG refused the new enrolment because the learner still holds one for the course (user rule
 * 2026-12-21: "SSG does not allow the learner to enrolled twice to the same course"). The old
 * enrolment is then cancelled first and the new one made after it.
 */
export function refusedAsDoubleEnrolment(message: string | null | undefined): boolean {
  return /duplicate|already\s+(?:been\s+|has\s+)?(?:an?\s+)?(?:active\s+)?(?:enrol|exist|regist)|existing enrol/i.test(String(message ?? ''));
}

/**
 * SQL: the learner's enrolment went with its class. Both are Cancelled, so there is no enrolment to
 * move and a new one is made on the new class. A learner who was Withdrawn or Admin Removed, or
 * whose enrolment alone was cancelled while the class runs, is left for staff.
 */
export function cancelledWithClassSql(e = 'e', cr = 'cr'): string {
  if (!/^[a-z_]+$/i.test(e) || !/^[a-z_]+$/i.test(cr)) throw new Error('bad alias');
  return `(LOWER(COALESCE(${e}.enrolment_status, '')) = 'cancelled' AND LOWER(COALESCE(${cr}.class_status::text, '')) = 'cancelled')`;
}

/**
 * The learner's particulars TPGateway already accepted (raw SSG enrolment record), for the new
 * enrolment: SSG needs a date of birth and a phone number, which a TMS account often has not got.
 */
export function traineeFromSsgRecord(raw: unknown): { traineeName?: string; dateOfBirth?: string; contactNumber?: string } {
  const r: any = raw && typeof raw === 'object' ? raw : null;
  const t = r?.enrolment?.trainee ?? r?.trainee;
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const dob = text(t?.dateOfBirth).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3').slice(0, 10);
  const phone = t?.contactNumber;
  const number = text(phone && typeof phone === 'object' ? phone.phoneNumber : phone).replace(/\D/g, '');
  const name = text(t?.fullName);
  return {
    ...(name ? { traineeName: name } : {}),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(dob) ? { dateOfBirth: dob } : {}),
    ...(number ? { contactNumber: number } : {}),
  };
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
