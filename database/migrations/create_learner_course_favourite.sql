-- Learner → Browse Courses: starred (favourite) courses per user.
-- Twin of ensureCourseFavouriteTable() in lib/learner/browseCourses.ts, which
-- creates the table lazily at runtime (migrations do not run on deploy).
-- Idempotent.
CREATE TABLE IF NOT EXISTS learner_course_favourite (
  user_id UUID NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  course_id UUID NOT NULL REFERENCES course(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, course_id)
);
