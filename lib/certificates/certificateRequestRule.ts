/**
 * Certificate Request Agentic Flow (user request, 2026-12-29): a learner fills in the Certificate Request form
 * on the storefront (ai-mms /certificate/request/: name, email, course title, course code, start and end date)
 * and the TMS makes the certificate and emails it. Pure: no database, no network. Store and steps:
 * ./certificateRequests.ts.
 *
 * The form is public, so what it says is only used to FIND the learner's class, never to print a certificate:
 *   - the learner must be enrolled on the class in the TMS (matched by any email of their account, else by name);
 *   - the usual rule applies: class ended and the attendance minimum of Company Settings met;
 *   - the certificate carries the registered name and goes To the registered email only.
 * Anything else is left for the Operations team with the reason, so nobody can get a certificate for a class
 * they did not attend, or have somebody else's sent to them.
 *
 * Funded (TGS-) courses only: a C-code request is handled by the storefront itself (MMD_Certificate).
 */
import { isStorefrontCourseCode } from '../calendar/myCalendarRule';

export interface CertificateRequestInput {
  sourceSite: string;
  sourceId: number;
  learnerName: string;
  email: string;
  courseTitle: string;
  courseCode: string;
  startDate: string;   // YYYY-MM-DD
  endDate: string;
  submittedAt: string | null;
}

/** received = being worked on; waiting = the class has not ended; sent = done; review = left for staff. */
export type CertificateRequestState = 'received' | 'waiting' | 'sent' | 'review';
/** The step a request stopped at. */
export type CertificateRequestStep = 'match' | 'eligibility' | 'certificate' | 'email';

export const CERTIFICATE_REQUEST_EMAIL = 'certificate_request_review';
/** An open request is tried again by the daily certificate job for this long. */
export const CERTIFICATE_REQUEST_RETRY_DAYS = 60;
/** A learner who asks again within this many hours of their certificate email is not sent another. */
export const CERTIFICATE_RESEND_HOURS = 24;

const text = (v: unknown, max: number): string =>
  (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/\s+/g, ' ').trim().slice(0, max);

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export function normalizeCertificateRequest(input: unknown): { ok: true; request: CertificateRequestInput } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'request is required' };
  const r = input as Record<string, unknown>;
  const sourceId = Number(r.sourceId);
  if (!Number.isSafeInteger(sourceId) || sourceId <= 0) return { ok: false, error: 'request.sourceId must be a positive whole number' };
  const sourceSite = text(r.sourceSite, 40).toLowerCase();
  if (!/^[a-z0-9_]+$/.test(sourceSite)) return { ok: false, error: 'request.sourceSite is required' };
  const learnerName = text(r.learnerName, 200);
  const email = text(r.email, 200).toLowerCase();
  const courseTitle = text(r.courseTitle, 255);
  const courseCode = text(r.courseCode, 64).toUpperCase().replace(/\s+/g, '');
  const startDate = text(r.startDate, 10);
  const endDate = text(r.endDate, 10);
  if (!learnerName) return { ok: false, error: 'request.learnerName is required' };
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) return { ok: false, error: 'request.email must be an email address' };
  if (!courseTitle) return { ok: false, error: 'request.courseTitle is required' };
  if (!courseCode) return { ok: false, error: 'request.courseCode is required' };
  if (isStorefrontCourseCode(courseCode)) return { ok: false, error: 'a C-code (non-WSQ) certificate is issued by the storefront' };
  if (!isDate(startDate)) return { ok: false, error: 'request.startDate must be a date (YYYY-MM-DD)' };
  if (!isDate(endDate)) return { ok: false, error: 'request.endDate must be a date (YYYY-MM-DD)' };
  if (endDate < startDate) return { ok: false, error: 'request.endDate is before request.startDate' };
  const at = text(r.submittedAt, 40);
  return { ok: true, request: { sourceSite, sourceId, learnerName, email, courseTitle, courseCode, startDate, endDate,
    submittedAt: at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null } };
}

/** One enrolment that could be the learner's, as the store reads it. */
export interface CertificateRequestCandidate {
  enrollmentId: string;
  courseRunId: string | null;
  startDate: string | null;
  endDate: string | null;
  /** Every name and email the TMS and SSG hold for the learner. */
  names: string[];
  emails: string[];
  enrolmentStatus: string | null;
}

export type CertificateRequestMatch =
  | { kind: 'match'; candidate: CertificateRequestCandidate; by: 'email' | 'name' }
  | { kind: 'none'; reason: string }
  | { kind: 'ambiguous'; reason: string };

/** The words of a name in any order: "TAN Wei Ming" and "Wei Ming Tan" are the same. A single word names nobody. */
export function nameKey(name: string): string {
  const words = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length < 2 ? '' : words.sort().join(' ');
}

const OFF_CLASS = /cancel|withdraw|removed/i;

/** Classes that fit the dates on the form: both days, else the first day, else an overlap. */
function byDates(r: CertificateRequestInput, list: CertificateRequestCandidate[]): CertificateRequestCandidate[] {
  const tiers = [
    (c: CertificateRequestCandidate) => c.startDate === r.startDate && (c.endDate || c.startDate) === r.endDate,
    (c: CertificateRequestCandidate) => c.startDate === r.startDate,
    (c: CertificateRequestCandidate) => !!c.startDate && c.startDate <= r.endDate && (c.endDate || c.startDate) >= r.startDate,
  ];
  for (const fits of tiers) { const hit = list.filter(fits); if (hit.length) return hit; }
  return [];
}

/**
 * Which enrolment of this course the request is for. `candidates` are enrolments of the course on the form.
 * By email the dates may be wrong when the learner took the course only once (the certificate prints the real
 * dates); by name the dates must fit too.
 */
export function matchCertificateRequest(r: CertificateRequestInput, candidates: CertificateRequestCandidate[]): CertificateRequestMatch {
  const key = nameKey(r.learnerName);
  const byEmail = candidates.filter((c) => c.emails.some((e) => e.trim().toLowerCase() === r.email));
  const byName = key ? candidates.filter((c) => c.names.some((n) => nameKey(n) === key)) : [];
  for (const [by, list] of [['email', byEmail], ['name', byName]] as const) {
    if (!list.length) continue;
    let hit = byDates(r, list);
    if (!hit.length && by === 'email') hit = list;
    const live = hit.filter((c) => !OFF_CLASS.test(c.enrolmentStatus || ''));
    if (live.length) hit = live;
    if (hit.length === 1) return { kind: 'match', candidate: hit[0], by };
    if (hit.length > 1) return { kind: 'ambiguous', reason: `More than one enrolment fits this request (${[...new Set(hit.map((c) => `run ${c.courseRunId || '?'}`))].join(', ')}). Check which class it is for and send the certificate from the class page.` };
  }
  if (byName.length) return { kind: 'none', reason: 'A learner with this name took the course, but not on these dates and not with this email. Check with the learner, then send the certificate from the class page.' };
  return { kind: 'none', reason: 'No enrolment of this learner on this course was found in the TMS (looked up by email and by name). If they attended, add them to the class, then send the certificate from the class page.' };
}

/** What a refused issue means for the request: wait for the class to end, try again soon, or leave it for staff. */
export function outcomeOfRefusal(code: string): { state: CertificateRequestState; step: CertificateRequestStep } {
  if (code === 'class_not_ended') return { state: 'waiting', step: 'eligibility' };
  if (code === 'generation_in_progress') return { state: 'received', step: 'certificate' };
  if (code === 'delivery_in_progress') return { state: 'received', step: 'email' };
  if (code === 'delivery_uncertain') return { state: 'review', step: 'email' };
  return { state: 'review', step: code === 'attendance_not_met' || code === 'ineligible' ? 'eligibility' : 'certificate' };
}

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The request as the staff email shows it. Everything typed on the public form is escaped. */
export function certificateRequestItemsHtml(r: Pick<CertificateRequestInput, 'learnerName' | 'email' | 'courseTitle' | 'courseCode' | 'startDate' | 'endDate'>, reason: string): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;vertical-align:top;';
  const rows = [['Learner', r.learnerName], ['Email', r.email], ['Course title', r.courseTitle], ['Course code', r.courseCode],
    ['Course start date', r.startDate], ['Course end date', r.endDate], ['Why it was not sent', reason]]
    .map(([k, v]) => `<tr><th style="${cell}background:#f3f4f6;text-align:left;">${k}</th><td style="${cell}">${escapeHtml(v)}</td></tr>`).join('');
  return `<table style="border-collapse:collapse;font-size:13px;"><tbody>${rows}</tbody></table>`;
}

export const CERTIFICATE_REQUEST_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS certificate_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'ai-mms',
  source_site TEXT NOT NULL,
  source_id BIGINT NOT NULL,
  learner_name TEXT NOT NULL,
  email TEXT NOT NULL,
  course_title TEXT NOT NULL,
  course_code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  state TEXT NOT NULL DEFAULT 'received' CHECK (state IN ('received', 'waiting', 'sent', 'review')),
  step TEXT,
  reason TEXT,
  enrollment_id UUID,
  course_run_id TEXT,
  matched_by TEXT,
  matched_at TIMESTAMPTZ,
  certificate_sent_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TIMESTAMPTZ,
  alerted_reason TEXT,
  alerted_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS certificate_request_open_idx ON certificate_request (state, created_at);
`;
