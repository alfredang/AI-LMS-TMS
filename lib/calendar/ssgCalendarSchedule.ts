import type { BasicSession } from './basicClassCalendar';

/** Older events placed the tag after the day or funding label. Keep all other wording. */
export function classTitleForMode(summary: string, virtual: boolean): string {
  const prefixes = /^(?:\s*\*|\s*\[virtual\]\s*|\s*(?:Day\s+\d+|WSQ|CASL|IBF)\s*-\s*)+/i;
  const title = summary.replace(prefixes, labels => labels.replace(/\[virtual\]\s*/gi, ''));
  return virtual ? `[VIRTUAL] ${title.trimStart()}` : title;
}

/** Compare content, ignoring only Calendar's presentation prefixes. */
export const calendarCourseTitle = (title: string) => title.normalize('NFKC').trim()
  .replace(/^\[VIRTUAL\]\s*/i, '').replace(/^\*+\s*/, '').replace(/^Day\s+\d+\s*-\s*/i, '')
  .replace(/^\[(?:VIRTUAL|HYBRID|PHYSICAL|EXTERNAL)\]\s*/i, '')
  .replace(/^(?:(?:WSQ|CASL|IBF)\s*-\s*)+/i, '').replace(/^\[(?:VIRTUAL|HYBRID|PHYSICAL|EXTERNAL)\]\s*/i, '')
  .replace(/\s+/g, ' ').trim().toLowerCase();

/** SSG teaching days only; each Calendar day spans its first to last SSG session. */
export function ssgCalendarSessions(raw: unknown, mode: BasicSession['mode'], venue: string): BasicSession[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 1000) throw new Error('ssg_session_schedule_requires_review');
  const days = new Map<string, BasicSession>();
  const dateOf = (value: unknown) => {
    const text = typeof value === 'string' ? value.trim().replace(/-/g, '') : '';
    const day = /^\d{8}$/.test(text) ? `${text.slice(0,4)}-${text.slice(4,6)}-${text.slice(6,8)}` : '';
    if (!day || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) throw new Error('ssg_session_schedule_requires_review');
    return day;
  };
  const timeOf = (value: unknown) => {
    if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(value.trim())) throw new Error('ssg_session_schedule_requires_review');
    return value.trim().slice(0,5);
  };
  for (const row of raw) {
    if (!row || typeof row !== 'object') throw new Error('ssg_session_schedule_requires_review');
    if (row.deleted === true || row.deleted === 'true') continue;
    const date = dateOf(row.startDate), endDate = dateOf(row.endDate || row.startDate);
    const startTime = timeOf(row.startTime), endTime = timeOf(row.endTime);
    if (date !== endDate || endTime <= startTime) throw new Error('ssg_session_schedule_requires_review');
    const previous = days.get(date);
    days.set(date, { key: date, date, startTime: previous && previous.startTime < startTime ? previous.startTime : startTime,
      endTime: previous && previous.endTime > endTime ? previous.endTime : endTime, mode, venue });
  }
  if (!days.size) throw new Error('ssg_session_schedule_requires_review');
  return [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
}
