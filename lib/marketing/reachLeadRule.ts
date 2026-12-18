/**
 * Direct Applications and enrolment leads go to the tenant's newsletter list on Hostinger Reach
 * (user rule, 2026-12-18: "direct applications and enrollment leads are auto add to the SG
 * subscribers in Reach").
 *
 * The LMS never holds the Hostinger token (it can also stop or rebuild the VPSs). It posts each
 * contact to the storefront's subscriber API (ai-mms `POST /courses/api_subscriber`, header
 * X-API-Key), which adds it to that site's Reach list with the site tag and `src-<source>`.
 * Reach never overwrites an existing contact, so someone who unsubscribed stays unsubscribed.
 *
 * Pure rules only (no database, no network): tests/reach-lead-rule.test.ts.
 */

/** One tag per kind of lead; ai-mms turns it into the Reach tag `src-<source>`. */
export const REACH_LEAD_SOURCES = {
  /** A TPGateway Direct Application (da_application). */
  da: 'da',
  /** A learner from an enrolment form: SWDA / IBF Personal Form, or a learner on a Company Form. */
  enrolment: 'enrolment',
  /** The company contact on a Company Form or company application. */
  company: 'company',
  /** A new active Learner account on the LMS (replaces the MailerLite learner sync). */
  lms: 'lms',
} as const;
export type ReachLeadSource = (typeof REACH_LEAD_SOURCES)[keyof typeof REACH_LEAD_SOURCES];

/** Leads created in the last N days are picked up (the hourly run needs only the last day or two). */
export const REACH_LEAD_DEFAULT_DAYS = 30;
export const REACH_LEAD_MAX_DAYS = 3650;
/**
 * Leads from before this moment are already on Reach: the MailerLite import and a one-off export of
 * every LMS learner and lead on 2026-12-18 at about 14:52 UTC (the start overlaps it; Reach ignores
 * a contact it already has). Only a backfill run looks earlier.
 */
export const REACH_LEAD_START = '2026-12-18T14:50:00Z';
/**
 * Reach allows about 90 requests a minute for the whole account, shared with every storefront,
 * n8n and imports; above that Cloudflare blocks the caller (error 1015). Each subscriber call is
 * about one Reach request, so the job paces itself and caps each run.
 */
export const REACH_LEAD_MAX_PER_RUN = 200;
export const REACH_LEAD_PACE_MS = 1500;
/** Stop the run after this many "try again later" answers in a row. */
export const REACH_LEAD_MAX_RETRY_STREAK = 3;

/** The earliest lead a run looks at: N days back, never before REACH_LEAD_START unless a backfill. */
export function leadWindowStart(days: number, now: Date, backfill = false): Date {
  const byDays = new Date(now.getTime() - days * 86_400_000);
  if (backfill) return byDays;
  const floor = new Date(REACH_LEAD_START);
  return byDays > floor ? byDays : floor;
}

export function clampLeadDays(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return REACH_LEAD_DEFAULT_DAYS;
  return Math.min(n, REACH_LEAD_MAX_DAYS);
}

/**
 * The lead SQL: one row per address (lower case), its name and the first source it came from
 * (Direct Application first, then enrolment forms, company contacts, new learner accounts), created
 * at or after `$1` and not yet recorded in reach_synced_email. A dismissed enrolment form is not a
 * lead; a learner account must be active.
 */
export const REACH_LEAD_CANDIDATES_SQL = `
  WITH leads AS (
    SELECT lower(trim(trainee_email)) AS email, trainee_name AS name, 'da' AS source, 1 AS rank, created_at AS at
      FROM da_application
     WHERE created_at >= $1::timestamptz
    UNION ALL
    SELECT lower(trim(email)), trainee_name, 'enrolment', 2, submitted_at
      FROM enrolment_detail_request
     WHERE submitted_at >= $1::timestamptz AND status <> 'dismissed'
    UNION ALL
    SELECT lower(trim(trainee_email)), trainee_full_name, 'enrolment', 3, created_at
      FROM company_application
     WHERE created_at >= $1::timestamptz
    UNION ALL
    SELECT lower(trim(employer_contact_email)), employer_contact_name, 'company', 4, created_at
      FROM company_application
     WHERE created_at >= $1::timestamptz
    UNION ALL
    SELECT lower(trim(employer_contact_email)), employer_contact_name, 'company', 4, created_at
      FROM da_application
     WHERE created_at >= $1::timestamptz
    UNION ALL
    SELECT lower(trim(employer_contact_email)), employer_contact_name, 'company', 4, submitted_at
      FROM enrolment_detail_request
     WHERE submitted_at >= $1::timestamptz AND status <> 'dismissed'
    UNION ALL
    SELECT lower(trim(contact_email)), contact_name, 'company', 5, submitted_at
      FROM order_intake_company_submission
     WHERE submitted_at >= $1::timestamptz
    UNION ALL
    SELECT lower(trim(u.email)), u.full_name, 'lms', 6, u.created_at
      FROM app_user u
     WHERE u.created_at >= $1::timestamptz AND u.account_status = 'active'
       AND EXISTS (SELECT 1 FROM user_role_map r WHERE r.user_id = u.id AND r.role = 'Learner')
  )
  SELECT DISTINCT ON (l.email) l.email, NULLIF(trim(l.name), '') AS name, l.source
    FROM leads l
   WHERE l.email LIKE '%_@_%.__%'
     AND NOT EXISTS (SELECT 1 FROM reach_synced_email s WHERE s.email = l.email)
   ORDER BY l.email, l.rank, l.at
   LIMIT $2`;

/**
 * Why an address is never sent (kept in step with ai-mms MMD_Marketing_Helper_Reach::junkReason):
 * not an email, or a Singapore government address (gov.sg and every *.gov.sg, user rule 2026-07-18).
 * Role and no-reply mailboxes are refused by ai-mms itself, which answers `skipped`.
 */
export function leadSkipReason(email: string): 'invalid' | 'gov.sg' | null {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/.test(e)) return 'invalid';
  const domain = e.slice(e.lastIndexOf('@') + 1);
  if (domain === 'gov.sg' || domain.endsWith('.gov.sg')) return 'gov.sg';
  return null;
}

/** What the subscriber API's answer means for this contact. */
export type SubscriberOutcome =
  | { kind: 'added' }
  /** ai-mms will never add it (government, role or no-reply mailbox, invalid): record, never retry. */
  | { kind: 'skipped'; reason: string }
  /** This contact is wrong (400): record, never retry. */
  | { kind: 'rejected'; reason: string }
  /** Reach or the storefront is down: try the contact again next run. */
  | { kind: 'retry'; reason: string }
  /** The key or the set-up is wrong (401, 403, 404, 503): stop the run, nothing else will work. */
  | { kind: 'stop'; reason: string };

export function subscriberOutcome(status: number, body: unknown): SubscriberOutcome {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const why = text(b.message) || text(b.error) || `HTTP ${status}`;
  if (status >= 200 && status < 300) {
    if (b.ok === true && b.status === 'added') return { kind: 'added' };
    if (b.ok === true && b.status === 'skipped') return { kind: 'skipped', reason: text(b.reason) || 'skipped' };
    return { kind: 'retry', reason: `unexpected answer: ${JSON.stringify(b).slice(0, 120)}` };
  }
  if (status === 400) return { kind: 'rejected', reason: why };
  if (status === 401 || status === 403 || status === 404 || status === 405 || status === 503) {
    return { kind: 'stop', reason: `${status} ${why}` };
  }
  return { kind: 'retry', reason: `${status} ${why}` };
}

/** The storefront's subscriber API path (ai-mms MMD_Courses_Api_SubscriberController). */
export const SUBSCRIBER_API_PATH = '/courses/api_subscriber';

/** The subscriber API URL: the one set, else the storefront base URL + SUBSCRIBER_API_PATH. */
export function subscriberUrlFrom(setUrl: string | null | undefined, storefrontBase: string | null | undefined): string | null {
  const set = String(setUrl || '').trim();
  if (set) return validSubscriberUrl(set);
  const base = String(storefrontBase || '').trim();
  if (!base) return null;
  try {
    const u = new URL(base);
    return validSubscriberUrl(`${u.origin}${SUBSCRIBER_API_PATH}`);
  } catch {
    return null;
  }
}

/** The subscriber API URL must be https with no credentials, query or fragment. */
export function validSubscriberUrl(raw: string): string | null {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
    return u.toString();
  } catch {
    return null;
  }
}
