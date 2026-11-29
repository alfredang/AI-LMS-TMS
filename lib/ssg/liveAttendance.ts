/**
 * SSG's live e-attendance list, merged into the TPG attendance API's answer.
 *
 * The TPG partner API (`GET /courses/runs/{runId}/sessions/attendance`) lags behind the
 * MySkillsFuture e-attendance page by tens of minutes: on 2026-11-29 (run 1491149, session
 * S4) learners who signed in at 13:33 were still missing from it at 14:15, while SSG's own
 * "E-Attendance List" page (myskillsfuture.gov.sg/api/take-attendance/<RA code>) showed all
 * 14. That page reads a public JSON feed (`/api/get-attendance?attendanceCode=<DI code>`)
 * for the session that is running now. It carries names, not NRICs, so each name is matched
 * to the learner's NRIC from the run's own enrolments before it is merged.
 *
 * The live feed only ever describes the current session; it is merged only when its
 * sessionId equals the session asked for. Any failure leaves the TPG answer unchanged.
 *
 * When two sessions are open at once (around a session boundary, e.g. 14:00-16:00 and
 * 16:00-18:00 at 15:57), the page shows a session picker instead of the feed; each choice
 * is `?courseSelection=<n>` and embeds that session's own feed, so every listed choice is read.
 */

import { nameTokens, namesMatch } from '../attendance/linkSsgAttendee';
import { classMemberSql } from '../enrolment/classMembership';

const SSG_SITE = 'https://www.myskillsfuture.gov.sg';
const FEED_URL_RE = /https:\/\/www\.myskillsfuture\.gov\.sg\/api\/get-attendance\?attendanceCode=([A-Za-z0-9]+)&motCode=([A-Za-z0-9]*)&sortBy=/;
const SELECTION_RE = /name="courseSelection"[^>]*value="(\d+)"/g;
const MAX_SELECTIONS = 6;
const FETCH_TIMEOUT_MS = 8000;

export interface LiveAttendee {
  name: string;
  attendeeType: string;
  signedInAt: string | null;
}

export interface LiveSessionAttendance {
  sessionId: string;
  attendees: LiveAttendee[];
}

export interface RosterEntry {
  nric: string;
  name: string;
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** The JSON feed URL embedded in SSG's E-Attendance List page, or null. */
export function parseLiveFeedUrl(html: string): string | null {
  const m = FEED_URL_RE.exec(html || '');
  if (!m) return null;
  return `${SSG_SITE}/api/get-attendance?attendanceCode=${m[1]}&motCode=${m[2]}&sortBy=`;
}

/** Session id and attendees from the feed's JSON body, or null when it is not one. */
export function parseLiveFeed(body: any): LiveSessionAttendance | null {
  const sessionId = String(body?.courseRun?.sessionId || '').trim();
  if (!sessionId || !Array.isArray(body?.attendees)) return null;
  const attendees: LiveAttendee[] = body.attendees
    .map((a: any) => ({
      name: String(a?.name || '').trim(),
      attendeeType: String(a?.attendeeType || '').trim(),
      signedInAt: Number.isFinite(Number(a?.createdDate)) && a?.createdDate
        ? new Date(Number(a.createdDate)).toISOString()
        : null,
    }))
    .filter((a: LiveAttendee) => a.name);
  return { sessionId, attendees };
}

async function getText(fetchImpl: FetchLike, url: string, accept: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers: { Accept: accept }, signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) return null;
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** The `?courseSelection=<n>` values of the session picker SSG shows when sessions overlap. */
export function parseSessionSelections(html: string): string[] {
  const out = new Set<string>();
  for (const m of (html || '').matchAll(SELECTION_RE)) out.add(m[1]);
  return [...out].slice(0, MAX_SELECTIONS);
}

async function feedFromPage(fetchImpl: FetchLike, html: string | null): Promise<LiveSessionAttendance | null> {
  const feedUrl = html ? parseLiveFeedUrl(html) : null;
  if (!feedUrl) return null;
  const json = await getText(fetchImpl, feedUrl, 'application/json');
  return json ? parseLiveFeed(JSON.parse(json)) : null;
}

/**
 * The live attendance of every session open now for this e-attendance code (the run's
 * `digital_attendance_id`, e.g. RA938566): usually one, two around a session boundary.
 * Empty when SSG has none or cannot be reached.
 */
export async function fetchLiveSessionAttendance(
  digitalAttendanceId: string | null | undefined,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<LiveSessionAttendance[]> {
  const code = String(digitalAttendanceId || '').trim();
  if (!/^[A-Za-z0-9]{4,20}$/.test(code)) return [];
  const pageUrl = `${SSG_SITE}/api/take-attendance/${code}`;
  try {
    const html = await getText(fetchImpl, pageUrl, 'text/html');
    if (!html) return [];
    const direct = await feedFromPage(fetchImpl, html);
    if (direct) return [direct];
    const choices = parseSessionSelections(html);
    const feeds = await Promise.all(
      choices.map(n =>
        getText(fetchImpl, `${pageUrl}?courseSelection=${n}`, 'text/html')
          .then(page => feedFromPage(fetchImpl, page))
          .catch(() => null),
      ),
    );
    const seen = new Set<string>();
    return feeds.filter((f): f is LiveSessionAttendance => {
      if (!f || seen.has(f.sessionId)) return false;
      seen.add(f.sessionId);
      return true;
    });
  } catch (err) {
    console.warn('[liveAttendance] SSG live list unavailable:', err instanceof Error ? err.message : err);
    return [];
  }
}

const normName = (v: unknown) => nameTokens(v).join(' ');

/** The roster NRIC for a live attendee's name: exact name first, else one unambiguous namesMatch. */
export function matchRosterNric(name: string, roster: RosterEntry[]): string | null {
  const target = normName(name);
  if (!target) return null;
  const exact = [...new Set(roster.filter(r => r.nric && normName(r.name) === target).map(r => r.nric))];
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = [...new Set(roster.filter(r => r.nric && namesMatch(r.name, name)).map(r => r.nric))];
  return loose.length === 1 ? loose[0] : null;
}

export interface MergeResult {
  records: any[];
  /** Live sign-ins the TPG API did not have yet, matched to a learner's NRIC. */
  added: number;
  /** Live trainee names that match no learner in the run (listed, but with no NRIC). */
  unmatched: string[];
}

/**
 * TPG attendance records for `sessionId` plus the live sign-ins TPG does not have yet.
 * Merged records look like TPG's (status "Confirmed", trainee.id = NRIC) and carry
 * `source: 'ssg-live'`. Trainers and anyone already in the TPG answer are skipped.
 */
export function mergeLiveAttendance(
  tpgRecords: any[],
  liveSessions: LiveSessionAttendance | LiveSessionAttendance[] | null,
  sessionId: string,
  roster: RosterEntry[],
): MergeResult {
  const records = Array.isArray(tpgRecords) ? [...tpgRecords] : [];
  const live = (Array.isArray(liveSessions) ? liveSessions : liveSessions ? [liveSessions] : [])
    .find(l => l.sessionId === sessionId);
  if (!live) return { records, added: 0, unmatched: [] };

  const haveNrics = new Set(
    records.map(r => String(r?.nric || r?.trainee?.id || '').trim().toUpperCase()).filter(Boolean),
  );
  const haveNames = new Set(records.map(r => normName(r?.trainee?.name || r?.name)).filter(Boolean));

  let added = 0;
  const unmatched: string[] = [];
  for (const a of live.attendees) {
    if (/trainer|assessor/i.test(a.attendeeType)) continue;
    const nric = matchRosterNric(a.name, roster);
    if (nric ? haveNrics.has(nric.toUpperCase()) : haveNames.has(normName(a.name))) continue;
    records.push({
      status: 'Confirmed',
      nric: nric || '',
      trainee: { id: nric || '', name: a.name, attendeeType: 'Trainee' },
      signedInAt: a.signedInAt,
      source: 'ssg-live',
    });
    if (nric) {
      haveNrics.add(nric.toUpperCase());
      added++;
    } else {
      haveNames.add(normName(a.name));
      unmatched.push(a.name);
    }
  }
  return { records, added, unmatched };
}

/** Learners in the run (SSG enrolment name + NRIC), by the one class-membership rule. */
export async function loadRunRoster(db: Queryable, courseRunUuid: string): Promise<RosterEntry[]> {
  // Lazy: classMembershipTables pulls in the DB module; the pure helpers above stay importable in tests
  const { ensureClassMembershipTables } = await import('../enrolment/classMembershipTables');
  await ensureClassMembershipTables();
  const { rows } = await db.query(
    `SELECT UPPER(TRIM(COALESCE(NULLIF(e.raw_data->'trainee'->>'id', ''), e.nric))) AS nric,
            COALESCE(NULLIF(e.raw_data->'trainee'->>'fullName', ''), u.full_name) AS name,
            u.full_name AS account_name
       FROM enrollment e
       LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id = $1
        AND ${classMemberSql('e')}`,
    [courseRunUuid],
  );
  const roster: RosterEntry[] = [];
  for (const r of rows) {
    if (!r.nric) continue;
    if (r.name) roster.push({ nric: r.nric, name: r.name });
    if (r.account_name && r.account_name !== r.name) roster.push({ nric: r.nric, name: r.account_name });
  }
  return roster;
}

/** Roster + the open sessions' live lists for a run, ready for mergeLiveAttendance. Null when there is none. */
export async function loadLiveAttendanceForRun(
  db: Queryable,
  courseRunUuid: string,
  digitalAttendanceId: string | null | undefined,
): Promise<{ live: LiveSessionAttendance[]; roster: RosterEntry[] } | null> {
  const live = (await fetchLiveSessionAttendance(digitalAttendanceId)).filter(l => l.attendees.length > 0);
  if (live.length === 0) return null;
  const roster = await loadRunRoster(db, courseRunUuid);
  return { live, roster };
}
