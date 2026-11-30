-- Migration: record the class (course_run) each quiz attempt was taken in.
-- A learner's quiz score shows on that class's page, and the trainer's class
-- page lists the scores of that class only. course_run.id is a uuid.
-- Older attempts keep NULL (taken before classes were recorded).
-- The app also adds the column and index on first use
-- (lib/quiz/quizAttemptClass.ts: ensureQuizAttemptClassColumn).
--
-- No foreign key: adding one would lock course_run while it validates, and
-- merging duplicate runs must not delete or null learners' scores.
--
-- Safe to run repeatedly.

ALTER TABLE public.quiz_attempt ADD COLUMN IF NOT EXISTS course_run_id uuid;

CREATE INDEX IF NOT EXISTS idx_quiz_attempt_run_quiz
    ON public.quiz_attempt (course_run_id, quiz_id);

COMMENT ON COLUMN public.quiz_attempt.course_run_id IS
  'course_run.id of the class the attempt was taken in; NULL for attempts recorded before classes were tracked.';
