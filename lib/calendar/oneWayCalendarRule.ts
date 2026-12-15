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
 *   - googleToTmsSyncAllowed(): false. The guest import (importCalendarLearners) and the
 *     daily sync's class_type / Meet link writes (sync-google-calendar) check it.
 *     CALENDAR_PULL_FROM_GOOGLE=true brings the old two-way behaviour back for a tenant.
 *   - lmsHandlesStorefrontOrder(code): only TGS- course codes get a calendar event from a
 *     storefront order here. A non-WSQ (C-code) order is the storefront's to put on its
 *     own calendar (it creates those events itself since 2026-12-14), so the TMS skips it
 *     by default; MMS_CALENDAR_HANDLE_NON_WSQ=true hands such orders back to the TMS.
 *
 * Pure module (no DB import).
 */
type Env = Record<string, string | undefined>;

export function googleToTmsSyncAllowed(env: Env = process.env): boolean {
  return (env.CALENDAR_PULL_FROM_GOOGLE || '').trim().toLowerCase() === 'true';
}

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
