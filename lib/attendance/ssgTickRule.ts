// When SSG e-attendance is copied into Manual Attendance (the automated "SSG tick").
//
// Rule (user, 2026-12-09): a learner who took SSG e-attendance for a session is marked present on
// Manual Attendance automatically, during the class and not only after it ends. A manual mark
// (QR check-in or trainer) always wins: lib/attendance/markSource.ts.
//
// The server copies SSG into Manual Attendance:
//   - hourly while a class is in progress (job `sync_ssg_attendance_live`),
//   - at 6 PM for every class in progress or ended in the last 7 days (job `auto_sync_attendance`),
//   - when its attendance sheet is downloaded (pages/api/trainer/attendance-sheet.ts).
// 2026-12-09: run 1362625 (TGS-2023037589) printed Day 1 PM "Absent" for three learners SSG had
// Confirmed, because only the session open on the trainer's E-Attendance page was copied and the
// 6 PM job skipped a class that had not ended.
//
// DB-free so it can be unit tested.

/** Today's date in Singapore as YYYYMMDD. */
export function sgtTodayYmd(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** A session date from SSG or course_session ('20261208', '2026-12-08', Date) as YYYYMMDD, or null. */
export function toYmd(value: unknown): string | null {
  if (value instanceof Date) return isNaN(value.getTime()) ? null : sgtTodayYmd(value);
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(0, 8) : null;
}

/**
 * Has the session started (by date)? A session after today has no e-attendance yet, so the sync
 * skips it. A session with no readable date is synced.
 */
export function sessionHasStarted(sessionStartDate: unknown, todayYmd: string = sgtTodayYmd()): boolean {
  const ymd = toYmd(sessionStartDate);
  return ymd === null || ymd <= todayYmd;
}

/**
 * The trainer's (or assessor's) own SSG sign-in. The TPG attendance API returns it with the
 * learners' records (`trainee.attendeeType: "Trainer"`); it is not a learner's attendance.
 */
export function isTrainerAttendee(att: any): boolean {
  const type = String(att?.trainee?.attendeeType ?? att?.attendeeType ?? '');
  return /trainer|assessor/i.test(type);
}
