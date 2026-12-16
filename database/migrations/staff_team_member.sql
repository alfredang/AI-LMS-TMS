-- Staff teams (Company Setting -> Teams): Finance team and Operations team, each member a name and an email.
-- Also created on first use by lib/staffTeams/staffTeams.ts (migrations do not run on deploy). Idempotent.
CREATE TABLE IF NOT EXISTS staff_team_member (
  id BIGSERIAL PRIMARY KEY,
  team TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_team_member_team_email_key ON staff_team_member (team, lower(email));
