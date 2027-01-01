/**
 * Passkeys: signing in with Face ID, a fingerprint or the device's screen lock (user rule,
 * 2027-01-01: better security with no friction for learners and trainers).
 *
 * A passkey is an extra way in, never the only one: the one-time code (OTP) always works. It is
 * offered once after an OTP sign-in, on a device that can do it, and can be refused with one tap.
 * Tenant data, never code: `training_provider.passkey_login_enabled`.
 *
 * Pure: no database, no browser.
 */

/** A passkey may be added only this soon after signing in, so a borrowed open session cannot add one. */
export const PASSKEY_FRESH_MINUTES = 15;
/** How long the login page may wait for the person to pick a passkey. */
export const PASSKEY_CHALLENGE_MINUTES = 30;
export const PASSKEYS_PER_ACCOUNT = 10;
/** "Not now" is remembered on the device for this long. */
export const PASSKEY_ASK_AGAIN_DAYS = 90;

export const PASSKEY_MESSAGES = {
  failed: 'That did not work. Please sign in with the one-time code (OTP) sent to your email.',
  expired: 'That took too long. Please try again, or sign in with the one-time code (OTP).',
  unknown: 'This passkey is no longer linked to an account here. Please sign in with the one-time code (OTP) sent to your email.',
  disabled: 'Your account has been disabled. Please contact your training provider.',
  unavailable: 'Passkeys are not available. Please sign in with the one-time code (OTP) sent to your email.',
  too_many: 'Too many attempts. Please wait 15 minutes, or sign in with the one-time code (OTP).',
  reauth: 'For your security, please sign out and sign in again with your one-time code (OTP). We will offer the passkey right after.',
  full: `An account can have up to ${PASSKEYS_PER_ACCOUNT} passkeys. Please remove one first.`,
} as const;
export type PasskeyProblem = keyof typeof PASSKEY_MESSAGES;

/** The site a passkey belongs to, from the site's own address; null where passkeys cannot work. */
export function relyingParty(baseUrl: string | undefined): { id: string; origin: string } | null {
  try {
    const url = new URL(String(baseUrl || ''));
    const local = url.hostname === 'localhost';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    // A browser refuses a passkey for a bare IP address.
    if (/^[\d.]+$/.test(url.hostname) || url.hostname.includes(':')) return null;
    return { id: url.hostname, origin: url.origin };
  } catch {
    return null;
  }
}

/** The challenge the browser says it answered; it counts only once it is found among ours. */
export function challengeOf(response: unknown): string | null {
  try {
    const data = (response as any)?.response?.clientDataJSON;
    if (typeof data !== 'string' || data.length > 4000) return null;
    const challenge = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))?.challenge;
    return typeof challenge === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(challenge) ? challenge : null;
  } catch {
    return null;
  }
}

/** "iPhone", "Windows computer": what the profile page calls the device. */
export function deviceLabel(userAgent: unknown): string {
  const ua = String(userAgent ?? '');
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android device';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows computer';
  if (/CrOS/.test(ua)) return 'Chromebook';
  return 'This device';
}

/**
 * A passkey signs in only while its account still holds the email it was made under. When staff move
 * that email to somebody else, or the account is released or deleted, the passkey stops by itself.
 */
export function passkeyStillBelongs(
  madeUnder: string, account: { email?: string | null; secondary_email?: string | null; additional_emails?: string[] | null }
): boolean {
  const mine = String(madeUnder || '').trim().toLowerCase();
  return !!mine && [account.email, account.secondary_email, ...(account.additional_emails || [])]
    .some((e) => String(e ?? '').trim().toLowerCase() === mine);
}
