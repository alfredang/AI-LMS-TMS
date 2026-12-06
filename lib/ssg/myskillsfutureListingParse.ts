/**
 * Parses a public MySkillsFuture course page
 * (https://courses.myskillsfuture.gov.sg/courses/<TGS code>) into the funding
 * facts SSG publishes for the course. DB-free so it can be unit-tested.
 *
 * The page is a Next.js server render: the course data sits in
 * `self.__next_f.push(...)` strings with quotes escaped as `\"`. The course's own
 * fields come before `coursesBySameProvider` (17 other courses by the same
 * provider, each with their own tags), so only that first part is read.
 *
 * - `courseSupport[].courseTaggingDescription`: SSG funding tags (SFC, SFEC, MCES,
 *   ETSS, Course Fee Grant, Absentee Payroll, IBF STS, WSS, LTVP+, WSQ ...).
 * - `courseKeywordTags`: SkillsFuture initiatives and keywords (PSEA,
 *   Free AI Sub, AI Fluent, AI Literate, Workfare_Absentee Payroll ...).
 * - `courseRuns[]`: each run's status; `COURSE_CAN_BE_APPLIED` runs can be applied
 *   for at `/apply/<code>?courseRunId=<id>`, and `courseApplicationUrl` is the
 *   training provider's own registration page for the run.
 */

export const MSF_BASE_URL = 'https://courses.myskillsfuture.gov.sg';

export interface MsfListing {
  /** The page holds this course's data (false: not listed / unknown code). */
  found: boolean;
  supportTags: string[];
  keywordTags: string[];
  applicationUrls: string[];
  /** SSG course run IDs MySkillsFuture accepts applications for. */
  applicableRunIds: string[];
}

export const msfCourseUrl = (courseCode: string) =>
  `${MSF_BASE_URL}/courses/${encodeURIComponent(courseCode)}`;

export const msfApplyUrl = (courseCode: string, courseRunId: string) =>
  `${MSF_BASE_URL}/apply/${encodeURIComponent(courseCode)}?courseRunId=${encodeURIComponent(courseRunId)}`;

const uniq = (values: string[]) => Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));

/** Reads a JSON string array body like `"a","b"` without failing on odd escapes. */
function readStringArray(body: string): string[] {
  try {
    const parsed = JSON.parse(`[${body}]`);
    if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    // fall through to the tolerant reader
  }
  return Array.from(body.matchAll(/"((?:[^"\\]|\\.)*)"/g), (m) => m[1]);
}

export function parseMsfCoursePage(html: string, courseCode: string): MsfListing {
  const text = html.replace(/\\"/g, '"');
  const cut = text.indexOf('"coursesBySameProvider"');
  const own = cut > 0 ? text.slice(0, cut) : text;

  const found = own.includes(`"courseReferenceNumber":"${courseCode}"`);
  if (!found) {
    return { found: false, supportTags: [], keywordTags: [], applicationUrls: [], applicableRunIds: [] };
  }

  const supportMatch = own.match(/"courseSupport":\[(.*?)\](?=,"|\})/s);
  const supportTags = supportMatch
    ? uniq(Array.from(supportMatch[1].matchAll(/"courseTaggingDescription":"([^"]*)"/g), (m) => m[1]))
    : [];

  const keywordMatch = own.match(/"courseKeywordTags":\[([^\]]*)\]/);
  const keywordTags = keywordMatch ? uniq(readStringArray(keywordMatch[1])) : [];

  const applicationUrls = uniq(Array.from(own.matchAll(/"courseApplicationUrl":"([^"]*)"/g), (m) => m[1]));

  const applicableRunIds = uniq(
    Array.from(own.matchAll(/"courseRunStatus":"([A-Z_]+)"[^{}]*?"courseRunId":"(\d+)"/g))
      .filter((m) => m[1] === 'COURSE_CAN_BE_APPLIED')
      .map((m) => m[2]),
  );

  return { found, supportTags, keywordTags, applicationUrls, applicableRunIds };
}

/**
 * The provider's own course page among a listing's application URLs: a page on
 * the given site that is not just its home page. Null when there is none.
 */
export function providerCoursePage(applicationUrls: string[], siteHost = 'tertiarycourses.com.sg'): string | null {
  for (const raw of applicationUrls) {
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/^www\./, '');
      if (host !== siteHost) continue;
      if (url.pathname === '/' || url.pathname === '') continue;
      return url.toString();
    } catch {
      // not a URL
    }
  }
  return null;
}
