import bcrypt from 'bcryptjs';
import type { NextApiRequest, NextApiResponse } from 'next';
import type { AuthedUser } from './requireRole';
import { hashSessionToken, SESSION_TOKEN_PREFIX } from './session';

/**
 * Who may open or change a person's account. People manage their own; Admin,
 * Training Provider and machine keys manage anyone's.
 */
export function managesAccounts(user: AuthedUser): boolean {
  return !!user.isService || user.roles.has('admin') || user.roles.has('trainingProvider');
}

export function mayAccessAccount(user: AuthedUser, accountId: string): boolean {
  return managesAccounts(user) || user.id === accountId;
}

/** Writes 403 and returns false when the caller may not open the account. */
export function requireAccountAccess(user: AuthedUser, res: NextApiResponse, accountId: string): boolean {
  if (mayAccessAccount(user, accountId)) return true;
  res.status(403).json({ success: false, error: 'Forbidden', message: 'You can only open your own profile' });
  return false;
}

interface Db { query: (sql: string, values?: any[]) => Promise<any> }

/**
 * Set a new password: only the hash is kept, and every other session of the
 * account ends (the caller's own stays).
 */
export async function setAccountPassword(db: Db, accountId: string, password: string, req: NextApiRequest): Promise<void> {
  const hash = await bcrypt.hash(password, 10);
  await db.query(
    `UPDATE app_user SET password_hash = $1, password = NULL, updated_at = now() WHERE id = $2`,
    [hash, accountId]
  );
  const header = req.headers.authorization || '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (token.startsWith(SESSION_TOKEN_PREFIX)) {
    await db.query('DELETE FROM user_session WHERE user_id = $1 AND token_hash <> $2', [accountId, hashSessionToken(token)]);
  } else {
    await db.query('DELETE FROM user_session WHERE user_id = $1', [accountId]);
  }
}

export function passwordProblem(password: unknown): string | null {
  return typeof password === 'string' && password.length >= 6 ? null : 'Password must be at least 6 characters long';
}
