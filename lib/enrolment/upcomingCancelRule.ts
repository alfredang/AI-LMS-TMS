/**
 * Cancel on Admin → Upcoming Enrolment (user request, 2026-12-25): "only for upcoming enrolment, past
 * enrollment should not have cancellation feature". An enrolment can be cancelled there until the end
 * of the class's first day (Singapore date); a class that started before today cannot. A learner marked
 * present is a separate check (attendedCancelRule.ts). Pure.
 */
export const INACTIVE_ENROLMENT_STATUSES = ['admin removed', 'cancelled', 'withdrawn'] as const;

export interface UpcomingCancelInput {
  /** The class's start date, YYYY-MM-DD. */
  startDate: string | null | undefined;
  /** Today in Singapore, YYYY-MM-DD. */
  today: string;
  /** enrollment.enrolment_status. */
  status: string | null | undefined;
}

/** Why the enrolment cannot be cancelled here; null when it can. */
export function upcomingCancelBlocker(input: UpcomingCancelInput): string | null {
  const status = String(input.status || '').trim().toLowerCase();
  if ((INACTIVE_ENROLMENT_STATUSES as readonly string[]).includes(status)) return 'This enrolment is already cancelled.';
  const start = String(input.startDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return 'The class has no start date, so it cannot be cancelled here.';
  if (start < input.today) return 'The class has already started. Only an upcoming enrolment can be cancelled here.';
  return null;
}

export function canCancelUpcoming(input: UpcomingCancelInput): boolean {
  return upcomingCancelBlocker(input) === null;
}

/**
 * An application that is still open enrols the learner again on its next run, so the application is
 * what has to be cancelled: a company application always (its invoice may be shared with colleagues),
 * a Direct Application when the TMS holds no enrolment ID to cancel.
 */
export function upcomingCancelVia(input: {
  hasEnrolmentRef: boolean; companyApplicationId: string | null; confirmedDirectApplication: boolean;
}): 'enrolment' | 'company_application' | 'direct_application' {
  if (input.companyApplicationId) return 'company_application';
  if (!input.hasEnrolmentRef && input.confirmedDirectApplication) return 'direct_application';
  return 'enrolment';
}
