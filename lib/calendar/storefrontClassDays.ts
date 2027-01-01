/**
 * A trainer's non-WSQ classes on the storefront (ai-mms), as calendar class days
 * (/api/calendar/my-events?role=trainer&storefront=1).
 *
 * Which classes: storefrontClassCounts, the trainer clash rule's own test (assigned to the
 * trainer, C-code, at least one learner). The storefront gives the first and last day only,
 * so every day between them is a class day, as in the clash rule.
 *
 * The storefront lists classes that end today or later: past classes are not returned.
 */
import { fetchStorefrontTrainerClasses } from '../trainers/storefrontTrainerClasses';
import { storefrontClassCounts, wholeDaySlots, type StorefrontTrainerClass } from '../trainers/storefrontTrainerClashRule';
import { trainerEmails } from '../trainers/trainerClashRule';

export interface StorefrontClassDay {
  source: 'mms';
  /** The storefront's class ID, e.g. C004172. */
  courseRunId: string;
  courseCode: string;
  courseTitle: string;
  date: string; // YYYY-MM-DD
  /** '' when the storefront has no hours for the class. */
  startTime: string;
  endTime: string;
  dayNumber: number;
  totalDays: number;
  classType: 'Virtual' | 'Physical';
  /** 'Online' for a Virtual class; null = the storefront's feed names no venue. */
  venue: string | null;
  virtualMeetingLink: string | null;
  learnerCount: number;
}

/** The class days inside the window (both ends included), each class once, in date order. */
export function storefrontClassDays(classes: StorefrontTrainerClass[], start: string, end: string): StorefrontClassDay[] {
  const out: StorefrontClassDay[] = [];
  const seen = new Set<string>();
  for (const c of classes) {
    if (!c.classId || seen.has(c.classId) || !storefrontClassCounts(c)) continue;
    seen.add(c.classId);
    const days = wholeDaySlots(c.startDate, c.endDate);
    days.forEach(({ date }, i) => {
      if (date < start || date > end) return;
      out.push({
        source: 'mms',
        courseRunId: c.classId,
        courseCode: c.courseCode,
        courseTitle: c.courseTitle,
        date,
        startTime: c.startTime || '',
        endTime: c.endTime || '',
        dayNumber: i + 1,
        totalDays: days.length,
        classType: c.virtual ? 'Virtual' : 'Physical',
        venue: c.virtual ? 'Online' : null,
        virtualMeetingLink: c.virtualLink,
        learnerCount: c.learners,
      });
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}

/**
 * The trainer's storefront class days, over every email they have.
 * null = not known: one unread email is enough, because a part list would read as cancellations.
 */
export async function loadStorefrontClassDays(
  trainerId: string,
  start: string,
  end: string,
  opts: { fresh?: boolean } = {},
): Promise<StorefrontClassDay[] | null> {
  const emails = await trainerEmails(trainerId);
  if (!emails.length) return null;
  const lists = await Promise.all(emails.map((email) => fetchStorefrontTrainerClasses(email, opts)));
  const classes: StorefrontTrainerClass[] = [];
  for (const list of lists) {
    if (!list) return null;
    classes.push(...list);
  }
  return storefrontClassDays(classes, start, end);
}
