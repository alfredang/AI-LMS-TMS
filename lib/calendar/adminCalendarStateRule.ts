import { isStorefrontCourseCode } from './myCalendarRule';

/**
 * The TMS Admin Calendar comes first, Google Calendar follows it (user rule, 2026-12-25: "we are now
 * TMS admin calendar driven, not Google Calendar driven"). Every "calendar" tick, count, button and
 * check in the portal says whether a class is on the ADMIN CALENDAR (adminCalendarClassShownSql in
 * myCalendarRule.ts); none reads Google Calendar to answer. Google is only written, from the class.
 *
 * Pure module (no DB import): safe for API routes and client components.
 */
export type AdminCalendarGap = 'other_calendar' | 'class_removed' | 'not_enrolled' | 'not_shown';

export interface AdminCalendarState {
  onCalendar: boolean;
  /** Why the class is not on the Admin Calendar; null when it is. */
  gap: AdminCalendarGap | null;
}

export function adminCalendarState(input: {
  /** adminCalendarClassShownSql for the class. */
  shown: boolean;
  courseCode?: string | null;
  /** The class is not in the TMS, or was deleted. */
  removed?: boolean;
  /** The learner holds a TPGateway enrolment ID. */
  enrolled?: boolean;
}): AdminCalendarState {
  if (input.removed) return { onCalendar: false, gap: 'class_removed' };
  if (input.shown) return { onCalendar: true, gap: null };
  // Non-WSQ (C-code) classes are scheduled on the storefront's own admin calendar.
  if (isStorefrontCourseCode(input.courseCode)) return { onCalendar: false, gap: 'other_calendar' };
  return { onCalendar: false, gap: input.enrolled ? 'not_shown' : 'not_enrolled' };
}

/** Short text for a table cell. */
export const ADMIN_CALENDAR_GAP_LABEL: Record<AdminCalendarGap, string> = {
  other_calendar: 'Non-WSQ',
  class_removed: 'No class',
  not_enrolled: 'Not enrolled',
  not_shown: 'Not on calendar',
};

/** What staff should know or do about it. */
export const ADMIN_CALENDAR_GAP_HELP: Record<AdminCalendarGap, string> = {
  other_calendar: 'A non-WSQ class is managed on the website\'s own admin calendar, not on the TMS Admin Calendar.',
  class_removed: 'The class is not in the TMS, or it was deleted.',
  not_enrolled: 'No learner of this class is enrolled on TPGateway yet. The class shows on the Admin Calendar once one is.',
  not_shown: 'The class is not on the Admin Calendar yet. Use Sync Admin Calendar.',
};

/** Why a guest may not be changed on Google Calendar alone; null when Google only follows the class. */
export function classGuestRefusal(action: 'add' | 'remove', onClass: boolean): string | null {
  if (action === 'add' && !onClass) return 'This person is not on the class in the TMS. Add them to the class first; Google Calendar then follows.';
  if (action === 'remove' && onClass) return 'This person is still on the class in the TMS. Take them off the class; Google Calendar then follows.';
  return null;
}
