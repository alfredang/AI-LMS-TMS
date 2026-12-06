import pool from '../db';
import { msfCourseUrl, parseMsfCoursePage } from './myskillsfutureListingParse';

/**
 * Daily cache of each WSQ / CASL / IBF course's public MySkillsFuture listing:
 * the SSG funding tags (SFC, SFEC, MCES ...), SkillsFuture initiative tags (PSEA,
 * Free AI Sub ...) and which course runs can be applied for there. Read by
 * Browse Courses (lib/learner/browseCourses.ts) for funding badges and the
 * "Apply on MySkillsFuture" links. Job: `sync_myskillsfuture_listings`.
 *
 * A failed fetch keeps the last good listing and records the error, so an
 * outage never wipes a course's badges.
 */

// Twin of database/migrations/create_course_msf_listing.sql
let ensured: Promise<void> | null = null;
export function ensureMsfListingTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS course_msf_listing (
        course_id UUID PRIMARY KEY REFERENCES course(id) ON DELETE CASCADE,
        course_code TEXT NOT NULL,
        found BOOLEAN NOT NULL DEFAULT false,
        support_tags TEXT[] NOT NULL DEFAULT '{}',
        keyword_tags TEXT[] NOT NULL DEFAULT '{}',
        application_urls TEXT[] NOT NULL DEFAULT '{}',
        applicable_run_ids TEXT[] NOT NULL DEFAULT '{}',
        fetched_at TIMESTAMPTZ,
        checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_error TEXT
      );
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CONCURRENCY = 2;
const ROUND_GAP_MS = 400;
const FETCH_TIMEOUT_MS = 20_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPage(courseCode: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(msfCourseUrl(courseCode), {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`MySkillsFuture returned ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export interface MsfRefreshOptions {
  /** Re-check listings older than this (default 20 h). */
  maxAgeHours?: number;
  /** Stop starting new fetches after this long (default 4 min). */
  timeBudgetMs?: number;
  /** Only these course codes (testing / one-off). */
  courseCodes?: string[];
  dryRun?: boolean;
}

export interface MsfRefreshResult {
  checked: number;
  found: number;
  notFound: number;
  errors: Array<{ course_code: string; message: string }>;
  remaining: number;
  stoppedEarly: boolean;
  dryRun: boolean;
  sample?: Array<{ course_code: string; found: boolean; support_tags: string[]; keyword_tags: string[]; applicable_runs: number }>;
}

export async function refreshMsfListings(options: MsfRefreshOptions = {}): Promise<MsfRefreshResult> {
  await ensureMsfListingTable();
  const maxAgeHours = options.maxAgeHours ?? 20;
  const deadline = Date.now() + (options.timeBudgetMs ?? 4 * 60_000);
  const dryRun = !!options.dryRun;

  const due = await pool.query<{ id: string; code: string }>(
    `SELECT c.id, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS code
       FROM course c
       LEFT JOIN course_msf_listing l ON l.course_id = c.id
      WHERE c.course_type::text IN ('WSQ', 'CASL', 'IBF')
        AND COALESCE(NULLIF(c.new_course_code, ''), c.course_code) LIKE 'TGS-%'
        AND ($1::text[] IS NULL OR COALESCE(NULLIF(c.new_course_code, ''), c.course_code) = ANY($1::text[]))
        AND ($1::text[] IS NOT NULL OR l.checked_at IS NULL OR l.checked_at < NOW() - make_interval(hours => $2::int))
      ORDER BY l.checked_at NULLS FIRST, c.id`,
    [options.courseCodes?.length ? options.courseCodes : null, maxAgeHours],
  );

  const result: MsfRefreshResult = { checked: 0, found: 0, notFound: 0, errors: [], remaining: 0, stoppedEarly: false, dryRun };
  if (dryRun) result.sample = [];

  const rows = due.rows;
  let index = 0;
  for (; index < rows.length; index += CONCURRENCY) {
    if (Date.now() >= deadline) { result.stoppedEarly = true; break; }
    await Promise.all(rows.slice(index, index + CONCURRENCY).map(async ({ id, code }) => {
      result.checked++;
      try {
        const listing = parseMsfCoursePage(await fetchPage(code), code);
        if (listing.found) result.found++; else result.notFound++;
        if (dryRun) {
          if (result.sample!.length < 20) {
            result.sample!.push({ course_code: code, found: listing.found, support_tags: listing.supportTags, keyword_tags: listing.keywordTags, applicable_runs: listing.applicableRunIds.length });
          }
          return;
        }
        await pool.query(
          `INSERT INTO course_msf_listing
             (course_id, course_code, found, support_tags, keyword_tags, application_urls, applicable_run_ids, fetched_at, checked_at, last_error)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW(), NULL)
           ON CONFLICT (course_id) DO UPDATE SET
             course_code = EXCLUDED.course_code, found = EXCLUDED.found,
             support_tags = EXCLUDED.support_tags, keyword_tags = EXCLUDED.keyword_tags,
             application_urls = EXCLUDED.application_urls, applicable_run_ids = EXCLUDED.applicable_run_ids,
             fetched_at = NOW(), checked_at = NOW(), last_error = NULL`,
          [id, code, listing.found, listing.supportTags, listing.keywordTags, listing.applicationUrls, listing.applicableRunIds],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.errors.push({ course_code: code, message });
        if (dryRun) return;
        // Keep the last good listing; only note the failure.
        await pool.query(
          `INSERT INTO course_msf_listing (course_id, course_code, checked_at, last_error)
           VALUES ($1, $2, NOW(), $3)
           ON CONFLICT (course_id) DO UPDATE SET checked_at = NOW(), last_error = EXCLUDED.last_error`,
          [id, code, message.slice(0, 500)],
        );
      }
    }));
    if (index + CONCURRENCY < rows.length) await sleep(ROUND_GAP_MS);
  }
  result.remaining = Math.max(rows.length - index, 0);
  result.errors = result.errors.slice(0, 20);
  return result;
}
