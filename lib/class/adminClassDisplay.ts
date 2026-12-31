import { ADMIN_CALENDAR_STATUSES, adminCalendarStatus } from '../calendar/myCalendarRule';
import { STOREFRONT_MODE_LABEL, classHasEnded } from '../storefrontClass/storefrontClassRule';
import type { StorefrontClassView } from '../storefrontClass/storefrontClassStore';
import type { TaggedTrainer } from '../trainers/taggedTrainers';

export type StorefrontClassRow = StorefrontClassView;

/** One Admin Calendar row per class day from `start` to before `end`. */
export function storefrontDayRows(classes: StorefrontClassRow[], start: string, end: string) {
  return classes.flatMap((c) => c.days.map((day, i) => ({
    courseRunUuid: `storefront-${c.site}-${c.runId}`, courseRunId: c.classId, courseCode: c.courseCode, courseTitle: c.courseTitle,
    classType: STOREFRONT_MODE_LABEL[c.mode], classStatus: c.cancelled ? 'Cancelled' : c.confirmed ? 'Confirmed' : 'Pending',
    sessionDate: day, startTime: c.startTime, endTime: c.endTime, dayNumber: i + 1, allSessionDates: c.days,
    numLearners: c.learners.length, hasLearners: c.learners.length > 0, classEnded: classHasEnded(c),
    taggedTrainers: c.confirmed && c.trainer ? [{ name: c.trainer.name, email: c.trainer.email || null, tags: ['lms'] } as TaggedTrainer] : [],
    storefront: c,
  })).filter((r) => r.sessionDate >= start && r.sessionDate < end));
}

export interface ClassDayEvent {
  courseRunUuid: string; courseRunId: string; courseCode: string; courseTitle: string;
  runStart?: string;
  classType?: string;
  classStatus: string; sessionDate: string; startTime: string; endTime: string;
  dayNumber: number; allSessionDates: string[]; numLearners: number; calendarLearners?: number;
  hasLearners?: boolean; // shown: a learner, and once ended Cancelled or attendance taken (adminCalendarClassShownSql)
  classEnded?: boolean; // the class has ended (SGT): Confirmed or Cancelled only, never Pending
  storedStatus?: string; // course_run.class_status (classStatus is the Admin Calendar status)
  tpgTrainerName?: string; localTrainerName?: string; localTrainers?: Array<{ name: string; email: string }>;
  taggedTrainers?: TaggedTrainer[]; // merged LMS + accepted + TPG trainers with tags
  noSessions?: boolean; // run has no scheduled sessions (all-day block on its start date)
  endDate?: string;
  booking?: import('./classStatusRules').BookingTarget;
  displayOnly?: 'booking' | 'storefront';
  pendingReason?: string;
  courseType?: string;
  calendarBookings?: { key: string; emails: string[]; end: string; seats: number }[];
  provisionalBookingCount?: number;
  provisionalBookingContacts?: { name: string; email: string }[];
  tentativeBookings?: import('@/lib/class/tentativeClassBooking').TentativeClassBooking[];
  cancelledBookingRun?: { uuid: string; id: string };
  storefront?: StorefrontClassRow; // a non-WSQ (C-code) class of the storefront (lib/storefrontClass/storefrontClassRule.ts)
}

// A class's ASSIGNED trainer: assigned on the TMS (course_run_trainer), else the trainer on
// SSG TPGateway. A trainer who only accepted an invitation is not assigned yet.
export const assignedTrainersOf = (ts: TaggedTrainer[] | undefined): TaggedTrainer[] => {
  const list = ts || [];
  const tms = list.filter((t) => t.tags.includes('lms'));
  return tms.length ? tms : list.filter((t) => t.tags.includes('tpg'));
};

/** Show why an unmatched booking defaults to Pending. */
export function provisionalReason(booking: {
  ambiguous?: boolean; linked: boolean; startDate: string;
  supportTo?: string; renewalStatus?: string;
}): string {
  const reason = booking.ambiguous
    ? 'Multiple scheduled runs match this booking. The correct run needs to be identified.'
    : booking.linked
      ? 'The linked run has no matching active schedule for these dates.'
      : 'No matching scheduled course run was found in TMS for this start date.';
  const info = booking.supportTo && booking.supportTo < booking.startDate
    ? ['WSQ support through ' + booking.supportTo + '.', booking.renewalStatus && 'Renewal status is ' + booking.renewalStatus + '.']
    : [];
  return [reason, ...info].filter(Boolean).join(' ');
}

/** Single visibility and colour rule for both admin surfaces. End is exclusive. */
export function adminClassDisplay(days: ClassDayEvent[], start: string, end: string): ClassDayEvent[] {
  return days.flatMap(r => {
    if (r.sessionDate >= end || (r.endDate || r.sessionDate) < start) return [];
    const tentative = Boolean(r.tentativeBookings?.length) && !r.hasLearners && !r.classEnded;
    const visibleStatus = adminCalendarStatus({
      classStatus: r.classStatus,
      hasLearners: tentative || Boolean(r.provisionalBookingCount) || (r.hasLearners ?? r.numLearners > 0),
      hasTrainer: !tentative && !r.provisionalBookingCount && assignedTrainersOf(r.taggedTrainers).length > 0,
      ended: r.classEnded === true,
    });
    if (!visibleStatus) return [];
    // Keep an explicit staff selection visible in both filters. Ended classes retain their attendance rule.
    const status = !r.classEnded && r.classStatus === 'Unconfirmed' ? 'Unconfirmed' : visibleStatus;
    return [{
      ...r, storedStatus: r.storedStatus ?? r.classStatus, classStatus: status,
      statusOrder: ADMIN_CALENDAR_STATUSES.indexOf(status),
      displayOnly: r.storefront ? 'storefront' as const : r.displayOnly,
      pendingReason: status !== 'Pending' ? undefined : r.pendingReason ||
        (tentative ? 'Tentative booking awaiting learner registration.' :
          r.provisionalBookingCount ? 'Storefront booking awaiting a matching learner record.' : undefined),
    }];
  });
}

export function upcomingWindow(days: number, now = new Date()) {
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const end = new Date(Date.parse(today) + (days + 1) * 86400000).toISOString().slice(0, 10);
  return { today, end };
}

/** Calendar has a row per teaching day. Upcoming has one per class starting in the window.
 * Keep today's tentative reservations visible, as in the original Upcoming list. */
export function upcomingByClass(days: ClassDayEvent[], today: string) {
  const classes = new Map<string, ClassDayEvent>();
  for (const day of days) {
    const start = day.runStart || day.allSessionDates[0] || day.sessionDate;
    if (start < today || (start === today && !day.tentativeBookings?.length && day.displayOnly !== 'booking')) continue;
    if (!classes.has(day.courseRunUuid)) classes.set(day.courseRunUuid, day);
  }
  return classes;
}
