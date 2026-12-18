-- Run after all TMS instances using Google Automations have been retired.
BEGIN;

DROP TABLE IF EXISTS public.google_automation_trigger_change;
DROP TABLE IF EXISTS public.google_automation_source_revision;
DROP TABLE IF EXISTS public.google_automation_draft;
DROP TABLE IF EXISTS public.google_automation_project;
DROP TABLE IF EXISTS public.google_automation_agent_grant;
DROP TABLE IF EXISTS public.google_automation_connection;

DO $$
BEGIN
  IF to_regclass('public.scheduler_config') IS NOT NULL THEN
    DELETE FROM public.scheduler_config WHERE id = 'google_automation_source_sync';
  END IF;
END;
$$;

COMMIT;
