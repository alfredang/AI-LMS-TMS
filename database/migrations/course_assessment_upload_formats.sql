-- The file formats learners may upload for a course's assessments, as a list of format keys, e.g.
-- ["docx","pages","pdf","mp4"]. NULL = the default for the course's title.
-- Rule: lib/assessment/uploadFormatRule.ts. Also added on first use by lib/assessment/uploadFormats.ts.
-- Safe to run repeatedly.
ALTER TABLE public.course ADD COLUMN IF NOT EXISTS assessment_upload_formats jsonb;
