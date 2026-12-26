-- app_user.password never holds a readable password (26 Dec 2026): sign-in uses password_hash only.
-- Applied by hand on production 2026-12-26.
CREATE OR REPLACE FUNCTION public.app_user_no_readable_password() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.password := NULL;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_app_user_no_readable_password ON public.app_user;
CREATE TRIGGER trg_app_user_no_readable_password
  BEFORE INSERT OR UPDATE OF password ON public.app_user
  FOR EACH ROW WHEN (NEW.password IS NOT NULL)
  EXECUTE FUNCTION public.app_user_no_readable_password();

UPDATE public.app_user SET password = NULL WHERE password IS NOT NULL;
