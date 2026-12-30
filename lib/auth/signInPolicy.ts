import type { NextApiResponse } from 'next';
import pool from '../db';
import { PASSWORD_LOGIN_OFF_MESSAGE, parseLoginDomains, type SignInPolicy } from './signInPolicyRule';

/**
 * The tenant's sign-in policy (lib/auth/signInPolicyRule.ts), read from training_provider.
 *
 * The app adds the two columns itself, with the values of the tenant that asked for them, in the same
 * transaction and only while the columns are missing, so a later change in the database is never
 * undone by a restart. Twin: database/migrations/20261230_sign_in_policy.sql.
 */
const COLUMNS = ['password_login_enabled', 'social_login_domains'];

export const SIGN_IN_POLICY_SQL = `
  ALTER TABLE public.training_provider
    ADD COLUMN IF NOT EXISTS password_login_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS social_login_domains text;
  UPDATE public.training_provider
     SET password_login_enabled = false, social_login_domains = 'tertiaryinfotech.com'
   WHERE uen = '201200696W';`;

let ready: Promise<void> | undefined;

async function addColumns(): Promise<void> {
  const have = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'training_provider' AND column_name = ANY($1::text[])`,
    [COLUMNS]
  );
  if (have.rows.length === COLUMNS.length) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '5000ms'`);
    await client.query(SIGN_IN_POLICY_SQL);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export function ensureSignInPolicyColumns(): Promise<void> {
  return (ready ||= addColumns().catch((e) => { ready = undefined; throw e; }));
}

const TTL_MS = 30_000;
let held: { policy: SignInPolicy; until: number } | undefined;

/** For tests. */
export function forgetSignInPolicy(): void {
  held = undefined;
  ready = undefined;
}

/**
 * Never throws. A policy that cannot be read is the strict one: no password and no Google. The email
 * code always works while passwords are off, so nobody is locked out by it.
 */
export async function getSignInPolicy(): Promise<SignInPolicy> {
  if (held && held.until > Date.now()) return held.policy;
  try {
    await ensureSignInPolicyColumns();
    const row = (await pool.query(
      `SELECT password_login_enabled, social_login_domains FROM training_provider LIMIT 1`
    )).rows[0];
    const policy: SignInPolicy = {
      // No tenant row yet (a new installation being set up) keeps passwords.
      passwordLogin: row ? row.password_login_enabled === true : true,
      googleDomains: parseLoginDomains(row?.social_login_domains),
    };
    held = { policy, until: Date.now() + TTL_MS };
    return policy;
  } catch (e) {
    console.error('Sign-in policy could not be read, passwords are refused:', (e as Error)?.message);
    return held?.policy ?? { passwordLogin: false, googleDomains: [] };
  }
}

/**
 * For every route that checks, sets or sends a password: answers 403 and returns true while this
 * tenant has passwords switched off. `message` is there beside `error` because callers read either.
 */
export async function refusePasswordsWhenOff(res: NextApiResponse<any>): Promise<boolean> {
  if ((await getSignInPolicy()).passwordLogin) return false;
  res.status(403).json({
    success: false, error: PASSWORD_LOGIN_OFF_MESSAGE, message: PASSWORD_LOGIN_OFF_MESSAGE, passwordLoginOff: true,
  });
  return true;
}
