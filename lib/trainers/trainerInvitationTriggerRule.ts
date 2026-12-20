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

/**
 * "Does the class already have a trainer?" for every invitation path (event trigger, Monday sweep,
 * reminder, expiry, the sender's own guard and the exhausted alert): the same definition as the
 * database's Confirmed rule, public.course_run_has_trainer(id)
 * (database/migrations/confirmed_class_needs_trainer.sql) and the Admin Calendar: a trainer on the
 * TMS (course_run_trainer, or the legacy assigned_trainer_* columns) or on TPGateway
 * (tpg_assigned_trainer_*). A class whose only trainer is on TPGateway is Confirmed, so it is not
 * invited. A course default trainer is never put on a class without accepting
 * (database/migrations/default_trainer_is_invited.sql); one already on a class counts like any
 * trainer until released (lib/trainers/releaseUnacceptedDefaultTrainers.ts clears TMS and TPGateway
 * before it invites).
 *
 * `cr` is a course_run alias in scope (server-defined, never user input).
 */
const SQL_ALIAS = /^[a-z_][a-z0-9_]*$/i;
const checkAlias = (alias: string): string => {
  if (!SQL_ALIAS.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  return alias;
};

/** The database function form (needs confirmed_class_needs_trainer.sql). */
export const classHasTrainerFunctionSql = (cr = 'cr') => `public.course_run_has_trainer(${checkAlias(cr)}.id)`;

/** The same three sources inline, for a database without the function. */
export const classHasTrainerFallbackSql = (cr = 'cr') => {
  const a = checkAlias(cr);
  return `(EXISTS (SELECT 1 FROM course_run_trainer crt_has WHERE crt_has.course_run_id = ${a}.id)
      OR ${a}.assigned_trainer_id IS NOT NULL
      OR NULLIF(BTRIM(COALESCE(${a}.assigned_trainer_name, '')), '') IS NOT NULL
      OR ${a}.tpg_assigned_trainer_id IS NOT NULL
      OR NULLIF(BTRIM(COALESCE(${a}.tpg_assigned_trainer_name, '')), '') IS NOT NULL)`;
};

/** SQL boolean: the class aliased `cr` has a trainer (function when present, else the inline twin). */
export const classHasTrainerSql = (cr = 'cr', opts: { dbFunction?: boolean } = {}) =>
  opts.dbFunction === false ? classHasTrainerFallbackSql(cr) : classHasTrainerFunctionSql(cr);

/** Is public.course_run_has_trainer(uuid) in this database? */
export const HAS_TRAINER_FUNCTION_PROBE_SQL =
  `SELECT to_regprocedure('public.course_run_has_trainer(uuid)') IS NOT NULL AS present`;

type Queryable = { query: (sql: string) => Promise<{ rows: any[] }> };
const PROBE_RETRY_MS = 5 * 60 * 1000;
const probeCache: { present?: boolean; at?: number } =
  ((globalThis as any).__classHasTrainerFnProbe ??= {});

/**
 * The has-trainer SQL for this database: the function when it exists (cached for good), else the
 * inline fallback (re-probed after 5 minutes, so a migration applied later is picked up). A failed
 * probe falls back; it never throws.
 */
export async function resolveClassHasTrainerSql(db: Queryable, cr = 'cr'): Promise<string> {
  const fresh = probeCache.present === true || (probeCache.at !== undefined && Date.now() - probeCache.at < PROBE_RETRY_MS);
  if (!fresh) {
    const present = await db.query(HAS_TRAINER_FUNCTION_PROBE_SQL)
      .then((r) => r.rows[0]?.present === true)
      .catch(() => false);
    probeCache.present = present;
    probeCache.at = Date.now();
  }
  return classHasTrainerSql(cr, { dbFunction: probeCache.present === true });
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

/**
 * The default last trainer's invitation (user rule, 2026-12-20: "for the default last trainer, keep
 * reminding every 3 days until the default last trainer decline the invitation"): the course's
 * backup trainer (course.last_trainer_id, the last of the approved list) is the end of the line, so
 * their invitation never expires and is reminded on every 3rd day after it was sent (day 3, 6, 9 ...)
 * until they accept or decline, the class gets a trainer, or the class starts. The invitation row
 * carries the fact (trainer_invitation.last_trainer), set when it is sent.
 */
export const LAST_TRAINER_REMINDER_EVERY_DAYS = 3;

type InvitationTiming = { status: string; sentAt: Date; now: Date; lastTrainer?: boolean | null };
const daysSinceSent = (i: { sentAt: Date; now: Date }) =>
  Math.floor((sgtDayStart(i.now).getTime() - sgtDayStart(i.sentAt).getTime()) / DAY_MS);

/**
 * A pending invitation expires (and the next trainer is invited) from the 7th day after it was sent
 * (SGT). The default last trainer's invitation never expires.
 */
export function invitationExpired(i: InvitationTiming): boolean {
  if (i.status !== 'pending' || i.lastTrainer) return false;
  return daysSinceSent(i) >= INVITATION_ANSWER_DAYS;
}

/**
 * A pending invitation gets its one reminder from the 3rd day after the day it was sent (SGT), when it
 * has not been reminded yet and has not expired. The default last trainer's invitation is due its
 * next reminder every 3 days: the (n+1)th from day 3 x (n+1), so a missed day is caught up once.
 */
export function invitationDueReminder(i: InvitationTiming & { reminderCount?: number | null }): boolean {
  if (i.status !== 'pending') return false;
  const sent = Number(i.reminderCount || 0);
  if (i.lastTrainer) return daysSinceSent(i) >= LAST_TRAINER_REMINDER_EVERY_DAYS * (sent + 1);
  if (sent > 0 || invitationExpired(i)) return false;
  return daysSinceSent(i) >= INVITATION_REMINDER_AFTER_DAYS;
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

/**
 * SQL boolean: the invitation aliased `ti` is the default last trainer's. Read through to_jsonb so
 * a database whose trainer_invitation has no last_trainer column yet answers false, not an error.
 */
export const lastTrainerInvitationSql = (ti = 'ti') =>
  `COALESCE((to_jsonb(${ti}) ->> 'last_trainer')::boolean, false)`;

const sqlDaysSinceSent = (ti: string) =>
  `((NOW() AT TIME ZONE 'Asia/Singapore')::date - (${ti}.sent_at AT TIME ZONE 'Asia/Singapore')::date)`;

/** SQL form of invitationExpired for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationExpiredSql = (ti = 'ti') =>
  `(NOT ${lastTrainerInvitationSql(ti)} AND ${sqlDaysSinceSent(ti)} >= ${INVITATION_ANSWER_DAYS})`;

/** SQL form of invitationDueReminder for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationDueReminderSql = (ti = 'ti') =>
  `(CASE WHEN ${lastTrainerInvitationSql(ti)}
         THEN ${sqlDaysSinceSent(ti)} >= ${LAST_TRAINER_REMINDER_EVERY_DAYS} * (COALESCE(${ti}.reminder_count, 0) + 1)
         ELSE ${sqlDaysSinceSent(ti)} >= ${INVITATION_REMINDER_AFTER_DAYS}
              AND COALESCE(${ti}.reminder_count, 0) = 0
              AND NOT ${invitationExpiredSql(ti)} END)`;
