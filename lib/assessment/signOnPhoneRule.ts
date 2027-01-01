/**
 * Signing the Assessment Summary Record (or saving a signature) on a phone.
 *
 * A person signed in on a computer asks for a sign-on-phone ticket and shows it
 * as a QR code. The phone opens /sign/<token>: the token stands for that person,
 * so the phone needs no sign-in, and whatever is drawn there is saved to their
 * own signature record. The computer watches the ticket and picks the result up.
 *
 *   kind 'assessor'  the trainer's assessor block (name, NRIC, signature)
 *   kind 'learner'   the learner's candidate block
 *   courseRunId      with a class, the phone also signs that class's records:
 *                    a learner signs their own Candidate block; an assessor
 *                    signs the Assessor block of every learner still unsigned.
 *                    Without one, the phone only saves the signature.
 *
 * A learner who scans the class QR code instead (/asr/<class id>) signs in on
 * the phone with the usual email code and is then handed a ticket of their own.
 *
 * This file holds the rule only (no DB or Drive access) so it can be tested.
 * `signOnPhone.ts` applies it.
 */

export type SignKind = 'learner' | 'assessor';

/** How long a QR code works after it is shown. */
export const SIGN_TICKET_MINUTES = 30;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSignKind(value: unknown): SignKind | null {
  return value === 'learner' || value === 'assessor' ? value : null;
}

/** A token as issued: 32 url-safe base64 characters. Anything else is not looked up. */
export function isWellFormedToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{30,64}$/.test(value);
}

export function parseCourseRunId(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : '';
  return UUID_RE.test(id) ? id : null;
}

export function signOnPhoneLink(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/sign/${encodeURIComponent(token)}`;
}

/** The class QR code learners scan to sign their record on their own phone. */
export function classSignLink(origin: string, courseRunId: string): string {
  return `${origin.replace(/\/+$/, '')}/asr/${encodeURIComponent(courseRunId)}`;
}

/** yyyy-mm-dd, else null. */
export function parseSignDate(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** The date a record is signed with by default: the class's last day once it has passed, else today. */
export function defaultSignDate(classEndDate: string | null | undefined, today: string): string {
  return classEndDate && classEndDate <= today ? classEndDate : today;
}

/**
 * The day (yyyy-mm-dd, Singapore) a signature was really given, when it is not the date written on the
 * record; null when they are the same. A late signature carries the class's last day, so the class page
 * shows this day as well: 2027-01-01 a trainer who had just signed five November records saw only the
 * November dates, and took the reminder they had received for a mistake.
 */
export function signedOnAnotherDay(signDate: string | null | undefined, signedAt: string | null | undefined): string | null {
  const at = signedAt ? Date.parse(signedAt) : NaN;
  if (!signDate || Number.isNaN(at)) return null;
  const day = new Date(at + 8 * 3600_000).toISOString().slice(0, 10);
  return day === signDate.slice(0, 10) ? null : day;
}

/** The phone sends the drawn signature as a PNG data URL; null when it is not one. */
export function signatureDataUrlOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('data:image/png;base64,') && value.length < 800_000
    ? value
    : null;
}
