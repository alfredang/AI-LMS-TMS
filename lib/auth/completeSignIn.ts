import pool from '../db';
import { isPayrollEnabled } from '../payroll/featureFlag';
import { createSession, pruneExpiredSessions } from './session';
import { readAccountThemePreference, type AccountThemePreference } from './accountThemePreference';

/** The last step of every website sign-in (email code, password, Google): roles, session, answer. */
export interface SignInAnswer {
  success: true;
  data: {
    user: {
      id: string;
      email: string;
      fullName: string;
      profilePictureUrl?: string;
      role: string;
      roles: string[];
      themePreference?: AccountThemePreference | null;
    };
    role: string;
    roles: string[];
    token: string;
    forcePasswordChange: boolean;
    requiresProfileSetup: boolean;
  };
}

/** The person's roles as in user_role_map, the default one first, without roles the tenant has off. */
export async function signInRoles(userId: string): Promise<string[]> {
  const found = await pool.query(
    `SELECT role FROM public.user_role_map
      WHERE user_id = $1
      ORDER BY
        CASE role
          WHEN 'Learner' THEN 1
          WHEN 'Trainer' THEN 2
          WHEN 'Developer' THEN 3
          WHEN 'Admin' THEN 4
          WHEN 'Finance' THEN 5
          WHEN 'Training Provider' THEN 6
          ELSE 7
        END`,
    [userId]
  );
  // Payroll is opt-in per training_provider.
  const payrollEnabled = await isPayrollEnabled();
  return found.rows.map((row: { role: string }) => row.role).filter((r) => payrollEnabled || r !== 'Payroll');
}

export async function completeSignIn(
  user: { id: string; email: string; full_name?: string | null; profile_picture_url?: string | null },
  { forcePasswordChange = false, requiresProfileSetup = false, dbRoles }:
  { forcePasswordChange?: boolean; requiresProfileSetup?: boolean; dbRoles?: string[] } = {}
): Promise<SignInAnswer> {
  const roles = (dbRoles ?? (await signInRoles(user.id)))
    .map((r) => (r === 'Training Provider' ? 'trainingProvider' : r.toLowerCase()));
  if (roles.length === 0) roles.push('learner');

  // The account's Light / Dark / System choice (shared with the mobile app);
  // the browser applies it at sign-in. NULL = no choice, the browser keeps its own.
  const themePreference = await readAccountThemePreference(user.id);

  // A real server-side session token (opaque, hashed at rest).
  const token = await createSession(user.id);
  pruneExpiredSessions();

  return {
    success: true,
    data: {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name || 'Unknown User',
        profilePictureUrl: user.profile_picture_url ?? undefined,
        role: roles[0],
        roles,
        themePreference,
      },
      role: roles[0],
      roles,
      token,
      forcePasswordChange,
      requiresProfileSetup,
    },
  };
}
