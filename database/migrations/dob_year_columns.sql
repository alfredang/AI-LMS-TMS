-- Data Sanitisation (user rule, 2026-12-24: "DOB only show the YYYY"): once a learner's classes ended more
-- than 6 months ago their date of birth keeps only its year. A DATE column cannot hold a bare year, so the
-- sweep (lib/security/dataSanitisation.ts) clears the date and keeps the year in the text column beside it.
-- The sweep creates these columns on first use; this twin is for a fresh database. Idempotent.
ALTER TABLE IF EXISTS da_application ADD COLUMN IF NOT EXISTS date_of_birth_year TEXT;
ALTER TABLE IF EXISTS enrolment_detail_request ADD COLUMN IF NOT EXISTS date_of_birth_year TEXT;
ALTER TABLE IF EXISTS learner_profile ADD COLUMN IF NOT EXISTS dob_year TEXT;
ALTER TABLE IF EXISTS enrolment_detail_request ALTER COLUMN date_of_birth DROP NOT NULL;
