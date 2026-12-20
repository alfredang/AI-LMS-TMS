/**
 * A learner who attended the class is never cancelled or removed by accident (user rule, 2026-12-20).
 *
 * "Attended" = marked present in at least one session of the run, by any source (QR check-in, the
 * trainer's mark, or the SSG e-attendance tick). For such a learner:
 *   - the TPGateway enrolment is not cancelled, and
 *   - the TMS enrolment is not set to Admin Removed (which also takes their attendance marks away),
 * unless staff say so explicitly (`force: true` / `allowAttended: true`): the one real case is
 * cancelling an enrolment to re-create it under another sponsor, which staff do on purpose.
 * Nothing automatic may pass the override: a Cancelled SSG enrolment only describes the TPGateway
 * record (see classMemberSql), it is never a reason to take an attended learner off the class.
 *
 * 2026-12-19: CHONG ENG SOON (run 1324010) took SSG e-attendance on day 1, his enrolment
 * ENR-2612-070697 was cancelled that afternoon, and the trainer's attendance page then removed him
 * from the TMS class without asking anyone.
 */
export const LEARNER_ATTENDED_CODE = 'LEARNER_ATTENDED';

export interface AttendedCheck {
  /** Sessions of the run the learner is marked present in; null = could not be read. */
  presentSessions: number | null;
  /** Explicit staff override. */
  override?: boolean;
}

/** True when the cancel / removal must be refused. An unreadable count never blocks (fail open, logged by the caller). */
export function cancelBlockedByAttendance({ presentSessions, override }: AttendedCheck): boolean {
  if (override === true) return false;
  return typeof presentSessions === 'number' && presentSessions > 0;
}

export function attendedBlockMessage(who: string, presentSessions: number, what: 'cancel' | 'remove' = 'cancel'): string {
  const sessions = `${presentSessions} session${presentSessions === 1 ? '' : 's'}`;
  const act = what === 'cancel' ? 'Enrolment not cancelled' : 'Learner not removed';
  return `${act}: ${who || 'this learner'} is marked present in ${sessions} of this class. ` +
    `A learner who attended is kept on the class and on TPGateway. To go ahead anyway (for example to re-create the enrolment under another sponsor), confirm the override.`;
}
