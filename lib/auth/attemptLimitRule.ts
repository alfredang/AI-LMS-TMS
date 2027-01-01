/**
 * How often one sign-in action may be tried. Pure numbers, no database.
 *
 * A whole class (about 30 learners) signs in at the same moment from one office
 * address, so every limit that protects an account counts per email (or per
 * code). The per-address limits are only a ceiling against bulk traffic and are
 * far above what a full training centre produces.
 */
export interface AttemptLimit {
  max: number;
  minutes: number;
}

export const SIGN_IN_LIMITS = {
  /** Sign-in codes emailed to one address. */
  otpSendPerEmail: { max: 5, minutes: 10 },
  otpSendPerIp: { max: 1000, minutes: 15 },
  /** Wrong tries on one code; after these the code is void and a new one is needed. */
  otpWrongPerCode: { max: 5, minutes: 60 },
  /** Wrong codes for one email across several codes. */
  otpWrongPerEmail: { max: 15, minutes: 15 },
  /** Wrong passwords for one email; signing in by code still works meanwhile. */
  passwordWrongPerEmail: { max: 10, minutes: 15 },
  /** Wrong codes and passwords together from one address. */
  wrongPerIp: { max: 300, minutes: 15 },
  /** Google sign-ins started from one address. */
  googleStartPerIp: { max: 100, minutes: 15 },
  /** Passkey sign-ins started from one address: every opening of the login page counts. */
  passkeyStartPerIp: { max: 1000, minutes: 15 },
  passwordResetPerEmail: { max: 3, minutes: 60 },
  passwordResetPerIp: { max: 100, minutes: 60 },
  /** Login-page feedback form. */
  feedbackPerIp: { max: 20, minutes: 60 },
  feedbackTotal: { max: 200, minutes: 60 },
  /** AI assistant and AI writing tools, per signed-in account. */
  aiPerUser: { max: 60, minutes: 10 },
  aiPerUserDay: { max: 600, minutes: 1440 },
} as const satisfies Record<string, AttemptLimit>;

/** Address typed by a person: trimmed, lower case, one address only; null when it is not one. */
export function cleanEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email)) return null;
  return email;
}

/** One header line: no line breaks or control characters. */
export function headerText(value: unknown, max = 200): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

/**
 * The visitor's address as the reverse proxy saw it. The proxy appends the
 * address it received the request from, so the last entry is the one a caller
 * cannot choose.
 */
export function clientAddress(headers: Record<string, unknown>, socketAddress?: string | null): string {
  const raw = headers['x-forwarded-for'];
  const text = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '';
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] || socketAddress || 'unknown';
}
