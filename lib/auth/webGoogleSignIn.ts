import type { NextApiRequest, NextApiResponse } from 'next';
import crypto from 'node:crypto';
import pool from '../db';
import { getGoogleOauthRedirectUri } from '../googleOauthRenew';
import { countAttempt } from './attemptLimit';
import { SIGN_IN_LIMITS, clientAddress } from './attemptLimitRule';
import { completeSignIn, signInRoles } from './completeSignIn';
import { getSignInPolicy } from './signInPolicy';
import { googleAddress, googleProblemMessage, mayUseGoogleSignIn, type GoogleClaims, type GoogleSignInProblem } from './signInPolicyRule';

/**
 * Staff sign in to the website with Google (user rule, 2026-12-30; rule in signInPolicyRule.ts).
 *
 * It uses the training provider's own Google OAuth client and its already registered redirect URI
 * (/api/integrations/google/oauth-callback), like the apps' admin sign-in (lib/mobileGoogleSignIn.ts):
 *   1. GET /api/auth/google-start stores a single-use state tied to a cookie of this browser and goes
 *      to Google (openid + email only; the stored refresh token is never touched).
 *   2. Google returns to the shared callback; a state starting with "w_" is handed to
 *      finishWebGoogleSignIn. The same browser must come back. The account must exist, be active, use
 *      an accepted domain and hold a staff role. No account is ever created here.
 *   3. The browser returns to /?google=ready, and the login page posts to /api/auth/google-exchange:
 *      the cookie alone, once and within two minutes, is traded for the session. No token, code or
 *      email is ever put in a page address.
 */
export const WEB_STATE_PREFIX = 'w_';
const COOKIE = 'tms_google_signin';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let schema: Promise<unknown> | undefined;
function ensure() {
  return (schema ||= pool.query(`CREATE TABLE IF NOT EXISTS web_google_signin (
    state text PRIMARY KEY,
    browser_digest text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    user_id uuid REFERENCES app_user(id) ON DELETE CASCADE,
    ready_until timestamptz
  )`).catch((e) => { schema = undefined; throw e; }));
}

function setCookie(res: NextApiResponse, value: string, maxAge: number) {
  // Secure wherever the site is served over https; localhost is http.
  const secure = getGoogleOauthRedirectUri().startsWith('https://') ? '; Secure' : '';
  // Lax: sent when Google brings the browser back, never with another site's POST.
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

function browserDigest(req: NextApiRequest): string | null {
  const value = req.cookies?.[COOKIE];
  return value && /^[0-9a-f]{64}$/.test(value) ? sha256(value) : null;
}

function home(res: NextApiResponse, result: 'ready' | GoogleSignInProblem) {
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, `/?google=${result}`);
}

async function googleClient(): Promise<{ id: string; secret: string } | null> {
  const row = (await pool.query('SELECT google_client_id, google_client_secret FROM training_provider LIMIT 1')).rows[0];
  return row?.google_client_id && row?.google_client_secret
    ? { id: row.google_client_id, secret: row.google_client_secret } : null;
}

/** Should the login page offer it? */
export async function webGoogleSignInOffered(): Promise<boolean> {
  try {
    return (await getSignInPolicy()).googleDomains.length > 0 && !!(await googleClient());
  } catch {
    return false;
  }
}

/** GET /api/auth/google-start */
export async function startWebGoogleSignIn(req: NextApiRequest, res: NextApiResponse) {
  try {
    const { googleDomains } = await getSignInPolicy();
    const client = googleDomains.length ? await googleClient() : null;
    if (!client) return home(res, 'unavailable');
    const address = clientAddress(req.headers, req.socket?.remoteAddress);
    if (await countAttempt(`google-start:${address}`, SIGN_IN_LIMITS.googleStartPerIp)) return home(res, 'too_many');

    await ensure();
    await pool.query(`DELETE FROM web_google_signin WHERE created_at < now() - interval '1 hour'`);
    const state = WEB_STATE_PREFIX + crypto.randomBytes(24).toString('hex');
    const browser = crypto.randomBytes(32).toString('hex');
    await pool.query('INSERT INTO web_google_signin (state, browser_digest) VALUES ($1, $2)', [state, sha256(browser)]);
    setCookie(res, browser, 600);
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: client.id,
      redirect_uri: getGoogleOauthRedirectUri(),
      scope: 'openid email',
      prompt: 'select_account',
      state,
    });
    // Only narrows the account list Google shows; the answer is checked in googleAddress().
    if (googleDomains.length === 1) params.set('hd', googleDomains[0]);
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  } catch (e) {
    console.error('Google sign-in could not start:', (e as Error)?.message);
    return home(res, 'failed');
  }
}

/** The active account an address belongs to: by its main email first, then its other emails. */
async function accountFor(email: string) {
  return (await pool.query(
    `SELECT id, email, full_name, profile_picture_url, account_status
       FROM public.app_user
      WHERE LOWER(email) = $1 OR LOWER(secondary_email) = $1
         OR $1 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(additional_emails, '{}')) AS x)
      ORDER BY (LOWER(email) = $1) DESC LIMIT 1`,
    [email]
  )).rows[0];
}

/** Called by the shared Google callback when the state carries WEB_STATE_PREFIX. */
export async function finishWebGoogleSignIn(req: NextApiRequest, res: NextApiResponse) {
  const { code, state, error: oauthError } = req.query;
  const browser = browserDigest(req);
  if (typeof state !== 'string' || !browser) return home(res, 'expired');
  try {
    await ensure();
    // Taken out at once, so a repeated callback finds nothing; only the browser that started it matches.
    const claimed = await pool.query(
      `DELETE FROM web_google_signin
        WHERE state = $1 AND browser_digest = $2 AND user_id IS NULL AND created_at > now() - interval '10 minutes'
        RETURNING state`,
      [state, browser]
    );
    if (!claimed.rowCount) return home(res, 'expired');
    if (oauthError || typeof code !== 'string') return home(res, oauthError === 'access_denied' ? 'cancelled' : 'failed');

    const { googleDomains } = await getSignInPolicy();
    const client = googleDomains.length ? await googleClient() : null;
    if (!client) return home(res, 'unavailable');
    const answer = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: client.id, client_secret: client.secret,
        redirect_uri: getGoogleOauthRedirectUri(), grant_type: 'authorization_code',
      }),
    });
    const data: any = await answer.json().catch(() => ({}));
    if (!answer.ok) return home(res, 'failed');
    // The id_token comes straight from Google's token endpoint over TLS, so it needs no signature check.
    let claims: GoogleClaims = {};
    try {
      claims = JSON.parse(Buffer.from(String(data.id_token).split('.')[1], 'base64url').toString('utf8')) || {};
    } catch { /* no claims: refused below */ }
    const who = googleAddress(claims, client.id, googleDomains);
    if (who.ok === false) return home(res, who.problem);

    const user = await accountFor(who.email);
    if (!user) return home(res, 'no_account');
    if (user.account_status !== 'active') return home(res, 'disabled');
    if (!mayUseGoogleSignIn(await signInRoles(user.id))) return home(res, 'not_staff');

    await pool.query(
      `INSERT INTO web_google_signin (state, browser_digest, user_id, ready_until)
       VALUES ($1, $2, $3, now() + interval '2 minutes')`,
      [`ready_${crypto.randomBytes(24).toString('hex')}`, browser, user.id]
    );
    return home(res, 'ready');
  } catch (e) {
    console.error('Google sign-in did not complete:', (e as Error)?.message);
    return home(res, 'failed');
  }
}

/** POST /api/auth/google-exchange: this browser's finished Google sign-in → the session, once. */
export async function exchangeWebGoogleSignIn(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const refuse = (status: number, problem: GoogleSignInProblem) =>
    res.status(status).json({ success: false, error: googleProblemMessage(problem) });
  const browser = browserDigest(req);
  if (!browser) return refuse(401, 'expired');
  try {
    await ensure();
    setCookie(res, '', 0);
    const row = (await pool.query(
      `DELETE FROM web_google_signin WHERE browser_digest = $1 AND user_id IS NOT NULL
        RETURNING user_id, ready_until > now() AS fresh`,
      [browser]
    )).rows[0];
    if (!row?.fresh) return refuse(401, 'expired');
    const user = (await pool.query(
      `SELECT id, email, full_name, profile_picture_url, account_status FROM public.app_user WHERE id = $1`,
      [row.user_id]
    )).rows[0];
    if (!user || user.account_status !== 'active') return refuse(403, 'disabled');
    const dbRoles = await signInRoles(user.id);
    if (!mayUseGoogleSignIn(dbRoles)) return refuse(403, 'not_staff');
    return res.status(200).json(await completeSignIn(user, { dbRoles }));
  } catch (e) {
    console.error('Google sign-in exchange failed:', (e as Error)?.message);
    return refuse(500, 'failed');
  }
}
