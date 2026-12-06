/**
 * Course funding facts for Browse Courses, DB-free so they can be unit-tested.
 *
 * - SSG funding tags (SFC, SFEC, MCES, Course Fee Grant, ETSS, IBF STS ...)
 *   come from the SSG course API (`/courses/courseRuns/reference`):
 *   `course.supports[].period.{taggingCode, taggingDescription, from, to}`.
 * - SkillsFuture initiative tags (PSEA, Free AI Sub) are not SSG funding tags;
 *   they exist only on MySkillsFuture. Its search page
 *   (https://courses.myskillsfuture.gov.sg/search?TP_ALIAS_Suggest=<provider>&Tags_text_SFInitiatives=<tag>)
 *   lists the provider's courses carrying a tag, 6 per page, as a Next.js
 *   server render with quotes escaped as `\"`.
 */

export const MSF_BASE_URL = 'https://courses.myskillsfuture.gov.sg';

/** SkillsFuture initiative tags read from MySkillsFuture search. */
export const MSF_INITIATIVE_TAGS = ['PSEA', 'Free AI Sub'] as const;

export const msfCourseUrl = (courseCode: string) =>
  `${MSF_BASE_URL}/courses/${encodeURIComponent(courseCode)}`;

export const msfApplyUrl = (courseCode: string, courseRunId: string) =>
  `${MSF_BASE_URL}/apply/${encodeURIComponent(courseCode)}?courseRunId=${encodeURIComponent(courseRunId)}`;

/** Search URL for one initiative tag, 1-based page; includes courses with no upcoming run. */
export const msfSearchUrl = (providerAlias: string, tag: string | null, page = 1) => {
  const params = [`page=${page}`, `TP_ALIAS_Suggest=${encodeURIComponent(providerAlias)}`];
  if (tag) params.push(`Tags_text_SFInitiatives=${encodeURIComponent(tag)}`);
  params.push('hasUpcomingCourseRun=false');
  return `${MSF_BASE_URL}/search?${params.join('&')}`;
};

/**
 * MySkillsFuture lists a provider by its registered (ACRA) name in capitals,
 * e.g. "TERTIARY INFOTECH ACADEMY PTE. LTD."; the TMS often stores
 * "Tertiary Infotech Academy Pte Ltd". Normalise the company suffixes.
 */
export function msfProviderAlias(companyName: string): string {
  return companyName
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .replace(/\bPTE\.?\s+LTD\.?$/, 'PTE. LTD.')
    .replace(/\bPRIVATE\s+LIMITED$/, 'PRIVATE LIMITED')
    .replace(/\bLTD\.?$/, 'LTD.');
}

export interface MsfSearchPage {
  /** Total courses matching the search; null when the page holds no search result. */
  matches: number | null;
  courseCodes: string[];
}

export function parseMsfSearchPage(html: string): MsfSearchPage {
  const text = html.replace(/\\"/g, '"');
  const response = text.indexOf('"response":{"matches":');
  if (response < 0) return { matches: null, courseCodes: [] };
  const m = text.slice(response).match(/^"response":\{"matches":(\d+)/);
  const matches = m ? Number(m[1]) : null;
  // Only the search result list: it ends where the next top-level key starts.
  const listStart = text.indexOf('"courses":[', response);
  const scope = listStart > 0 ? text.slice(listStart) : '';
  const courseCodes = Array.from(new Set(Array.from(scope.matchAll(/"courseRefNo":"(TGS-\d+)"/g), (x) => x[1])));
  return { matches, courseCodes };
}

/**
 * The SSG funding tags in force on `today` (YYYYMMDD number) from the SSG course
 * API's `supports` list. A tag without a period is taken as in force.
 */
export function activeSupportTags(supports: unknown, today: number): string[] {
  if (!Array.isArray(supports)) return [];
  const tags = new Set<string>();
  for (const s of supports as Array<any>) {
    const period = s?.period ?? {};
    const label = String(period.taggingDescription ?? s?.taggingDescription ?? '').trim();
    if (!label) continue;
    const from = Number(period.from) || 0;
    const to = Number(period.to) || 0;
    if (from && from > today) continue;
    if (to && to < today) continue;
    tags.add(label);
  }
  return Array.from(tags);
}

/** "YYYY-MM-DD" → 20261206. */
export const ymdNumber = (ymd: string) => Number(ymd.slice(0, 10).replace(/-/g, ''));
