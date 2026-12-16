/**
 * Staff teams store. Rule: ./staffTeamRule.ts. The table is created on first use
 * (migrations do not run on deploy); twin: database/migrations/staff_team_member.sql.
 */
import pool from '../db';
import { STAFF_TEAMS, type StaffTeamId, type StaffTeamMember } from './staffTeamRule';

export const STAFF_TEAM_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS staff_team_member (
  id BIGSERIAL PRIMARY KEY,
  team TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_team_member_team_email_key ON staff_team_member (team, lower(email));`;

let ensured: Promise<void> | null = null;
export function ensureStaffTeamTable(): Promise<void> {
  if (!ensured) ensured = pool.query(STAFF_TEAM_SCHEMA_SQL).then(() => undefined).catch((e) => { ensured = null; throw e; });
  return ensured;
}

export type StaffTeams = Record<StaffTeamId, StaffTeamMember[]>;

export async function loadStaffTeams(): Promise<StaffTeams> {
  await ensureStaffTeamTable();
  const teams = Object.fromEntries(STAFF_TEAMS.map((t) => [t.id, [] as StaffTeamMember[]])) as StaffTeams;
  const { rows } = await pool.query<{ team: string; name: string; email: string }>(
    `SELECT team, name, email FROM staff_team_member ORDER BY team, position, id`);
  for (const r of rows) if (teams[r.team as StaffTeamId]) teams[r.team as StaffTeamId].push({ name: r.name, email: r.email });
  return teams;
}

/** A team's email addresses; an unreadable store gives none, so a send never fails on it. */
export async function staffTeamEmails(team: StaffTeamId): Promise<string[]> {
  return loadStaffTeams().then((t) => t[team].map((m) => m.email)).catch(() => []);
}

/** Replace a team's members with the given list (already normalised). A blank name is filled from the staff account. */
export async function saveStaffTeam(team: StaffTeamId, members: StaffTeamMember[]): Promise<StaffTeamMember[]> {
  await ensureStaffTeamTable();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM staff_team_member WHERE team = $1`, [team]);
    for (let i = 0; i < members.length; i++) {
      await client.query(
        `INSERT INTO staff_team_member (team, name, email, position)
         VALUES ($1, COALESCE(NULLIF($2, ''), (SELECT full_name FROM app_user WHERE lower(email) = $3 LIMIT 1), ''), $3, $4)`,
        [team, members[i].name, members[i].email, i]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally { client.release(); }
  return (await loadStaffTeams())[team];
}
