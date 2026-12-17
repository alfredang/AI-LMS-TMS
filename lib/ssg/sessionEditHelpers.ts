import { OptionalSelector } from './models/course-runs';

// ── Date helpers ──────────────────────────────────────────────────────────────

/** SSG date (YYYYMMDD) → HTML date (YYYY-MM-DD). Passes through YYYY-MM-DD. */
export const convertSsgDateToHtml = (ssgDate: number | string): string => {
  if (!ssgDate) return '';
  const dateStr = ssgDate.toString().trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{8}$/.test(dateStr)) {
    return `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
  }
  return '';
};

/** HTML date (YYYY-MM-DD) → SSG numeric date (YYYYMMDD). */
export const convertHtmlDateToSsg = (htmlDate: string): number => {
  if (!htmlDate) return 0;
  return parseInt(htmlDate.replace(/-/g, ''));
};

/** Human schedule-info string from a run window. */
export const generateScheduleInfo = (startDate: string, endDate: string): string => {
  if (!startDate || !endDate) return 'Course dates not specified';
  return `${startDate} - ${endDate}`;
};

// ── Mode of training ──────────────────────────────────────────────────────────

export const modeOfTrainingOptions = [
  { value: '1', label: '1 - Classroom' },
  { value: '2', label: '2 - Asynchronous eLearning' },
  { value: '3', label: '3 - In-house' },
  { value: '4', label: '4 - On-the-Job' },
  { value: '5', label: '5 - Blended Learning' },
  { value: '6', label: '6 - Synchronous eLearning' },
  { value: '7', label: '7 - Practical / Traineeship' },
  { value: '8', label: '8 - Assessment' },
  { value: '9', label: '9 - Virtual Classroom' },
];

export const getModeLabel = (modeValue: string | number): string => {
  const mode = modeOfTrainingOptions.find((o) => o.value === String(modeValue));
  return mode ? mode.label : `Mode ${modeValue}`;
};

// ── Types ─────────────────────────────────────────────────────────────────────

/** A session row, as carried by the Sessions tab / class-sessions endpoint. */
export interface EditableSession {
  expectedStartDate?: string;
  moveToDate?: string;
  id?: string;                 // SSG sessionId (required for update/delete)
  startDate?: string;          // YYYY-MM-DD or YYYYMMDD
  endDate?: string;
  startTime?: string;          // HH:mm
  endTime?: string;
  modeOfTraining?: string | number;
  venue?: any;
}

/** Optional form-level overrides (the Edit tab's editFormData); empty for the new page. */
export type RunFormOverrides = Partial<{
  openingRegistrationDate: string;
  closingRegistrationDate: string;
  courseStartDate: string;
  courseEndDate: string;
  block: string; street: string; floor: string; unit: string; building: string;
  postalCode: string; room: string;
  wheelChairAccess: OptionalSelector;
  courseVacancy: { code: string; description: string };
}>;

// ── Run window (the SSG "Overflow rule") ──────────────────────────────────────

/**
 * SSG rejects a session outside the run window, so the window must be widened to
 * cover a session moved past its edge. YYYY-MM-DD compares lexically.
 */
export function computeRunWindow(runData: any, overrides: RunFormOverrides, sessStart: string, sessEnd: string) {
  const origRunStart = (runData?.courseStartDate ?? runData?.courseDates?.start)
    ? convertSsgDateToHtml(runData.courseStartDate ?? runData.courseDates?.start)
    : (overrides.courseStartDate || '');
  const origRunEnd = (runData?.courseEndDate ?? runData?.courseDates?.end)
    ? convertSsgDateToHtml(runData.courseEndDate ?? runData.courseDates?.end)
    : (overrides.courseEndDate || '');
  const newRunStart = (sessStart && (!origRunStart || sessStart < origRunStart)) ? sessStart : origRunStart;
  const newRunEnd = (sessEnd && (!origRunEnd || sessEnd > origRunEnd)) ? sessEnd : origRunEnd;
  const runDatesChanged = (newRunStart !== origRunStart) || (newRunEnd !== origRunEnd);
  return { origRunStart, origRunEnd, newRunStart, newRunEnd, runDatesChanged };
}

/** Send only the session fields the operator changed. The writer reads all other fields from SSG. */
export function sessionEditPatch(session: EditableSession, original?: EditableSession | null): EditableSession {
  const patch: EditableSession = { id: session.id, expectedStartDate: original?.startDate };
  for (const key of ['startDate', 'endDate'] as const) {
    const date = convertSsgDateToHtml(session[key] ?? '');
    if (date && date !== convertSsgDateToHtml(original?.[key] ?? '')) patch[key] = date;
  }
  // The Calendar and Reschedule screens offer a single date field, so the
  // writer shifts the live end date by the same number of days.
  if (original && original.endDate === undefined) {
    patch.moveToDate = patch.startDate;
    delete patch.startDate;
    delete patch.endDate;
  }
  for (const key of ['startTime', 'endTime'] as const) {
    if (session[key] != null && session[key] !== original?.[key]) patch[key] = session[key];
  }
  if (session.modeOfTraining != null && String(session.modeOfTraining) !== String(original?.modeOfTraining ?? '')) {
    patch.modeOfTraining = session.modeOfTraining;
  }
  if (session.venue && original?.venue) {
    const venue = Object.fromEntries(Object.entries(session.venue).filter(([key, value]) => value !== original.venue[key]));
    if (Object.keys(venue).length) patch.venue = venue;
  }
  return patch;
}

export function buildDeleteSessionsPayload(courseReferenceNumber: string, sessions: EditableSession[]) {
  return {
    courseReferenceNumber,
    sessions: sessions.map(({ id, startDate }) => ({ sessionId: id, expectedStartDate: startDate })),
  };
}
