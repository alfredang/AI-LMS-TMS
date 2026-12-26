import crypto from 'crypto';
import pool from '../db';

/**
 * One-time `state` for connecting an outside service (Google, QuickBooks, Zoom):
 * created when a signed-in administrator starts the connection, used up by the
 * page the service returns to, valid for 10 minutes.
 */
export async function newOauthState(prefix = ''): Promise<string> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS google_oauth_state (
      state TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`DELETE FROM google_oauth_state WHERE created_at < now() - interval '1 hour'`);
  const state = `${prefix}${crypto.randomBytes(24).toString('hex')}`;
  await pool.query('INSERT INTO google_oauth_state (state) VALUES ($1)', [state]);
  return state;
}

/** True once for a state created here with one of `prefixes` in the last 10 minutes. */
export async function redeemOauthState(state: unknown, prefixes: string[]): Promise<boolean> {
  if (typeof state !== 'string' || !prefixes.some((p) => state.startsWith(p))) return false;
  try {
    const r = await pool.query(
      `DELETE FROM google_oauth_state
        WHERE state = $1 AND created_at > now() - interval '10 minutes'
        RETURNING state`,
      [state]
    );
    return (r.rowCount ?? 0) > 0;
  } catch (e) {
    if ((e as { code?: string })?.code === '42P01') return false; // nothing was ever started
    throw e;
  }
}
