/**
 * When a class gets its trainer invitation at once (user rule, 2026-12-17):
 *
 *   "When a new class is created in the TMS, either from a Direct Application or a website order,
 *    it has to have a course run ID, and AUTO trigger to invite the approved trainer to take the
 *    class. If an existing class has no trainer yet, also AUTO trigger to invite the next approved
 *    trainer. If no trainer is assigned after all the trainers were invited, send an escalation
 *    email to the Training team and Cc the Operations team."
 *
 * The invitation itself walks the course's approved trainers in order (lib/trainerInvitationSender.ts);
 * this rule only says when to start one, so a class never has two invitations out at once: a
 * pending invitation is answered (accept / decline) or expires after a week (7 days), and only then is the
 * next approved trainer invited. Pure: no database.
 */
export const TRAINER_INVITATION_TASK_ID = 'auto_send_trainer_invitations';

/**
 * The two triggers of the Trainer Assignment Agentic Flow (user rule, 2026-12-17):
 *
 *   "There are two ways to trigger the trainer invitation. Event trigger: once a new class is
 *    created, or a new learner is added to an existing class with no confirmed trainer. Another way
 *    is to schedule trigger, every Monday, check the next 3 weeks upcoming classes, if the class has
 *    no confirmed trainer, trigger the Trainer Assignment subflow."
 *
 * Event: lib/trainers/trainerInvitationTrigger.ts (inviteTrainerForClassSoon on every enrolment path).
 * Schedule: job auto_send_trainer_invitations, Mondays 10 AM SGT, classes starting in the next
 * 21 days (the job's Days ahead in Scheduler). Both run the same subflow (inviteDecision below).
 */
export const TRAINER_INVITATION_CRON = '0 10 * * 1';
/** The Monday sweep looks 3 weeks ahead. */
export const TRAINER_INVITATION_WINDOW_DAYS = 21;

export interface InviteCheck {
  /** SSG course run ID of the class. A class without one is not invited: the trainer must be put on TPGateway. */
  courseRunId: string | null;
  cancelledOrDeleted: boolean;
  /** The class has ended (SGT). */
  ended: boolean;
  hasLearners: boolean;
  hasTrainer: boolean;
  pendingInvitation: boolean;
  invitationsPaused: boolean;
}

export type InviteDecision =
  | { invite: true }
  | { invite: false; reason: 'no_course_run_id' | 'cancelled' | 'ended' | 'no_learners' | 'has_trainer' | 'invitation_pending' | 'paused' };

export const isSsgCourseRunId = (v: unknown): boolean => /^\d{5,10}$/.test(String(v ?? '').trim());

export function inviteDecision(c: InviteCheck): InviteDecision {
  if (!isSsgCourseRunId(c.courseRunId)) return { invite: false, reason: 'no_course_run_id' };
  if (c.cancelledOrDeleted) return { invite: false, reason: 'cancelled' };
  if (c.ended) return { invite: false, reason: 'ended' };
  if (c.invitationsPaused) return { invite: false, reason: 'paused' };
  if (c.hasTrainer) return { invite: false, reason: 'has_trainer' };
  if (!c.hasLearners) return { invite: false, reason: 'no_learners' };
  if (c.pendingInvitation) return { invite: false, reason: 'invitation_pending' };
  return { invite: true };
}

/** SQL (course_run alias `cr`): a pending invitation is out for the class. */
export const pendingInvitationSql = (cr = 'cr') =>
  `EXISTS (SELECT 1 FROM trainer_invitation ti WHERE ti.course_run_id = ${cr}.id AND ti.status = 'pending')`;

/**
 * No answer: one reminder after 3 days, the next trainer after 7 (user rules, 2026-12-17: "if the
 * default trainer did not accept within a week, then send the invitation to the next trainer";
 * "after the invite sent to a new trainer, the invitation link will expire in 7 days, send a
 * reminder to the trainer 3 days later if the trainer did not respond. Invite and Remind via email
 * and whatsapp"). Applies to every invitation, the default trainer's included, for new classes and
 * for existing classes with no confirmed trainer. Replaces the earlier Thursday reminder.
 *
 *   - Invitation: email (Trainer Invitation Email) and WhatsApp. It states the last day to answer
 *     (`invitationAnswerBy`) and the day its links expire (`invitationExpiresOn`).
 *   - Reminder: once, on the 3rd day after the day it was sent (SGT dates: sent on a Monday, reminded
 *     on Thursday), by job auto_remind_trainer_invitations (daily 10 AM SGT), to the same trainer with
 *     the same Accept / Decline links, by email and WhatsApp. Never twice (`reminder_count`).
 *   - Expiry: a pending invitation expires on the 7th day after the day it was sent (sent on a Monday,
 *     it expires the next Monday). Job expire_trainer_invitations (daily 9:30 AM SGT) expires it, its
 *     links stop working, and the next approved trainer is invited at once. The Monday sweep applies
 *     the same rule first. Declined is never waited for: the next trainer is invited at once.
 */
export const INVITATION_REMINDER_CRON = '0 10 * * *';
/** Days after the invitation day on which the one reminder goes out. */
export const INVITATION_REMINDER_AFTER_DAYS = 3;
/** Days a trainer has to answer an invitation before the next trainer is invited. */
export const INVITATION_ANSWER_DAYS = 7;
/** The daily expiry job: 9:30 AM SGT, before the 10 AM jobs. */
export const INVITATION_EXPIRY_CRON = '30 9 * * *';
export const INVITATION_EXPIRY_TASK_ID = 'expire_trainer_invitations';
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Monday 00:00 SGT of the week `now` is in, as a UTC instant. */
export function sgtWeekStart(now: Date): Date {
  const sgt = new Date(now.getTime() + SGT_OFFSET_MS);
  const midnight = Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), sgt.getUTCDate());
  const sinceMonday = (sgt.getUTCDay() + 6) % 7;
  return new Date(midnight - sinceMonday * DAY_MS - SGT_OFFSET_MS);
}

/** 00:00 SGT of the day `now` is in, as a UTC instant. */
export function sgtDayStart(now: Date): Date {
  const sgt = new Date(now.getTime() + SGT_OFFSET_MS);
  return new Date(Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), sgt.getUTCDate()) - SGT_OFFSET_MS);
}

/** A pending invitation expires (and the next trainer is invited) from the 7th day after it was sent (SGT). */
export function invitationExpired(i: { status: string; sentAt: Date; now: Date }): boolean {
  if (i.status !== 'pending') return false;
  return sgtDayStart(i.now).getTime() >= sgtDayStart(i.sentAt).getTime() + INVITATION_ANSWER_DAYS * DAY_MS;
}

/**
 * A pending invitation gets its one reminder from the 3rd day after the day it was sent (SGT), when it
 * has not been reminded yet and has not expired.
 */
export function invitationDueReminder(i: { status: string; sentAt: Date; now: Date; reminderCount?: number | null }): boolean {
  if (i.status !== 'pending' || Number(i.reminderCount || 0) > 0) return false;
  if (invitationExpired(i)) return false;
  return sgtDayStart(i.now).getTime() >= sgtDayStart(i.sentAt).getTime() + INVITATION_REMINDER_AFTER_DAYS * DAY_MS;
}

/** The day the invitation's links stop working: the 7th day after it was sent (00:00 SGT, as a UTC instant). */
export function invitationExpiresOn(sentAt: Date): Date {
  return new Date(sgtDayStart(sentAt).getTime() + INVITATION_ANSWER_DAYS * DAY_MS);
}

/** The last day to answer: the day before the invitation expires (00:00 SGT, as a UTC instant). */
export function invitationAnswerBy(sentAt: Date): Date {
  return new Date(invitationExpiresOn(sentAt).getTime() - DAY_MS);
}

/** An SGT calendar day for emails and WhatsApp, e.g. "Monday, 21 Dec 2026". */
export function formatSgtDay(day: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Singapore', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
  }).format(day);
}

/** SQL form of invitationExpired for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationExpiredSql = (ti = 'ti') =>
  `(${ti}.sent_at AT TIME ZONE 'Asia/Singapore')::date + ${INVITATION_ANSWER_DAYS}
     <= (NOW() AT TIME ZONE 'Asia/Singapore')::date`;

/** SQL form of invitationDueReminder for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationDueReminderSql = (ti = 'ti') =>
  `((${ti}.sent_at AT TIME ZONE 'Asia/Singapore')::date + ${INVITATION_REMINDER_AFTER_DAYS}
       <= (NOW() AT TIME ZONE 'Asia/Singapore')::date
     AND COALESCE(${ti}.reminder_count, 0) = 0
     AND NOT (${invitationExpiredSql(ti)}))`;
