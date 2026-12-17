-- Indexes for the Learner, Trainer and Admin Calendars (2026-12-17).
--
-- The calendar rule (lib/calendar/myCalendarRule.ts) asks, per class, who is enrolled on the
-- run. ssg_enrolment_record and enrollment had no index on the run, so every class on screen
-- cost full scans of both tables: /api/admin/classes-by-date took about 10 s on live.
--
-- The app builds the same indexes itself on first use (lib/calendar/calendarIndexes.ts,
-- CONCURRENTLY, in the background), so this file is for a fresh database or a manual run.
-- Idempotent. CONCURRENTLY cannot run inside a transaction block: run the statements one by
-- one (psql -f does that), not wrapped in BEGIN/COMMIT.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ssg_enrolment_record_course_run
  ON public.ssg_enrolment_record (course_run_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_enrollment_course_run
  ON public.enrollment (course_run_id);
