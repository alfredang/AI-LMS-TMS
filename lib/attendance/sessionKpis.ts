// The three numbers a session is reconciled on: SSG e-attendance taken, confirmed SSG
// enrolments and manual attendance. E-Attendance (TrainerAttendanceDashboard) shows them
// for the session being taken; Class Records (ClassSessionCheck) for any session of the
// class. DB-free: imported by the client.

// Same rule as isManualMark in ./markSource, which imports the DB pool and so cannot be
// bundled for the browser: a learner's QR check-in or the trainer's mark is manual.
const isManualMark = (v: unknown): boolean => v === 'checkin' || v === 'trainer';

export interface SessionKpiData {
  eAttendance: number;
  enrolments: number;
  manual: number;
  missingEAttendance: string[];
  missingManual: string[];
  /** Trainees on the SSG e-attendance who are not a confirmed enrolment of the class (by NRIC),
   *  or whom the live list names without an NRIC the TMS can match. Counted in eAttendance. */
  notEnrolledSignIns: string[];
  /** Trainers/assessors who signed in on SSG: listed in the E-Attendance table, never counted. */
  staffSignIns: string[];
  loading: boolean;
}

/** A saved Manual Attendance row (GET /api/trainer/attendance-records). */
export interface SavedAttendanceRow {
  nric: string;
  isPresent: boolean;
  reasonOfAbsence?: string;
  markedVia?: string | null;
  fullName?: string;
}

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();
export const isPresentStatus = (st: unknown) => ['confirmed', 'present', 'attended'].includes(String(st ?? '').toLowerCase());
/** An SSG e-attendance record of a learner (not the trainer's or assessor's own sign-in). */
export const isTraineeRecord = (r: any) => !/trainer|assessor/i.test(String(r?.trainee?.attendeeType || ''));

const normName = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/**
 * The trainees signed in on SSG for a session, one key each: their NRIC, else (a sign-in on
 * SSG's live E-Attendance List whose name matches no enrolment, so it carries no NRIC) their
 * name. Every trainee SSG lists is counted, so "E-Attendance Taken" equals SSG's own list
 * (2026-12-22: run 1225216 S1 showed 7 while SSG listed 8; TAN VOON LIN had no enrolment
 * NRIC to match). `notEnrolled` names the sign-ins that are not a confirmed enrolment.
 */
export function traineeSignIns(ssgRecords: any[], confirmedNrics: Set<string>) {
  const keys = new Set<string>();
  const notEnrolled = new Map<string, string>();
  const staff = new Set<string>();
  for (const r of ssgRecords || []) {
    const name = String(r?.trainee?.name || r?.name || '').trim();
    if (!isTraineeRecord(r)) {
      if (name) staff.add(name);
      continue;
    }
    if (!isPresentStatus(r?.status)) continue;
    const nric = norm(r?.nric || r?.trainee?.id);
    const key = nric || (normName(name) ? `name:${normName(name)}` : '');
    if (!key || keys.has(key)) continue;
    keys.add(key);
    if (!nric || !confirmedNrics.has(nric)) notEnrolled.set(key, name || nric);
  }
  return { keys, notEnrolled: [...notEnrolled.values()].sort(), staff: [...staff].sort() };
}

/**
 * The session's three numbers from what the E-Attendance page loads: the SSG enrolments
 * (`/api/enrolments/by-run`), the session's SSG e-attendance (`/api/ssg/session-attendance`)
 * and its saved Manual Attendance rows. Manual attendance follows the page's roster rules:
 * a manual mark (QR check-in or trainer) wins, else a learner on the SSG e-attendance is
 * present, else the saved mark.
 */
export function computeSessionKpis(
  enrolmentRecords: any[],
  ssgRecords: any[],
  saved: SavedAttendanceRow[],
): Omit<SessionKpiData, 'loading'> {
  // Confirmed SSG enrolments, one per NRIC
  const enrolled = new Map<string, string>();
  // Learners listed on the roster from the enrolments (everything but Cancelled)
  const listed = new Set<string>();
  for (const item of enrolmentRecords) {
    const enrol = item?.enrolment ?? item;
    const status = String(enrol?.status || enrol?.enrolmentStatus || '').toLowerCase();
    const trainee = enrol?.trainee ?? {};
    const nric = norm(trainee?.id || trainee?.nric);
    if (!nric) continue;
    if (status !== 'cancelled') listed.add(nric);
    if (status === 'confirmed' && !enrolled.has(nric)) enrolled.set(nric, trainee?.fullName || trainee?.name || nric);
  }

  const signIns = traineeSignIns(ssgRecords, new Set(enrolled.keys()));
  // Keys of trainees who signed in: NRICs, plus `name:` keys for live sign-ins with no NRIC
  const eAttendance = signIns.keys;
  const ssgPresentAny = new Set<string>();
  for (const r of ssgRecords) {
    const nric = norm(r?.nric || r?.trainee?.id);
    if (isPresentStatus(r?.status) && nric) ssgPresentAny.add(nric);
  }

  const savedBy = new Map<string, SavedAttendanceRow>();
  for (const row of saved) if (row.nric) savedBy.set(norm(row.nric), row);

  const manualPresent = new Set<string>();
  // Roster rows from the enrolments
  for (const nric of listed) {
    const db = savedBy.get(nric);
    const present = db && isManualMark(db.markedVia)
      ? db.isPresent
      : ssgPresentAny.has(nric) || !!db?.isPresent;
    if (present) manualPresent.add(nric);
  }
  // Saved rows of learners not listed from the enrolments (manually added, checked in)
  for (const [nric, db] of savedBy) {
    if (listed.has(nric)) continue;
    if (!db.fullName && !db.isPresent && !eAttendance.has(nric)) continue;
    const present = isManualMark(db.markedVia) ? db.isPresent : db.isPresent || eAttendance.has(nric);
    if (present) manualPresent.add(nric);
  }
  // Everyone on the SSG e-attendance with an NRIC is on the roster, present (a sign-in known
  // only by name has no roster row: it may be a learner who checked in under another name)
  for (const nric of eAttendance) if (!nric.startsWith('name:') && !listed.has(nric) && !savedBy.has(nric)) manualPresent.add(nric);

  return {
    eAttendance: eAttendance.size,
    enrolments: enrolled.size,
    manual: manualPresent.size,
    missingEAttendance: [...enrolled].filter(([n]) => !eAttendance.has(n)).map(([, name]) => name).sort(),
    missingManual: [...enrolled].filter(([n]) => !manualPresent.has(n)).map(([, name]) => name).sort(),
    notEnrolledSignIns: signIns.notEnrolled,
    staffSignIns: signIns.staff,
  };
}
