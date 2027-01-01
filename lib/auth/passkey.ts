import type { NextApiRequest } from 'next';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import pool from '../db';
import { hashSessionToken } from './session';
import {
  PASSKEYS_PER_ACCOUNT, PASSKEY_CHALLENGE_MINUTES, PASSKEY_FRESH_MINUTES,
  challengeOf, deviceLabel, passkeyStillBelongs, relyingParty, type PasskeyProblem,
} from './passkeyRule';

/**
 * Passkeys in the database and the checks around them (rule: passkeyRule.ts). Only the public key is
 * stored: nothing here can sign in on its own. Twin: database/migrations/20270101_passkey_sign_in.sql.
 *
 * user_passkey.user_id has a foreign key, so merging two accounts (mergeAccounts.ts) moves the
 * passkeys to the kept account, and the sign-in looks a passkey up by its own id, never by the user
 * id the device stored.
 */
const TABLES_SQL = `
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
  CREATE INDEX IF NOT EXISTS passkey_challenge_created_idx ON passkey_challenge (created_at);`;

/** Set only when the column is first added, so a later change in the database is never undone. */
const SWITCH_SQL = `
  ALTER TABLE public.training_provider ADD COLUMN IF NOT EXISTS passkey_login_enabled boolean NOT NULL DEFAULT false;
  UPDATE public.training_provider SET passkey_login_enabled = true WHERE uen = '201200696W';`;

let ready: Promise<void> | undefined;
async function createSchema(): Promise<void> {
  await pool.query(TABLES_SQL);
  const have = await pool.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'training_provider' AND column_name = 'passkey_login_enabled'`
  );
  if (have.rows.length) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '5000ms'`);
    await client.query(SWITCH_SQL);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
function ensure(): Promise<void> {
  return (ready ||= createSchema().catch((e) => { ready = undefined; throw e; }));
}

const site = () => relyingParty(process.env.NEXT_PUBLIC_BASE_URL);

const TTL_MS = 30_000;
let held: { on: boolean; until: number } | undefined;

/** Does this tenant offer passkeys? Never throws: when it cannot be read, people use the code. */
export async function passkeysOffered(): Promise<boolean> {
  if (!site()) return false;
  if (held && held.until > Date.now()) return held.on;
  try {
    await ensure();
    const on = (await pool.query('SELECT passkey_login_enabled FROM training_provider LIMIT 1')).rows[0]?.passkey_login_enabled === true;
    held = { on, until: Date.now() + TTL_MS };
    return on;
  } catch (e) {
    console.error('Passkeys could not be read:', (e as Error)?.message);
    return false;
  }
}

async function keepChallenge(challenge: string, userId: string | null): Promise<void> {
  await pool.query(`DELETE FROM passkey_challenge WHERE created_at < now() - interval '1 hour'`);
  await pool.query('INSERT INTO passkey_challenge (challenge, user_id) VALUES ($1, $2)', [challenge, userId]);
}

/** Takes the challenge out, so an answer works once; only the account it was made for may use it. */
async function takeChallenge(response: unknown, userId: string | null): Promise<string | null> {
  const challenge = challengeOf(response);
  if (!challenge) return null;
  const taken = await pool.query(
    `DELETE FROM passkey_challenge
      WHERE challenge = $1 AND user_id IS NOT DISTINCT FROM $2::uuid
        AND created_at > now() - make_interval(mins => $3)
      RETURNING challenge`,
    [challenge, userId, PASSKEY_CHALLENGE_MINUTES]
  );
  return taken.rows[0]?.challenge ?? null;
}

export async function signInOptions() {
  const rp = site();
  if (!rp) throw new Error('No site address for passkeys');
  await ensure();
  // No account is named, so the answer says nothing about who is registered here.
  const options = await generateAuthenticationOptions({
    rpID: rp.id, userVerification: 'required', timeout: PASSKEY_CHALLENGE_MINUTES * 60_000,
  });
  await keepChallenge(options.challenge, null);
  return options;
}

export interface PasskeyAccount { id: string; email: string; full_name: string | null; profile_picture_url: string | null }

export async function checkSignIn(response: any): Promise<{ ok: true; user: PasskeyAccount } | { ok: false; problem: PasskeyProblem }> {
  const rp = site();
  if (!rp) return { ok: false, problem: 'unavailable' };
  await ensure();
  const challenge = await takeChallenge(response, null);
  if (!challenge) return { ok: false, problem: 'expired' };
  const id = typeof response?.id === 'string' ? response.id : '';
  const key = (await pool.query(
    `SELECT p.credential_id, p.public_key, p.counter, p.transports, p.email AS made_under,
            u.id, u.email, u.secondary_email, u.additional_emails, u.full_name, u.profile_picture_url, u.account_status
       FROM user_passkey p JOIN app_user u ON u.id = p.user_id
      WHERE p.credential_id = $1`,
    [id]
  )).rows[0];
  if (!key) return { ok: false, problem: 'unknown' };
  try {
    const checked = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true,
      credential: {
        id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: key.transports,
      },
    });
    if (!checked.verified) return { ok: false, problem: 'failed' };
    if (!passkeyStillBelongs(key.made_under, key)) return { ok: false, problem: 'unknown' };
    if (key.account_status !== 'active') return { ok: false, problem: 'disabled' };
    await pool.query(
      'UPDATE user_passkey SET counter = $2, last_used_at = now() WHERE credential_id = $1',
      [key.credential_id, checked.authenticationInfo.newCounter]
    );
  } catch (e) {
    console.error('Passkey sign-in refused:', (e as Error)?.message);
    return { ok: false, problem: 'failed' };
  }
  return { ok: true, user: { id: key.id, email: key.email, full_name: key.full_name, profile_picture_url: key.profile_picture_url } };
}

/** Signed in within the last minutes, on this very session? */
async function signedInJustNow(req: NextApiRequest, userId: string): Promise<boolean> {
  const token = String(req.headers.authorization || '').replace(/^bearer\s+/i, '').trim();
  if (!token) return false;
  const found = await pool.query(
    `SELECT 1 FROM user_session
      WHERE token_hash = $1 AND user_id = $2 AND created_at > now() - make_interval(mins => $3)`,
    [hashSessionToken(token), userId, PASSKEY_FRESH_MINUTES]
  );
  return found.rows.length > 0;
}

export async function listPasskeys(userId: string) {
  await ensure();
  return (await pool.query(
    `SELECT credential_id AS id, device, created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM user_passkey WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId]
  )).rows;
}

export async function removePasskey(userId: string, id: string): Promise<boolean> {
  await ensure();
  return !!(await pool.query('DELETE FROM user_passkey WHERE user_id = $1 AND credential_id = $2', [userId, id])).rowCount;
}

export async function addOptions(req: NextApiRequest, userId: string) {
  const rp = site();
  if (!rp) return { problem: 'unavailable' as const };
  await ensure();
  if (!(await signedInJustNow(req, userId))) return { problem: 'reauth' as const };
  const user = (await pool.query('SELECT email, full_name FROM app_user WHERE id = $1', [userId])).rows[0];
  if (!user) return { problem: 'failed' as const };
  const existing = (await pool.query('SELECT credential_id, transports FROM user_passkey WHERE user_id = $1', [userId])).rows;
  if (existing.length >= PASSKEYS_PER_ACCOUNT) return { problem: 'full' as const };
  const name = (await pool.query('SELECT company_shortname, company_name FROM training_provider LIMIT 1')).rows[0];
  const options = await generateRegistrationOptions({
    rpID: rp.id,
    rpName: `${name?.company_shortname || name?.company_name || 'Training'} TMS`,
    userID: new TextEncoder().encode(userId),
    userName: user.email,
    userDisplayName: user.full_name || user.email,
    attestationType: 'none',
    excludeCredentials: existing.map((k) => ({ id: k.credential_id, transports: k.transports })),
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
  });
  await keepChallenge(options.challenge, userId);
  return { options };
}

export async function savePasskey(req: NextApiRequest, userId: string, response: any): Promise<PasskeyProblem | null> {
  const rp = site();
  if (!rp) return 'unavailable';
  await ensure();
  if (!(await signedInJustNow(req, userId))) return 'reauth';
  const challenge = await takeChallenge(response, userId);
  if (!challenge) return 'expired';
  try {
    const checked = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.id, requireUserVerification: true,
    });
    if (!checked.verified || !checked.registrationInfo) return 'failed';
    const { credential } = checked.registrationInfo;
    const saved = await pool.query(
      `INSERT INTO user_passkey (credential_id, user_id, email, public_key, counter, transports, device)
       SELECT $1, id, lower(email), $3, $4, $5, $6 FROM app_user WHERE id = $2
       ON CONFLICT (credential_id) DO NOTHING`,
      [credential.id, userId, Buffer.from(credential.publicKey), credential.counter, credential.transports || [],
        deviceLabel(req.headers['user-agent'])]
    );
    return saved.rowCount ? null : 'failed';
  } catch (e) {
    console.error('Passkey not saved:', (e as Error)?.message);
    return 'failed';
  }
}
