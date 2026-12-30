/**
 * How people sign in (user rule, 2026-12-30): a one-time code sent to their email (OTP) for
 * everyone, no passwords, and Google sign-in for staff whose Google address is a company one.
 *
 * It is tenant data, never code: `training_provider.password_login_enabled` (false = nobody signs in,
 * resets or sets a password) and `training_provider.social_login_domains` (the email domains Google
 * sign-in accepts, comma separated; empty = no Google sign-in). lib/auth/signInPolicy.ts reads them.
 *
 * Pure: no imports, so the login page can use it as well.
 */
export interface SignInPolicy {
  /** Passwords are accepted. */
  passwordLogin: boolean;
  /** Email domains Google sign-in accepts; none = Google sign-in is off. */
  googleDomains: string[];
}

export const PASSWORD_LOGIN_OFF_MESSAGE =
  'Password sign-in is no longer available. Please sign in with the one-time code (OTP) sent to your email.';

/** "@Company.com, other.com" → ['company.com', 'other.com'] */
export function parseLoginDomains(value: unknown): string[] {
  const parts = String(value ?? '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, ''));
  return [...new Set(parts.filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)))];
}

/** The whole domain must match: staff@company.com, never staff@company.com.example.org or @sub.company.com. */
export function emailInDomains(email: string, domains: string[]): boolean {
  const parts = email.trim().toLowerCase().split('@');
  return parts.length === 2 && !!parts[0] && domains.includes(parts[1]);
}

/** Roles that may sign in with Google, as in user_role_map. Trainers and learners use the email code. */
export const GOOGLE_SIGN_IN_ROLES = ['Admin', 'Training Provider', 'Developer', 'Finance', 'Payroll'];

export function mayUseGoogleSignIn(dbRoles: string[]): boolean {
  return dbRoles.some((r) => GOOGLE_SIGN_IN_ROLES.includes(r));
}

/** What Google said about the person: the fields used from the id_token. */
export interface GoogleClaims {
  aud?: unknown;
  email?: unknown;
  email_verified?: unknown;
  hd?: unknown;
}

/** Why a Google sign-in stopped. Only this word travels in the page address, never an email. */
export type GoogleSignInProblem =
  | 'cancelled' | 'expired' | 'failed' | 'domain' | 'no_account' | 'disabled' | 'not_staff' | 'unavailable' | 'too_many';

/** The address Google vouches for, when it may sign in here. */
export function googleAddress(
  claims: GoogleClaims, clientId: string, domains: string[]
): { ok: true; email: string } | { ok: false; problem: GoogleSignInProblem } {
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (!clientId || claims.aud !== clientId || !email || !verified) return { ok: false, problem: 'failed' };
  // `hd` is there only for an account the company manages. A personal Google account opened with a
  // company address has none, and would go on working after the mailbox is closed.
  if (typeof claims.hd !== 'string' || !claims.hd || !emailInDomains(email, domains)) return { ok: false, problem: 'domain' };
  return { ok: true, email };
}

const HOW = 'Please sign in with the one-time code (OTP) sent to your email.';

/** What the login page says for a problem word in its address. */
export function googleProblemMessage(problem: string, domains: string[] = []): string {
  const at = domains.length ? domains.map((d) => `@${d}`).join(' or ') : 'your company';
  switch (problem) {
    case 'cancelled': return 'Google sign-in was cancelled.';
    case 'expired': return 'That Google sign-in expired. Please try again.';
    case 'domain': return `Google sign-in works only with an ${at} account. ${HOW}`;
    case 'no_account': return `There is no TMS account for that Google address. ${HOW}`;
    case 'disabled': return 'Your account has been disabled. Please contact your training provider.';
    case 'not_staff': return `Google sign-in is for staff only. ${HOW}`;
    case 'unavailable': return `Google sign-in is not available. ${HOW}`;
    case 'too_many': return 'Too many attempts. Please wait 15 minutes, or sign in with a one-time code (OTP).';
    default: return 'Google sign-in did not complete. Please try again, or sign in with a one-time code (OTP).';
  }
}
