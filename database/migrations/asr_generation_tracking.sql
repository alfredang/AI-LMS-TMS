-- Assessment Summary Records: why a signed PDF could not be made, and the templates tested before the class
-- (user request, 2026-12-30). The app applies both itself (lib/db.ts, lib/assessment/summaryRecordTemplateCheck.ts);
-- this is their twin.
ALTER TABLE assessment_summary_record ADD COLUMN IF NOT EXISTS generation_error text;

-- One row per template file that passed; tested again only when the file changes.
CREATE TABLE IF NOT EXISTS asr_template_check (
  file_id       TEXT PRIMARY KEY,
  file_modified TEXT NOT NULL,
  checked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
