-- Software Download on the class page (after WhatsApp Group): the software a course uses, as
-- [{ name, website, version, installers: [{ platform, url, note }] }]. Rule: lib/course/softwareDownloadRule.ts.
-- version is what staff typed; the latest GitHub release is looked up when the page opens and never saved.
-- Also added on first use by lib/course/softwareDownloads.ts. Safe to run repeatedly.
ALTER TABLE public.course ADD COLUMN IF NOT EXISTS software_downloads jsonb;
