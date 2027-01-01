import type { SoftwareItem } from '../course/softwareDownloadRule';

/**
 * LahLah Post free accounts for learners (user request, 2027-01-01). A course uses LahLah Post when its
 * Software Download list has an item whose website is on LAHLAH_POST_HOST. The learners of that course's
 * current and upcoming classes get a free account there, registered by job `register_lahlahpost_learners`
 * (registerLearners.ts). Only the name and email are sent, and no email goes to the learner.
 *
 * Pure rules only (no database, no network): tests/lahlahpost-learners.test.ts.
 */
export const LAHLAH_POST_HOST = 'lahlahpost.tertiaryinfotech.com';
export const LAHLAH_POST_DEFAULT_URL = `https://${LAHLAH_POST_HOST}`;
export const LAHLAH_POST_LEARNERS_PATH = '/api/partner/learners';
/** The most learners the API takes in one call. */
export const LAHLAH_POST_MAX_BATCH = 200;
/** `source` of every registration. */
export const LAHLAH_POST_SOURCE = 'tms';

export interface LahLahPostLearner { email: string; name: string }

export function isLahLahPost(item: Pick<SoftwareItem, 'website'>): boolean {
  try {
    return new URL(item.website).hostname === LAHLAH_POST_HOST;
  } catch {
    return false;
  }
}

export const usesLahLahPost = (software: SoftwareItem[]): boolean => software.some(isLahLahPost);

/** The API address: blank is the default; the key and learners only ever go over https (this computer excepted, off production). */
export function lahlahPostBaseUrl(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  if (!value) return LAHLAH_POST_DEFAULT_URL;
  try {
    const u = new URL(value);
    const local = process.env.NODE_ENV !== 'production' && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
    if ((u.protocol !== 'https:' && !local) || u.username || u.password || u.search || u.hash) return null;
    return u.href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The same test LahLah Post makes. */
export const isEmail = (email: string): boolean => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/**
 * Learners of these courses ($1) in a class that has not ended, not yet in lahlahpost_registration.
 * The enrolments are the Practice Exam's active ones (pages/api/practice-exam/course-run.ts), and never a
 * learner staff took off the class. Narrower than classMemberSql on purpose: a Cancelled enrolment does not
 * send anyone's details out, and that learner can still sign up free.
 */
export const LAHLAH_POST_LEARNERS_SQL = `
  SELECT DISTINCT ON (LOWER(TRIM(au.email))) LOWER(TRIM(au.email)) AS email, TRIM(au.full_name) AS name
    FROM enrollment e
    JOIN course_run cr ON cr.id = e.course_run_id
    JOIN app_user au ON au.id = e.user_id
   WHERE cr.course_id = ANY($1::uuid[])
     AND NOT COALESCE(cr.is_deleted, false)
     AND cr.class_status IS DISTINCT FROM 'Cancelled'
     AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
     AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('cancelled', 'withdrawn', 'rejected', 'admin removed')
     AND TRIM(COALESCE(au.email, '')) <> ''
     AND NOT EXISTS (SELECT 1 FROM lahlahpost_registration r WHERE r.email = LOWER(TRIM(au.email)))
   ORDER BY LOWER(TRIM(au.email)), e.created_at DESC`;

export function inBatches<T>(items: T[], size = LAHLAH_POST_MAX_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface BatchAnswer {
  created: number;
  existing: number;
  /** Addresses LahLah Post refused. */
  invalid: string[];
}

/**
 * Reads `{ success, created, existing, invalid }`: two counts and the list of refused addresses. Throws on
 * anything else, so nobody is recorded as registered from an answer that is not clear.
 */
export function readBatchAnswer(body: unknown, batch: LahLahPostLearner[]): BatchAnswer {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.success !== true) throw new Error(typeof b.error === 'string' ? b.error : 'LahLah Post: unexpected answer');
  const sent = new Set(batch.map((l) => l.email));
  const invalid = Array.isArray(b.invalid) ? b.invalid.map((e) => String(e).trim().toLowerCase()) : null;
  if (!invalid || invalid.some((e) => !sent.has(e))) throw new Error('LahLah Post: the answer does not say which addresses it refused');
  return { created: Number(b.created) || 0, existing: Number(b.existing) || 0, invalid };
}
