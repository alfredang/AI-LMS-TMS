import type { ClassDayEvent } from './adminClassDisplay';
import { upcomingColumnResults, type UpcomingColumnFilters } from './upcomingClassColumns';

export interface DisplayFields {
  displayOnly?: 'booking' | 'storefront';
  displayKey?: string;
  pendingReason?: string;
  storedStatus?: string;
}

export function readOnlyClass(day: ClassDayEvent) {
  const start = day.allSessionDates[0] || day.sessionDate;
  const end = day.endDate || day.allSessionDates.at(-1) || start;
  // Allowlist fields. No contacts, attendance, order data, or synthetic course_run UUID.
  return {
    id: '', displayKey: day.courseRunUuid, displayOnly: day.displayOnly,
    courseRunId: day.courseRunId, courseCode: day.courseCode, courseTitle: day.courseTitle,
    courseType: day.storefront ? 'Non-WSQ' : day.courseType,
    classStatus: day.classStatus, classType: day.classType, pendingReason: day.pendingReason,
    startDate: start, endDate: end, startDateText: start, endDateText: end,
    enrolledLearners: day.numLearners, provisionalLearners: day.provisionalBookingCount || 0,
    numOfTrainee: day.numLearners, assignedTrainerLocal: day.taggedTrainers?.[0]?.name || '',
    assignedTrainerLocalEmail: '', assignedTrainerTpg: '', assignedTrainerTpgEmail: '',
    nextAvailableTrainer: '', nextAvailableTrainerEmail: '', latestInvitationStatus: '',
    latestInvitationTrainer: '', digitalAttendanceId: '', tpgSyncStatus: null,
  };
}

type DisplayRow = Parameters<typeof upcomingColumnResults>[0][number] & DisplayFields & { id: string; courseType?: string };
type Filters = Record<string, string | string[] | undefined>;

/** Run-specific filters are handled by the hydration query. Apply their equivalents to read-only rows. */
function matchesReadOnly(row: DisplayRow, q: Filters, columns: UpcomingColumnFilters) {
  const matches = (needle: unknown, ...fields: string[]) => !needle ||
    fields.some(value => (value || '').toLowerCase().includes(String(needle).trim().toLowerCase()));
  return q.attentionFilter !== 'needsAttention' &&
    (!q.courseType || q.courseType === 'all' || q.courseType === row.courseType) &&
    (columns.classType || !q.classType || q.classType === 'all' || q.classType === row.classType) &&
    (!q.from || String(row.startDateText) >= String(q.from)) &&
    (!q.until || String(row.endDateText) <= String(q.until)) &&
    (q.trainerAssignmentFilter !== 'withTrainers' || !!row.assignedTrainerLocal) &&
    (q.trainerAssignmentFilter !== 'noTrainers' || !row.assignedTrainerLocal) &&
    matches(q.search, row.courseTitle, row.courseRunId, row.courseCode, row.assignedTrainerLocal) &&
    matches(q.courseTitle, row.courseTitle) && matches(q.courseCode, row.courseCode) &&
    matches(q.courseRunId, row.courseRunId) && matches(q.trainer, row.assignedTrainerLocal);
}

export function upcomingDisplay<T extends DisplayRow>(
  runs: T[], days: Map<string, ClassDayEvent>, q: Filters, columns: UpcomingColumnFilters,
) {
  const rows: Array<T | ReturnType<typeof readOnlyClass>> = [];
  for (const run of runs) {
    const day = days.get(run.id);
    if (!day || day.displayOnly) continue;
    rows.push({ ...run, classStatus: day.classStatus, pendingReason: day.pendingReason,
      provisionalLearners: Math.max(run.provisionalLearners, (day.provisionalBookingCount || 0) - run.enrolledLearners) });
  }
  for (const day of days.values()) {
    if (!day.displayOnly) continue;
    const row = readOnlyClass(day);
    if (matchesReadOnly(row, q, columns)) rows.push(row);
  }

  const selected = rows.filter(row => {
    const status = columns.classStatus ? undefined : q.classStatus;
    if (status === 'ActiveOnly' && row.classStatus === 'Cancelled') return false;
    if (status === 'Provisional' && !(row.displayOnly === 'booking' && row.classStatus === 'Pending')) return false;
    if (['Cancelled', 'Pending', 'Confirmed'].includes(String(status)) && row.classStatus !== status) return false;
    const hasSeats = row.enrolledLearners + row.provisionalLearners > 0;
    if (!columns.learners && q.learnerFilter === 'withLearners' && !hasSeats) return false;
    if (!columns.learners && q.learnerFilter === 'noLearners' && hasSeats) return false;
    return true;
  });
  selected.sort((a, b) => (a.startDateText || '').localeCompare(b.startDateText || '') ||
    (a.endDateText || '').localeCompare(b.endDateText || '') ||
    (a.displayKey || a.id).localeCompare(b.displayKey || b.id));
  return upcomingColumnResults(selected, columns);
}
