/**
 * A class that has just got a confirmed learner always gets its trainer invitation (user rule,
 * 2026-12-30: "make sure it is auto trigger when new class are created with confirmed learner").
 *
 * The enrolment paths call inviteTrainerForClassSoon themselves (./trainerInvitationTrigger.ts), but
 * that call can miss a class: the learner's SSG enrolment is read before the class is in the TMS (18
 * classes in the 60 days to 2026-12-30), the learner comes in by a path that does not call it (class
 * import, auto-create learners, the external APIs), the app restarts in the seconds before the call
 * runs, or Gmail refuses the send. ./newClassInviteWatcher.ts looks for such classes every few
 * minutes, whatever path made them, and runs the same event trigger.
 *
 * It looks at what is new only: the class or its confirmed learner was recorded in the last week, so
 * switching the job on, or a deploy, never sends a burst for an old backlog. A class that was ever
 * invited, or whose staff alert (nobody left to invite) went out, is left to the expiry job, the
 * trainer's answer and the Monday check. SQL text only: no database access here.
 */
import { calendarWsqCourseSql } from '../calendar/myCalendarRule';

/** How often the app looks. */
export const NEW_CLASS_INVITE_EVERY_MS = 5 * 60_000;
/** After a failed look (database busy, a table this tenant does not have). */
export const NEW_CLASS_INVITE_RETRY_MS = 30 * 60_000;
/** A learner recorded this recently is left to the enrolment path, which may still be undoing a refused enrolment. */
export const NEW_LEARNER_SETTLE_MINUTES = 5;
/** New = the class or its confirmed learner was recorded within this many days. */
export const NEW_CLASS_LOOKBACK_DAYS = 7;
/** At most this many classes a pass; the rest follow on the next one. */
export const NEW_CLASS_INVITE_LIMIT = 20;

/**
 * The classes to invite for now: id, course_run_id. `hasTrainerSql` = resolveClassHasTrainerSql(pool, 'cr').
 * Funded classes only: a non-WSQ (C-code) class is staffed on ai-mms.
 */
export function newClassesToInviteSql(hasTrainerSql: string): string {
  const settled = (createdAt: string) => `${createdAt} <= NOW() - INTERVAL '${NEW_LEARNER_SETTLE_MINUTES} minutes'`;
  const isNew = (createdAt: string) =>
    `GREATEST(${createdAt}, cr.created_at) > NOW() - INTERVAL '${NEW_CLASS_LOOKBACK_DAYS} days'`;
  return `SELECT cr.id::text AS id, cr.course_run_id
      FROM course_run cr
     WHERE cr.start_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
       AND COALESCE(cr.is_deleted, false) = false
       AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
       AND COALESCE(cr.invitation_paused, false) = false
       AND cr.course_run_id ~ '^[0-9]{5,10}$'
       AND cr.exhausted_alert_sent_at IS NULL
       AND (EXISTS (SELECT 1 FROM enrollment e
                     WHERE e.course_run_id = cr.id AND LOWER(COALESCE(e.enrolment_status, '')) = 'confirmed'
                       AND ${settled('e.created_at')} AND ${isNew('e.created_at')})
         OR EXISTS (SELECT 1 FROM ssg_enrolment_record s
                     WHERE s.course_run_id = cr.course_run_id AND LOWER(COALESCE(s.status, '')) = 'confirmed'
                       AND ${settled('s.created_at')} AND ${isNew('s.created_at')}))
       AND NOT EXISTS (SELECT 1 FROM trainer_invitation t WHERE t.course_run_id = cr.id)
       AND ${calendarWsqCourseSql('cr')}
       AND NOT ${hasTrainerSql}
     ORDER BY cr.start_date, cr.course_run_id
     LIMIT ${NEW_CLASS_INVITE_LIMIT}`;
}
