-- Who set a Manual Attendance mark: 'checkin' (learner QR check-in, signed), 'trainer'
-- (E-Attendance / staff app), 'ssg' (automated from SSG e-attendance); NULL = placeholder or
-- a mark from before 2026-12-06. Manual marks ('checkin', 'trainer') are never overwritten by
-- the SSG sync. Also added at first use by lib/attendance/markSource.ts. Idempotent.
ALTER TABLE course_attendance ADD COLUMN IF NOT EXISTS marked_via text;
