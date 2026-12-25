-- Software Download on the class page (after WhatsApp Group): the software a course uses, as
-- [{ name, website, installers: [{ platform, url, note }] }]. Rule: lib/course/softwareDownloadRule.ts.
-- Also added on first use by lib/course/softwareDownloads.ts. Safe to run repeatedly.
ALTER TABLE public.course ADD COLUMN IF NOT EXISTS software_downloads jsonb;
