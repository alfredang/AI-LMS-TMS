import { ADMIN_CALENDAR_STATUSES } from '../calendar/myCalendarRule';

export const UPCOMING_COLUMNS = {
  courseRunId: 'Course Run ID',
  courseTitle: 'Course Title',
  courseCode: 'Course Ref Code',
  classStatus: 'Class Status',
  classType: 'Class Type',
  startDate: 'Start Date',
  endDate: 'End Date',
  learners: 'Learners',
  enrolment: 'Enrolled (Y/N)',
  trainerTpg: 'Trainer (TPG)',
  trainerLocal: 'Trainer (Local)',
  calendar: 'Cal',
  nextTrainer: 'Next Trainer',
  invitation: 'Invite Next Trainer',
} as const;

export type UpcomingColumn = keyof typeof UPCOMING_COLUMNS;
export type UpcomingColumnFilters = Partial<Record<UpcomingColumn, string | string[]>>;
export type UpcomingColumnOptions = Partial<Record<UpcomingColumn, string[]>>;

const columnKeys = Object.keys(UPCOMING_COLUMNS) as UpcomingColumn[];
export const CLASS_TYPES = ['Physical', 'Virtual', 'Hybrid', 'External'];
const fixedOptions: UpcomingColumnOptions = {
  classStatus: [...ADMIN_CALENDAR_STATUSES],
  classType: CLASS_TYPES,
  enrolment: ['enrolled', 'provisional'],
  calendar: ['matched', 'unmatched', 'unchecked'],
  invitation: ['accepted', 'pending'],
};

interface ColumnValuesOfClass {
  displayOnly?: 'booking' | 'storefront';
  courseRunId: string;
  courseTitle: string;
  courseCode: string;
  classStatus: string;
  classType?: string;
  startDateText?: string | null;
  endDateText?: string | null;
  enrolledLearners: number;
  provisionalLearners: number;
  assignedTrainerTpg: string;
  assignedTrainerLocal: string;
  trainerInCalendar?: boolean | null;
  nextAvailableTrainer: string;
  invitationOutcome?: { state: string };
}

export function parseUpcomingColumnFilters(raw: unknown): UpcomingColumnFilters | null {
  if (typeof raw !== 'string') return null;
  try {
    const values: unknown = JSON.parse(raw);
    if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
    const filters: UpcomingColumnFilters = {};
    for (const key of columnKeys) {
      const value = (values as Record<string, unknown>)[key];
      const choices = fixedOptions[key];
      if ((key === 'classStatus' || key === 'classType') && Array.isArray(value)) {
        const selected = choices?.filter(option => value.includes(option));
        if (selected?.length) filters[key] = selected;
      } else if (typeof value === 'string' && value.length > 0 && value.length <= 500
        && (!choices || choices.includes(value))) {
        filters[key] = value;
      }
    }
    return filters;
  } catch {
    return null;
  }
}

const unassigned = '__unassigned';
const trainerValue = (name: string) => name?.trim() || unassigned;
const optionLabels: Partial<Record<UpcomingColumn, Record<string, string>>> = {
  enrolment: { enrolled: 'Has enrolled learners', provisional: 'Has provisional learners' },
  calendar: { matched: 'On calendar', unmatched: 'No trainer / not shown', unchecked: 'Not checked' },
  invitation: { accepted: 'Accepted', pending: 'Pending' },
};

export function upcomingColumnOptionLabel(key: UpcomingColumn, value: string): string {
  if (value === unassigned) return key === 'nextTrainer' ? 'No invitation out' : 'Unassigned';
  if ((key === 'startDate' || key === 'endDate') && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value.split('-').reverse().join('/');
  }
  return optionLabels[key]?.[value] ?? value;
}

/** Use the same row data as the table, including its calculated next trainer and invitation state. */
export function upcomingColumnResults<T extends ColumnValuesOfClass>(classes: T[], filters: UpcomingColumnFilters) {
  const filterKeys = columnKeys.filter(key => filters[key]?.length);
  const options = new Map<UpcomingColumn, Set<string>>();
  for (const key of columnKeys) options.set(key, new Set(key === 'learners' ? ['0'] : []));

  const matching = classes.filter(run => {
    const values: Record<Exclude<UpcomingColumn, 'enrolment'>, string> = {
      courseRunId: run.courseRunId,
      courseTitle: run.courseTitle,
      courseCode: run.courseCode,
      classStatus: run.classStatus,
      classType: run.classType || (run.displayOnly ? '' : 'Physical'),
      startDate: run.startDateText || '',
      endDate: run.endDateText || '',
      learners: String(run.enrolledLearners + run.provisionalLearners),
      trainerTpg: trainerValue(run.assignedTrainerTpg),
      trainerLocal: trainerValue(run.assignedTrainerLocal),
      calendar: run.trainerInCalendar == null ? 'unchecked' : run.trainerInCalendar ? 'matched' : 'unmatched',
      nextTrainer: trainerValue(run.invitationOutcome?.state === 'accepted' ? '' : run.nextAvailableTrainer),
      invitation: run.invitationOutcome?.state || '',
    };
    for (const key of columnKeys) {
      if (key !== 'enrolment' && !fixedOptions[key] && values[key]) options.get(key)?.add(values[key]);
    }
    return filterKeys.every(key => {
      if (key === 'enrolment') return filters.enrolment === 'enrolled' ? run.enrolledLearners > 0 : run.provisionalLearners > 0;
      const selected = filters[key];
      return Array.isArray(selected) ? selected.includes(values[key]) : selected === values[key];
    });
  });

  const compare = new Intl.Collator('en', { numeric: true }).compare;
  const columns: UpcomingColumnOptions = Object.fromEntries(columnKeys.map(key => [key, fixedOptions[key] ?? [...(options.get(key) ?? [])].sort(compare)]));
  return { matching, columns };
}
