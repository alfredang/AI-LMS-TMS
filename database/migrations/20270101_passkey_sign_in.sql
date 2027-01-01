-- Passkey sign-in (Face ID, fingerprint, screen lock), user rule 2027-01-01. Twin of lib/auth/passkey.ts,
-- which creates all of this itself on first use; safe to run again.
CREATE TABLE IF NOT EXISTS user_passkey (
  credential_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  email text NOT NULL,
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  device text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS user_passkey_user_idx ON user_passkey (user_id);
CREATE TABLE IF NOT EXISTS passkey_challenge (
  challenge text PRIMARY KEY,
  user_id uuid REFERENCES app_user(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS passkey_challenge_created_idx ON passkey_challenge (created_at);
-- The tenant's switch is set only when the column is first added.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'training_provider' AND column_name = 'passkey_login_enabled') THEN
    ALTER TABLE public.training_provider ADD COLUMN passkey_login_enabled boolean NOT NULL DEFAULT false;
    UPDATE public.training_provider SET passkey_login_enabled = true WHERE uen = '201200696W';
  END IF;
END $$;
