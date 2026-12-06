import pool from '../db';
import { sgtToday } from '../wsqScheduleSync';
import { createSSGCourseAPI } from './api/course-api';
import { getSSGCredentialsService } from './services/credentials-service';
import {
  activeSupportTags,
  MSF_INITIATIVE_TAGS,
  msfProviderAlias,
  msfSearchUrl,
  parseMsfSearchPage,
  ymdNumber,
} from './myskillsfutureListingParse';

/**
 * Cached funding facts per WSQ / CASL / IBF course for Browse Courses
 * (table `course_msf_listing`, one row per course):
 *
 * - `support_tags` + `ssg_checked_at`: SSG funding tags in force (SFC, SFEC,
 *   MCES, Course Fee Grant, IBF STS ...) from the SSG course API. The daily
 *   course availability sync saves them with every course it reads
 *   (lib/ssg/courseAvailability.ts); `backfillSsgSupportTags` fills courses it
 *   has not reached.
 * - `keyword_tags` + `initiative_checked_at`: SkillsFuture initiative tags
 *   (PSEA, Free AI Sub) from MySkillsFuture search, refreshed weekly.
 *   MySkillsFuture refuses the production server's IP (HTTP 403), so a refused
 *   page is fetched through Firecrawl (`FIRECRAWL_API_KEY`).
 *
 * Job `sync_myskillsfuture_listings` runs both. A failed read never wipes the
 * last good tags.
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
      ALTER TABLE course_msf_listing ADD COLUMN IF NOT EXISTS ssg_checked_at TIMESTAMPTZ;
      ALTER TABLE course_msf_listing ADD COLUMN IF NOT EXISTS initiative_checked_at TIMESTAMPTZ;
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

/** Saves a course's SSG funding tags in force, read from the SSG course API `supports` list. */
export async function saveSsgSupportTags(courseId: string, courseCode: string, supports: unknown): Promise<string[]> {
  await ensureMsfListingTable();
  const tags = activeSupportTags(supports, ymdNumber(sgtToday()));
  await pool.query(
    `INSERT INTO course_msf_listing (course_id, course_code, support_tags, ssg_checked_at, checked_at)
     VALUES ($1, $2, $3, NOW(), NOW())
     ON CONFLICT (course_id) DO UPDATE SET
       course_code = EXCLUDED.course_code, support_tags = EXCLUDED.support_tags,
       ssg_checked_at = NOW(), last_error = NULL`,
    [courseId, courseCode, tags],
  );
  return tags;
}

const CURRENT_CODE = `COALESCE(NULLIF(c.new_course_code, ''), c.course_code)`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface SsgBackfillResult {
  checked: number;
  saved: number;
  errors: Array<{ course_code: string; message: string }>;
  remaining: number;
}

/** Reads SSG funding tags for courses without them (or older than `maxAgeDays`). */
export async function backfillSsgSupportTags(options: { maxAgeDays?: number; timeBudgetMs?: number; dryRun?: boolean } = {}): Promise<SsgBackfillResult> {
  await ensureMsfListingTable();
  const deadline = Date.now() + (options.timeBudgetMs ?? 4 * 60_000);
  const due = await pool.query<{ id: string; code: string }>(
    `SELECT c.id, ${CURRENT_CODE} AS code
       FROM course c
       LEFT JOIN course_msf_listing l ON l.course_id = c.id
      WHERE c.course_type::text IN ('WSQ', 'CASL', 'IBF')
        AND ${CURRENT_CODE} LIKE 'TGS-%'
        AND (l.ssg_checked_at IS NULL OR l.ssg_checked_at < NOW() - make_interval(days => $1::int))
      ORDER BY l.ssg_checked_at NULLS FIRST, c.id`,
    [options.maxAgeDays ?? 7],
  );
  const result: SsgBackfillResult = { checked: 0, saved: 0, errors: [], remaining: 0 };
  if (!due.rows.length) return result;

  const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, undefined);
  if (!credentials) throw new Error('SSG credentials not configured');
  const api = createSSGCourseAPI(credentials.ssgApiBaseUrl || 'https://api.ssg-wsg.sg', credentials);

  let index = 0;
  for (; index < due.rows.length; index++) {
    if (Date.now() >= deadline) break;
    const { id, code } = due.rows[index];
    result.checked++;
    try {
      const r: any = await api.searchCourseRunsByCode(code, { page: 0, pageSize: 1, includeExpired: true, uen: credentials.uen });
      if (r.error?.code || r.error?.message || (r.status && r.status !== 200)) {
        throw new Error(r.error?.message || `SSG returned status ${r.status}`);
      }
      const payload = r.data?.data ?? r.data ?? {};
      const course = payload.course ?? payload;
      if (!options.dryRun) await saveSsgSupportTags(id, code, course?.supports ?? payload?.supports ?? []);
      result.saved++;
    } catch (error) {
      result.errors.push({ course_code: code, message: error instanceof Error ? error.message : String(error) });
    }
    await sleep(300);
  }
  result.remaining = due.rows.length - index;
  result.errors = result.errors.slice(0, 20);
  return result;
}

// ── MySkillsFuture initiative tags (PSEA, Free AI Sub) ───────────────────────

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 30_000;

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchViaFirecrawl(url: string, apiKey: string): Promise<string> {
  const res = await fetchWithTimeout('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, formats: ['rawHtml'], onlyMainContent: false, maxAge: 0 }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body?.success) throw new Error(`Firecrawl ${res.status}: ${String(body?.error || 'scrape failed').slice(0, 200)}`);
  const html = body?.data?.rawHtml ?? body?.data?.html;
  if (typeof html !== 'string' || !html) throw new Error('Firecrawl returned no HTML');
  return html;
}

/** Fetches a MySkillsFuture page directly; when refused (production IP), through Firecrawl. */
export async function fetchMsfHtml(url: string): Promise<{ html: string; via: 'direct' | 'firecrawl' }> {
  let directError = '';
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } });
    if (res.ok) return { html: await res.text(), via: 'direct' };
    directError = `MySkillsFuture returned ${res.status}`;
  } catch (error) {
    directError = error instanceof Error ? error.message : String(error);
  }
  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) throw new Error(`${directError}; FIRECRAWL_API_KEY is not set, so the page cannot be fetched through Firecrawl`);
  return { html: await fetchViaFirecrawl(url, apiKey), via: 'firecrawl' };
}

/** Every course code MySkillsFuture lists for the provider with this tag (null tag = all). */
async function searchAllPages(providerAlias: string, tag: string | null, fetchCount: { n: number; firecrawl: number }): Promise<{ matches: number; codes: Set<string> }> {
  const codes = new Set<string>();
  let matches = 0;
  for (let page = 1; page <= 80; page++) {
    const { html, via } = await fetchMsfHtml(msfSearchUrl(providerAlias, tag, page));
    fetchCount.n++;
    if (via === 'firecrawl') fetchCount.firecrawl++;
    const parsed = parseMsfSearchPage(html);
    if (parsed.matches === null) throw new Error(`MySkillsFuture search page ${page} for "${tag ?? 'all'}" has no result list`);
    matches = parsed.matches;
    const before = codes.size;
    parsed.courseCodes.forEach((c) => codes.add(c));
    if (!tag) break; // the unfiltered search only proves the provider name matches
    if (codes.size >= matches || codes.size === before) break;
    await sleep(500);
  }
  if (tag && codes.size < matches) throw new Error(`MySkillsFuture "${tag}": read ${codes.size} of ${matches} courses`);
  return { matches, codes };
}

export interface InitiativeRefreshResult {
  status: 'refreshed' | 'skipped_fresh' | 'dry_run';
  providerAlias?: string;
  providerMatches?: number;
  tags?: Record<string, number>;
  coursesUpdated?: number;
  pagesFetched?: number;
  viaFirecrawl?: number;
}

/**
 * Refreshes PSEA / Free AI Sub on every WSQ / CASL / IBF course from
 * MySkillsFuture search. Skipped when refreshed within `maxAgeDays` (default 7)
 * unless `force`. All tags must be read in full before anything is written.
 */
export async function refreshInitiativeTags(options: { maxAgeDays?: number; force?: boolean; dryRun?: boolean } = {}): Promise<InitiativeRefreshResult> {
  await ensureMsfListingTable();
  if (!options.force) {
    const last = await pool.query<{ fresh: boolean }>(
      `SELECT COALESCE(max(initiative_checked_at) > NOW() - make_interval(days => $1::int), false) AS fresh FROM course_msf_listing`,
      [options.maxAgeDays ?? 7],
    );
    if (last.rows[0]?.fresh) return { status: 'skipped_fresh' };
  }

  const provider = await pool.query<{ company_name: string | null }>('SELECT company_name FROM training_provider LIMIT 1');
  const providerAlias = (process.env.MSF_PROVIDER_NAME || '').trim() || msfProviderAlias(provider.rows[0]?.company_name || '');
  if (!providerAlias) throw new Error('No training provider name: set it in Company Settings or MSF_PROVIDER_NAME');

  const fetchCount = { n: 0, firecrawl: 0 };
  const all = await searchAllPages(providerAlias, null, fetchCount);
  if (!all.matches) {
    throw new Error(`MySkillsFuture lists no courses for "${providerAlias}". Set MSF_PROVIDER_NAME to the provider name exactly as MySkillsFuture shows it.`);
  }

  const byCode = new Map<string, string[]>();
  const tagCounts: Record<string, number> = {};
  for (const tag of MSF_INITIATIVE_TAGS) {
    const { codes } = await searchAllPages(providerAlias, tag, fetchCount);
    tagCounts[tag] = codes.size;
    codes.forEach((code) => byCode.set(code, [...(byCode.get(code) || []), tag]));
  }

  const result: InitiativeRefreshResult = {
    status: options.dryRun ? 'dry_run' : 'refreshed',
    providerAlias,
    providerMatches: all.matches,
    tags: tagCounts,
    pagesFetched: fetchCount.n,
    viaFirecrawl: fetchCount.firecrawl,
  };
  if (options.dryRun) return result;

  const courses = await pool.query<{ id: string; code: string }>(
    `SELECT c.id, ${CURRENT_CODE} AS code FROM course c
      WHERE c.course_type::text IN ('WSQ', 'CASL', 'IBF') AND ${CURRENT_CODE} LIKE 'TGS-%'`,
  );
  for (const { id, code } of courses.rows) {
    await pool.query(
      `INSERT INTO course_msf_listing (course_id, course_code, keyword_tags, initiative_checked_at, checked_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (course_id) DO UPDATE SET
         course_code = EXCLUDED.course_code, keyword_tags = EXCLUDED.keyword_tags, initiative_checked_at = NOW()`,
      [id, code, byCode.get(code) || []],
    );
  }
  result.coursesUpdated = courses.rows.length;
  return result;
}

export interface FundingSyncResult {
  ssg: SsgBackfillResult | { error: string };
  initiatives: InitiativeRefreshResult | { error: string };
}

/** Job `sync_myskillsfuture_listings`: SSG tag backfill, then the weekly initiative refresh. */
export async function runFundingTagSync(options: { timeBudgetMs?: number; forceInitiatives?: boolean; dryRun?: boolean } = {}): Promise<FundingSyncResult> {
  let ssg: FundingSyncResult['ssg'];
  try {
    ssg = await backfillSsgSupportTags({ timeBudgetMs: options.timeBudgetMs, dryRun: options.dryRun });
  } catch (error) {
    ssg = { error: error instanceof Error ? error.message : String(error) };
  }
  let initiatives: FundingSyncResult['initiatives'];
  try {
    initiatives = await refreshInitiativeTags({ force: options.forceInitiatives, dryRun: options.dryRun });
  } catch (error) {
    initiatives = { error: error instanceof Error ? error.message : String(error) };
  }
  return { ssg, initiatives };
}
