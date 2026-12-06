-- Browse Courses: daily cache of each WSQ/CASL/IBF course's public MySkillsFuture
-- listing (SSG funding tags, SkillsFuture initiative tags, applicable runs).
-- Twin of ensureMsfListingTable() in lib/ssg/myskillsfutureListing.ts, which
-- creates it lazily at runtime (migrations do not run on deploy). Idempotent.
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
