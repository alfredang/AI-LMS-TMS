/**
 * Attendance tally follow-up (user rule, 2026-12-17: "if [e-attendance, manual attendance and SSG
 * enrolment] does not tally, just need to send an email to the trainer at 11AM to follow up and cc
 * to the operation team").
 *
 * Every day at 11 AM SGT (job `attendance_tally_followup`), for each funded class with a session that
 * has started today, the three figures of every started session are compared:
 *   - SSG enrolment: learners Confirmed on TPGateway for the run (`ssg_enrolments`);
 *   - SSG e-attendance: learners SSG has present for the session (read from SSG at the time);
 *   - manual attendance: learners present on Manual Attendance by their QR check-in or the trainer's mark.
 * When any session's three figures differ, the class's trainers (assigned on the TMS) get one email,
 * Cc the template's Cc and the Operations team; with no trainer it goes To the Operations team.
 * Once per class per day. Template: Order Enrolment Emails → `attendance_tally_followup`.
 *
 * Pure (no database) so it can be unit tested; the job is lib/attendance/attendanceTallyFollowup.ts.
 */

export const ATTENDANCE_TALLY_TEMPLATE = 'attendance_tally_followup';

export interface SessionTally {
  label: string;
  enrolled: number;
  eAttendance: number;
  manual: number;
}

/** The three figures agree. */
export function sessionTallies(t: SessionTally): boolean {
  return t.enrolled === t.eAttendance && t.eAttendance === t.manual;
}

/** Sessions whose figures differ: an empty list means nothing to follow up. */
export function untalliedSessions(sessions: SessionTally[]): SessionTally[] {
  return sessions.filter((s) => !sessionTallies(s));
}

/** 'HH:MM' (or 'H:MM') to minutes after midnight; null when unreadable. */
function minutes(value: unknown): number | null {
  const m = String(value ?? '').match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Has today's session started by `nowHhmm` (Singapore time)? A session with no readable start time
 * counts as started. Only started sessions are compared: an afternoon session has no attendance at 11 AM.
 */
export function sessionStartedBy(startTime: unknown, nowHhmm: string): boolean {
  const start = minutes(startTime);
  const now = minutes(nowHhmm);
  return start === null || now === null || start <= now;
}

/** da_escalation_log key: one follow-up per class per day. */
export const attendanceTallyKey = (runUuid: string) => `attendance_tally:${runUuid}`;

/**
 * To the trainers; with no trainer, To the Operations team. Cc: the template's Cc plus the Operations
 * team, each address once and never one that is already To.
 */
export function attendanceTallyRecipients(
  trainers: string[], templateCc: string[], operations: string[],
): { to: string[]; cc: string[] } {
  const clean = (list: string[]) => [...new Set(list.map((a) => a.trim().toLowerCase()).filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)))];
  const to = clean(trainers).length ? clean(trainers) : clean(operations);
  const cc = clean([...templateCc, ...operations]).filter((a) => !to.includes(a));
  return { to, cc };
}
