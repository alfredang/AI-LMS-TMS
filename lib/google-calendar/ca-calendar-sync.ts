import { applicationCalendar } from '../calendar/applicationCalendar';

/** Company applications share the LMS/MMS class-event implementation. */
export async function addCaLearnerToCalendar(learnerEmail: string, courseRunUuid: string, _courseTitle: string,
  _fallbackStartDate?: string | Date | null): Promise<{ totalSessions: number; addedTo: number }> {
  const out = await applicationCalendar('ca', learnerEmail, courseRunUuid, 'add');
  return { totalSessions: out.totalSessions, addedTo: out.changed };
}
export async function removeCaLearnerFromCalendar(learnerEmail: string, courseRunUuid: string, _courseTitle: string,
  _fallbackStartDate?: string | Date | null): Promise<{ totalSessions: number; removedFrom: number }> {
  const out = await applicationCalendar('ca', learnerEmail, courseRunUuid, 'remove');
  return { totalSessions: out.totalSessions, removedFrom: out.changed };
}
