-- Oral Questioning graded online by the assessor (user request, 2026-12-21).
-- Twin of ensureOralQuestioningTables() in lib/assessment/oralQuestioning.ts (the app creates them on first use).
CREATE TABLE IF NOT EXISTS oral_question_set (
  course_id   uuid PRIMARY KEY REFERENCES course(id) ON DELETE CASCADE,
  questions   jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oral_question_assessment (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_run_id    uuid NOT NULL REFERENCES course_run(id) ON DELETE CASCADE,
  learner_user_id  uuid REFERENCES app_user(id) ON DELETE CASCADE,
  enrolment_id     uuid,
  learner_name     text,
  assessor_user_id uuid,
  assessor_name    text,
  questions        jsonb NOT NULL DEFAULT '[]'::jsonb,
  answers          jsonb NOT NULL DEFAULT '[]'::jsonb,
  overall_comment  text,
  result           text NOT NULL,
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (learner_user_id IS NOT NULL OR enrolment_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS oral_question_assessment_learner_uq
  ON oral_question_assessment (course_run_id, COALESCE(learner_user_id::text, 'enrolment:' || enrolment_id::text));
