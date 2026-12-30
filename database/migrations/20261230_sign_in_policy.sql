-- How people sign in, per tenant (user rule, 2026-12-30). Twin of lib/auth/signInPolicy.ts, which adds
-- the columns itself on first use; run this by hand only to set a tenant up before the deploy.
--   password_login_enabled  false = no password sign-in, reset or change; everyone uses the email code (OTP)
--   social_login_domains    email domains Google sign-in accepts for staff, comma separated; NULL = no Google sign-in
-- The tenant's values are set only when the columns are first added, so running this again never
-- undoes a later change.
DO $$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'training_provider'
         AND column_name IN ('password_login_enabled', 'social_login_domains')) < 2 THEN
    ALTER TABLE public.training_provider
      ADD COLUMN IF NOT EXISTS password_login_enabled boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS social_login_domains text;
    UPDATE public.training_provider
       SET password_login_enabled = false, social_login_domains = 'tertiaryinfotech.com'
     WHERE uen = '201200696W';
  END IF;
END $$;
