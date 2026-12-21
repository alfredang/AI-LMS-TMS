/**
 * Calendar subscription feed (user rule, 2026-12-16): every class event is created on the
 * Admin Calendar first, then added to other calendars. The Admin Calendar's
 * "Add all to Google Calendar", "Apple or Outlook" and "Copy ICS link" buttons subscribe a
 * calendar app to one signed feed of the Admin Calendar's classes. One way, TMS to the
 * calendar app: nothing is read back (lib/calendar/oneWayCalendarRule.ts).
 *
 * A calendar app fetches the feed with no session, so the link itself is the
 * authentication: `<user id>` + an HMAC of it under a server secret. The feed is served
 * only while that user is still active staff. It carries class facts only (run ID, title,
 * code, dates, mode, venue, trainer, Meet link, status), never learner details.
 *
 * Pure module (no DB import): the signature, the time handling and the ICS text.
 * The same design as the storefront calendar's feed (ai-mms ClassCalendar::ics).
 */
import { createHmac, timingSafeEqual } from 'crypto';

export type CalendarFeedMode = 'admin';
export const CALENDAR_FEED_MODES: readonly CalendarFeedMode[] = ['admin'];

/** Roles that may hold a feed of each kind. */
export const CALENDAR_FEED_ROLES: Record<CalendarFeedMode, string[]> = {
  admin: ['admin', 'trainingProvider', 'developer'],
};

/** How far the feed reaches around today. */
export const CALENDAR_FEED_DAYS_BACK = 90;
export const CALENDAR_FEED_DAYS_AHEAD = 335;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function feedSignature(key: string, userId: string, mode: CalendarFeedMode): string {
  return createHmac('sha256', key).update(`class-calendar-feed.${userId.toLowerCase()}.${mode}`).digest('base64url');
}

/** True when `sig` is the signature of this user's feed. */
export function feedSignatureValid(key: string, userId: unknown, mode: unknown, sig: unknown): boolean {
  if (!key || typeof userId !== 'string' || !UUID_RE.test(userId)) return false;
  if (!CALENDAR_FEED_MODES.includes(mode as CalendarFeedMode) || typeof sig !== 'string') return false;
  const want = Buffer.from(feedSignature(key, userId, mode as CalendarFeedMode));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The feed's path on this site (the caller adds the origin). */
export function feedPath(key: string, userId: string, mode: CalendarFeedMode): string {
  return `/api/public/calendar-feed?u=${encodeURIComponent(userId)}&m=${mode}&k=${feedSignature(key, userId, mode)}`;
}

/** "9:15 AM" / "09:15" / "09:15:00" → "09:15"; anything else → "". */
export function feedTime(t?: string | null): string {
  const m = String(t ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i);
  if (!m) return '';
  let h = parseInt(m[1], 10);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h > 23 ? '' : `${String(h).padStart(2, '0')}:${m[2]}`;
}

export interface FeedClassDay {
  runUuid: string;
  runId: string;
  title: string;
  courseCode: string;
  /** YYYY-MM-DD, Singapore date. */
  date: string;
  /** Inclusive end of a provisional booking's all-day span. */
  endDate?: string;
  provisionalBooking?: boolean;
  /** Singapore wall-clock times, any format feedTime reads; '' = all-day. */
  startTime: string;
  endTime: string;
  dayNumber: number;
  totalDays: number;
  status: 'Confirmed' | 'Pending' | 'Cancelled';
  mode: string;
  venue: string;
  trainer: string;
  meetLink: string;
}

const esc = (t: string) => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\n|\r/g, '\\n');
const compact = (isoDate: string) => isoDate.replace(/-/g, '');
const pad = (n: number) => String(n).padStart(2, '0');

/** A Singapore date + time (UTC+8, no daylight saving) as an ICS UTC timestamp. */
function sgtToUtcStamp(isoDate: string, hhmm: string, addMinutes = 0): string {
  const [y, mo, d] = isoDate.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  return icsStamp(new Date(Date.UTC(y, mo - 1, d, h - 8, mi + addMinutes)));
}

function icsStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function nextDayCompact(isoDate: string): string {
  const [y, mo, d] = isoDate.split('-').map(Number);
  const n = new Date(Date.UTC(y, mo - 1, d + 1));
  return `${n.getUTCFullYear()}${pad(n.getUTCMonth() + 1)}${pad(n.getUTCDate())}`;
}

const ICS_STATUS: Record<FeedClassDay['status'], string> = { Confirmed: 'CONFIRMED', Pending: 'TENTATIVE', Cancelled: 'CANCELLED' };

/** RFC 5545: lines of at most 75 octets, never cut inside a UTF-8 character. */
function fold(line: string): string {
  let buf = Buffer.from(line, 'utf8');
  let out = '';
  while (buf.length > 73) {
    let cut = 73;
    while (cut > 0 && (buf[cut] & 0xc0) === 0x80) cut--;
    out += `${buf.subarray(0, cut).toString('utf8')}\r\n `;
    buf = buf.subarray(cut);
  }
  return `${out}${buf.toString('utf8')}\r\n`;
}

/** The feed as iCalendar text: one event per class day. */
export function buildClassCalendarIcs(input: { calendarName: string; host: string; days: FeedClassDay[]; now?: Date }): string {
  const stamp = icsStamp(input.now || new Date());
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TMS//Class Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(input.calendarName)}`, 'X-WR-TIMEZONE:Asia/Singapore',
  ];
  for (const d of input.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) continue;
    const from = feedTime(d.startTime);
    const to = feedTime(d.endTime);
    lines.push('BEGIN:VEVENT', `UID:class-${d.runUuid}-${compact(d.date)}@${input.host}`, `DTSTAMP:${stamp}`);
    if (from) {
      lines.push(`DTSTART:${sgtToUtcStamp(d.date, from)}`);
      lines.push(`DTEND:${to && to > from ? sgtToUtcStamp(d.date, to) : sgtToUtcStamp(d.date, from, 60)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compact(d.date)}`, `DTEND;VALUE=DATE:${nextDayCompact(d.endDate || d.date)}`);
    }
    const suffix = d.provisionalBooking ? ' (provisional booking)' : d.totalDays > 1 ? ` (Day ${d.dayNumber}/${d.totalDays})` : '';
    lines.push(`SUMMARY:${esc(`${d.runId} ${d.title}${suffix}`.trim())}`);
    if (d.venue) lines.push(`LOCATION:${esc(d.venue)}`);
    const desc = [`Course run ID: ${d.runId}`, `Course code: ${d.courseCode}`, `Mode: ${d.mode}`, `Status: ${d.status}`,
      `Trainer: ${d.trainer || 'No trainer assigned'}`];
    if (d.meetLink) desc.push(`Google Meet: ${d.meetLink}`);
    lines.push(`DESCRIPTION:${esc(desc.join('\n'))}`, `STATUS:${ICS_STATUS[d.status]}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('');
}
