/**
 * A Direct Application with no NRIC / ID: the learner is emailed the SWDA form (user rule, 2026-12-16).
 *
 * TPGateway sometimes hands the TMS a confirmed application without the learner's NRIC / ID (for
 * example one read from the notification email), and SSG enrolment cannot start without it. The
 * TMS no longer waits for an admin to ask the learner: after every Fetch & Enrol Direct
 * Applications run it emails the learner the class's SWDA enrolment form, as a button and as a QR
 * code to scan with a phone. The form asks what the grant application needs (full name, NRIC/FIN,
 * date of birth, nationality, contact number, email, who is paying). When the learner submits it,
 * the NRIC and date of birth are written to the application and the normal automation carries on
 * (SSG enrolment → grant → class → Google event → invoice).
 *
 * - One email, then one reminder after DA_ID_FORM_REMINDER_HOURS if the form is still not in:
 *   DA_ID_FORM_MAX_SENDS in all. After that it is the admin's (escalation point "No NRIC / ID").
 * - Only for a confirmed application whose class has not started, is in the TMS and has a learner
 *   email. Anything else stays with the admin escalation.
 * - Tenant opt-in: Training Provider → Templates → Order Enrolment Emails → "Email the SWDA form
 *   when a Direct Application has no NRIC / ID". The wording is that page's template
 *   "SWDA form (Direct Application, no NRIC)", never code.
 * - The link carries an unguessable token (da_identity_request.token); the QR image is drawn by
 *   /api/public/da-form-qr for a live token only.
 *
 * Pure module (no DB import): queries and sends are in ./directApplicationIdentityRequest.ts.
 */
export const DA_ID_FORM_MAX_SENDS = 2;
export const DA_ID_FORM_REMINDER_HOURS = 48;
export const DA_ID_FORM_TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;

export type DaIdFormSkip = 'no_email' | 'class_not_in_tms' | 'class_started' | 'max_sent' | 'waiting_for_reminder';

/** Is the first email or the reminder due now? */
export function daIdFormDue(sentCount: number, lastSentAt: Date | string | null, now: Date = new Date()): 'first' | 'reminder' | DaIdFormSkip {
  if (!sentCount || !lastSentAt) return 'first';
  if (sentCount >= DA_ID_FORM_MAX_SENDS) return 'max_sent';
  const hours = (now.getTime() - new Date(lastSentAt).getTime()) / 3_600_000;
  return hours >= DA_ID_FORM_REMINDER_HOURS ? 'reminder' : 'waiting_for_reminder';
}

const trimSite = (site: string) => String(site || '').replace(/\/+$/, '');

/** The form the learner opens: the class's SWDA form, opened by the application's token. */
export function daIdFormLink(site: string, runUuid: string, token: string): string {
  return `${trimSite(site)}/enrol/${encodeURIComponent(runUuid)}?da=${encodeURIComponent(token)}`;
}

/** The QR image of that link, shown in the email. */
export function daIdFormQrUrl(site: string, token: string): string {
  return `${trimSite(site)}/api/public/da-form-qr?t=${encodeURIComponent(token)}`;
}

/** The {FORM_QR} block of the email: the QR picture, linked to the form. */
export function daIdFormQrHtml(link: string, qrUrl: string): string {
  const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<a href="${attr(link)}"><img src="${attr(qrUrl)}" width="200" height="200" alt="QR code: scan to open the enrolment form" style="display:block;border:1px solid #d1d5db;border-radius:8px;"></a>`;
}

/** What the admin escalation says about the form, so the admin knows the learner was asked. */
export function daIdFormEscalationNote(sentCount: number, lastSentAt: string | null, skip?: DaIdFormSkip | null): string {
  if (sentCount > 0 && lastSentAt) {
    const when = new Date(lastSentAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' });
    return sentCount >= DA_ID_FORM_MAX_SENDS
      ? `SWDA form emailed to the learner ${sentCount} times (last ${when}); not filled in yet`
      : `SWDA form emailed to the learner on ${when}; not filled in yet`;
  }
  if (skip === 'no_email') return 'No learner email, so the SWDA form could not be sent';
  if (skip === 'class_not_in_tms') return 'Class not in the TMS, so the SWDA form could not be sent';
  return 'SWDA form not emailed yet';
}

// ── What TPGateway's enrolment needs from the learner (user rule, 2026-12-16) ──────────────

/**
 * The learner details the SSG / TPGateway enrolment request carries (lib/ssg/buildEnrolmentPayload.ts).
 * `blocks`: without it the request cannot be sent at all. The date of birth does not block: SSG
 * accepts some enrolments without it, so the enrolment is tried first, and only when SSG refuses
 * is the application held for the learner's details.
 */
export const DA_ENROLMENT_DETAILS: { key: 'trainee_id' | 'trainee_name' | 'trainee_email' | 'date_of_birth'; label: string; blocks: boolean }[] = [
  { key: 'trainee_id', label: 'NRIC / FIN / ID', blocks: true },
  { key: 'trainee_name', label: 'full name', blocks: true },
  { key: 'trainee_email', label: 'email address', blocks: true },
  { key: 'date_of_birth', label: 'date of birth', blocks: false },
];

const filled = (v: unknown) => {
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  const s = String(v ?? '').trim();
  return !!s && !/^(null|undefined|n\/a|-)$/i.test(s);
};

/** Which enrolment details an application lacks, and whether that stops the SSG enrolment before it is tried. */
export function daMissingEnrolmentDetails(row: Record<string, unknown>): { missing: string[]; blocks: boolean } {
  const lacking = DA_ENROLMENT_DETAILS.filter((d) => !filled(row[d.key]));
  return { missing: lacking.map((d) => d.label), blocks: lacking.some((d) => d.blocks) };
}

/** The stored reason. Keeps the "identity:" prefix the Direct Applications page and the escalation read. */
export function daIdentityError(missing: string[], ssgError?: string): string {
  const list = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}` : missing[0] || 'learner details';
  return `identity: Missing ${list} for SSG enrolment${ssgError ? ` (SSG refused: ${ssgError.slice(0, 300)})` : ''}`;
}
