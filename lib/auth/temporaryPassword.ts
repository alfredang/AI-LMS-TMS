import bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import pool from '../db';

/**
 * The temporary password of Forgot Password. It is kept beside the account's own
 * password, not in place of it: asking for one changes nothing, and only signing
 * in with it makes it the account's password (which must then be changed) and ends
 * the older sessions. One per account, the latest, for TEMP_PASSWORD_HOURS.
 */
export const TEMP_PASSWORD_HOURS = 72;

// No look-alike characters (0/O, 1/l/I).
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

export function newTemporaryPassword(): string {
  return Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
}

let ready: Promise<unknown> | undefined;
function ensureTable() {
  return (ready ||= pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_temp (
      user_id uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`).catch((e) => { ready = undefined; throw e; }));
}

export async function saveTemporaryPassword(userId: string, password: string): Promise<void> {
  await ensureTable();
  await pool.query(
    `INSERT INTO password_reset_temp (user_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, created_at = now()`,
    [userId, await bcrypt.hash(password, 10)]
  );
}

/** Is this the account's temporary password? If so it becomes the password, once. Never throws. */
export async function redeemTemporaryPassword(userId: string, password: string): Promise<boolean> {
  try {
    await ensureTable();
    const row = (await pool.query(
      `SELECT password_hash FROM password_reset_temp
        WHERE user_id = $1 AND created_at > now() - make_interval(hours => $2)`,
      [userId, TEMP_PASSWORD_HOURS]
    )).rows[0];
    if (!row || !(await bcrypt.compare(password, row.password_hash))) return false;
    const taken = await pool.query(
      'DELETE FROM password_reset_temp WHERE user_id = $1 AND password_hash = $2',
      [userId, row.password_hash]
    );
    if (!taken.rowCount) return false;
    const promote = () => pool.query(
      `UPDATE app_user SET password = NULL, password_hash = $1, must_change_password = TRUE, updated_at = now() WHERE id = $2`,
      [row.password_hash, userId]
    );
    try {
      await promote();
    } catch (e) {
      if ((e as { code?: string })?.code !== '42703') throw e;
      await pool.query('ALTER TABLE app_user ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE');
      await promote();
    }
    await pool.query('DELETE FROM user_session WHERE user_id = $1', [userId]);
    return true;
  } catch (e) {
    console.error('Temporary password check failed:', (e as Error)?.message);
    return false;
  }
}
