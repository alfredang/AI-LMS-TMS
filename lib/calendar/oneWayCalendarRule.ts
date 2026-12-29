/**
 * Google Calendar is written by the TMS, never read back into it (user rule, 2026-12-14).
 *
 * The class data lives in the TMS (WSQ, CASL and IBF courses) and in the storefront
 * (ai-mms, non-WSQ courses). Each creates and edits its own Google Calendar events;
 * nothing a person changes on Google Calendar (a guest added, a [VIRTUAL] tag typed in
 * a title, a different Meet room) changes a class, a learner list or a Meet link here.
 *
 * What still reads Google, and why it is not a sync: finding the class's own event so
 * no second one is created (ensureClassCalendarEvent), reading back the Meet room the
 * TMS itself asked Google to create (planClassMeet), and showing the guest list.
 *
 * Since 2026-12-21 there is no switch that brings a pull back (user rule: "there should not be
 * any auto sync of Google Calendar to the TMS in the system any more"): the guest import, the
 * daily sync's class_type / Meet link writes, the Sync from Calendar tool and the storefront
 * sync's trainer-from-calendar fallback are deleted, with the five scheduled calendar jobs.
 * GOOGLE_TO_TMS_SYNC is the constant new code checks; tests/one-way-calendar-rule.test.ts
 * fails if a pull or a scheduled calendar job comes back.
 *
 *   - lmsHandlesStorefrontOrder(code): only TGS- course codes get a calendar event from a
 *     storefront order here. A non-WSQ (C-code) order is formed into a class by the
 *     storefront, which sends that class to the Admin Calendar (lib/storefrontClass,
 *     2026-12-28), so the TMS skips the order by default; MMS_CALENDAR_HANDLE_NON_WSQ=true hands such orders back to the TMS.
 *
 * Pure module (no DB import).
 */
type Env = Record<string, string | undefined>;

/** Nothing on Google Calendar is ever copied into the TMS. Not configurable. */
export const GOOGLE_TO_TMS_SYNC = false as const;

/** Scheduler jobs that synced Google Calendar on a timer. All removed; none may come back. */
export const REMOVED_CALENDAR_SYNC_JOBS = [
  'sync_google_calendar',
  'sync_trainers_to_calendar',
  'auto_add_today_enrolments_to_calendar',
  'import_calendar_learners',
  'mms_registration_calendar',
] as const;

/** A funded (SSG) course: WSQ, CASL and IBF courses all carry a TGS- code. */
export function isFundedCourseCode(code: string | null | undefined): boolean {
  return /^TGS-/i.test((code || '').trim());
}

export function lmsHandlesStorefrontOrder(code: string | null | undefined, env: Env = process.env): boolean {
  if (isFundedCourseCode(code)) return true;
  // Non-WSQ orders belong to the storefront's calendar, which creates their events itself since
  // 2026-12-14. A tenant whose storefront does not can hand them back to the TMS.
  return (env.MMS_CALENDAR_HANDLE_NON_WSQ || '').trim().toLowerCase() === 'true';
}
