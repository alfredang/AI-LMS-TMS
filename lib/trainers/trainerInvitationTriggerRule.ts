/**
 * When a class gets its trainer invitation at once (user rule, 2026-12-17):
 *
 *   "When a new class is created in the TMS, either from a Direct Application or a website order,
 *    it has to have a course run ID, and AUTO trigger to invite the approved trainer to take the
 *    class. If an existing class has no trainer yet, also AUTO trigger to invite the next approved
 *    trainer. If no trainer is assigned after all the trainers were invited, send an escalation
 *    email to the Training team and Cc the Operations team."
 *
 * The invitation itself walks the course's approved trainers in stages (./invitationStageRule.ts,
 * user rule, 2026-12-29: default trainer, starred, unstarred, default last trainer), sent by
 * lib/trainerInvitationSender.ts; this rule only says when to start a stage: while any invitation is
 * pending the class waits, and once every invitation of the stage was declined or expired (after 7
 * days; the default last trainer's on the day before the class) the next stage is invited. Pure: no
 * database.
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
 * 14 days that still have no confirmed trainer (the job's Days ahead in Scheduler).
 *
 * The event is the preferred trigger (user rule, 2026-12-29: "it should be preferred to be event
 * trigger, when there is a new class, auto trigger to send the invite to the trainer. On Monday, only
 * search for those classes still without the confirmed trainer ... limit to the next 14 days"): it
 * invites however far ahead the class is, and so do the later stages after a decline or an expiry.
 * Days ahead limits the Monday sweep only. Both run the same subflow (inviteDecision below).
 */
export const TRAINER_INVITATION_CRON = '0 10 * * 1';
/** The Monday sweep looks this many days ahead; the event trigger has no limit. */
export const TRAINER_INVITATION_WINDOW_DAYS = 14;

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
 * No answer: one reminder after 3 days, the next stage after 7 (user rules, 2026-12-17: "if the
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
 *     links stop working, and the next stage is invited at once (./invitationStageRule.ts). The Monday
 *     sweep applies the same rule first. A stage whose trainers have all declined is not waited for.
 *   - The default last trainer is the exception (user rule, 2027-01-01, replacing the 7 days of
 *     2026-12-25): "repeated reminders to the Default Last Trainer until he decline every 3 days, or
 *     one day before class start". Nobody comes after them, so their invitation stays open until the
 *     day before the class starts, reminded whenever 3 days have passed since the last message, until
 *     they accept or decline or the class gets a trainer. On the day before the class it expires and
 *     staff are alerted. Sent on that day or later, it has until the next day. A class with no start
 *     date keeps the 7 days.
 */
export const INVITATION_REMINDER_CRON = '0 10 * * *';
/** Days after the invitation day on which the one reminder goes out; for the default last trainer, the days between reminders. */
export const INVITATION_REMINDER_AFTER_DAYS = 3;
/** Days a trainer has to answer an invitation before the next stage is invited. */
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

/** What decides how long an invitation stays open. */
export interface InvitationTerm {
  /** The invitation of the last stage, to the default last trainer. */
  lastTrainer?: boolean;
  /** The class's first day (course_run.start_date): "2027-01-20", or the Date the driver makes of it. */
  classStart?: Date | string | null;
}
type InvitationTiming = { status: string; sentAt: Date; now: Date } & InvitationTerm;
const daysBetween = (from: Date, to: Date) =>
  Math.floor((sgtDayStart(to).getTime() - sgtDayStart(from).getTime()) / DAY_MS);

/** 00:00 SGT of a class day, or null when there is none. */
function classDay(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  const day = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? new Date(`${v.slice(0, 10)}T00:00:00+08:00`) : new Date(v);
  return Number.isNaN(day.getTime()) ? null : sgtDayStart(day);
}

/**
 * The day the invitation's links stop working (00:00 SGT, as a UTC instant): the 7th day after it was
 * sent; for the default last trainer the day before the class starts, and never before the day after
 * it was sent.
 */
export function invitationExpiresOn(sentAt: Date, term: InvitationTerm = {}): Date {
  const sent = sgtDayStart(sentAt).getTime();
  const start = term.lastTrainer ? classDay(term.classStart) : null;
  return new Date(start ? Math.max(start.getTime() - DAY_MS, sent + DAY_MS) : sent + INVITATION_ANSWER_DAYS * DAY_MS);
}

/** The last day to answer: the day before the invitation expires (00:00 SGT, as a UTC instant). */
export function invitationAnswerBy(sentAt: Date, term: InvitationTerm = {}): Date {
  return new Date(invitationExpiresOn(sentAt, term).getTime() - DAY_MS);
}

/** A pending invitation expires from its expiry day (SGT): invitationExpiresOn. */
export function invitationExpired(i: InvitationTiming): boolean {
  return i.status === 'pending' && sgtDayStart(i.now).getTime() >= invitationExpiresOn(i.sentAt, i).getTime();
}

/**
 * A pending invitation that has not expired gets its one reminder from the 3rd day after the day it
 * was sent (SGT); every trainer invited at the same time is reminded. The default last trainer is
 * reminded again each time 3 days have passed since the last reminder, so a day the job missed moves
 * the reminder and never doubles it.
 */
export function invitationDueReminder(i: InvitationTiming & { reminderCount?: number | null; remindedAt?: Date | null }): boolean {
  if (i.status !== 'pending' || invitationExpired(i)) return false;
  if (i.lastTrainer) return daysBetween(i.remindedAt ?? i.sentAt, i.now) >= INVITATION_REMINDER_AFTER_DAYS;
  return Number(i.reminderCount || 0) === 0 && daysBetween(i.sentAt, i.now) >= INVITATION_REMINDER_AFTER_DAYS;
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

const SQL_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
const sqlDay = (at: string) => `(${at} AT TIME ZONE 'Asia/Singapore')::date`;

/** SQL form of invitationExpiresOn: a date. Reads the class's start date itself, so a moved class counts at once. */
export const invitationExpiresOnSql = (ti = 'ti') =>
  `(SELECT CASE WHEN ${lastTrainerInvitationSql(ti)} AND cr_term.start_date IS NOT NULL
                THEN GREATEST(cr_term.start_date::date - 1, ${sqlDay(`${ti}.sent_at`)} + 1)
                ELSE ${sqlDay(`${ti}.sent_at`)} + ${INVITATION_ANSWER_DAYS} END
      FROM course_run cr_term WHERE cr_term.id = ${ti}.course_run_id)`;

/** SQL form of invitationExpired for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationExpiredSql = (ti = 'ti') =>
  `(${SQL_TODAY} >= ${invitationExpiresOnSql(ti)})`;

/** SQL form of invitationDueReminder for trainer_invitation aliased `ti` (status checked by the caller). */
export const invitationDueReminderSql = (ti = 'ti') =>
  `((CASE WHEN ${lastTrainerInvitationSql(ti)}
          THEN ${SQL_TODAY} - ${sqlDay(`COALESCE(${ti}.reminder_sent_at, ${ti}.sent_at)`)} >= ${INVITATION_REMINDER_AFTER_DAYS}
          ELSE COALESCE(${ti}.reminder_count, 0) = 0
           AND ${SQL_TODAY} - ${sqlDay(`${ti}.sent_at`)} >= ${INVITATION_REMINDER_AFTER_DAYS} END)
    AND NOT ${invitationExpiredSql(ti)})`;
