-- Browse Courses: cached funding facts per WSQ/CASL/IBF course.
--   support_tags + ssg_checked_at: SSG funding tags in force (SSG course API)
--   keyword_tags + initiative_checked_at: PSEA / Free AI Sub (MySkillsFuture search)
-- Twin of ensureMsfListingTable() in lib/ssg/myskillsfutureListing.ts, which
-- creates it lazily at runtime (migrations do not run on deploy). Idempotent.
-- found / application_urls / applicable_run_ids / fetched_at are unused since the
-- per-course MySkillsFuture page read was dropped (MySkillsFuture refuses the
-- production server's IP).
CREATE TABLE IF NOT EXISTS course_msf_listing (
  course_id UUID PRIMARY KEY REFERENCES course(id) ON DELETE CASCADE,
  course_code TEXT NOT NULL,
  found BOOLEAN NOT NULL DEFAULT false,
  support_tags TEXT[] NOT NULL DEFAULT '{}',
  keyword_tags TEXT[] NOT NULL DEFAULT '{}',
  application_urls TEXT[] NOT NULL DEFAULT '{}',
  applicable_run_ids TEXT[] NOT NULL DEFAULT '{}',
  fetched_at TIMESTAMPTZ,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT
);
ALTER TABLE course_msf_listing ADD COLUMN IF NOT EXISTS ssg_checked_at TIMESTAMPTZ;
ALTER TABLE course_msf_listing ADD COLUMN IF NOT EXISTS initiative_checked_at TIMESTAMPTZ;
