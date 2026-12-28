export interface SessionSlot {
  day: number;
  startTime: string;
  endTime: string;
  modeOfTraining: string;
}

export interface SessionPattern {
  runId: string;
  days: number;
  evening: boolean;
  slots: SessionSlot[];
}

type ReferenceSession = {
  startDate: string; endDate: string; startTime: string; endTime: string; modeOfTraining: string;
};

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/;
const dateKey = (date: string) => String(date || '').replace(/-/g, '');

export function matchesSavedSchedule(expected: ReferenceSession[], saved: ReferenceSession[]) {
  if (!Array.isArray(saved) || saved.length !== expected.length) return false;
  const keys = (rows: ReferenceSession[]) => rows.map(s => [
    dateKey(s.startDate), dateKey(s.endDate || s.startDate), String(s.startTime).replace(/^(\d\d:\d\d):00$/, '$1'),
    String(s.endTime).replace(/^(\d\d:\d\d):00$/, '$1'), s.modeOfTraining,
  ].join('|')).sort();
  const actual = keys(saved);
  return keys(expected).every((key, index) => key === actual[index]);
}

// Copy only the teaching pattern. Never copy IDs, venue or people from a prior class.
export function referencePattern(runId: string, start: string, end: string, sessions: ReferenceSession[]): SessionPattern | null {
  if (!sessions.length || sessions.length > 100) return null;
  const slots: SessionSlot[] = [];
  let day = 0, previous = '';
  for (const s of sessions) {
    const date = dateKey(s.startDate);
    const mode = String(s.modeOfTraining || '').trim();
    if (!/^\d{8}$/.test(date) || dateKey(s.endDate || s.startDate) !== date ||
        !clock.test(s.startTime) || !clock.test(s.endTime) || !['1','2','4','8','9','10'].includes(mode)) return null;
    const startTime = s.startTime.slice(0, 5), endTime = s.endTime.slice(0, 5);
    if (startTime >= endTime || date < previous ||
        (previous === date && startTime < slots[slots.length - 1].endTime)) return null;
    if (['2','4'].includes(mode) && (startTime !== '00:00' || endTime !== '23:59')) return null;
    if (date !== previous) day++;
    previous = date;
    slots.push({ day, startTime, endTime, modeOfTraining: mode });
  }
  if (dateKey(sessions[0].startDate) !== dateKey(start) || previous !== dateKey(end)) return null;
  return { runId, days: day, evening: slots[0].startTime >= '18:00', slots };
}

export function spanDays(start: string, end: string) {
  return start && end && end >= start ? (Date.parse(end) - Date.parse(start)) / 86400000 + 1 : 0;
}

// A two-day course can bridge a weekend. Never guess unconfirmed intermediate dates.
export function teachingDate(day: number, days: number, start: string, end: string) {
  if (day === 1) return start;
  if (day === days) return end;
  if (spanDays(start, end) !== days) return '';
  return new Date(Date.parse(start) + (day - 1) * 86400000).toISOString().slice(0, 10);
}

export function matchesSpan(days: number, start: string, end: string) {
  const span = spanDays(start, end);
  return days > 0 && (!span || (span === 1 ? days === 1 : days >= 2 && days <= span));
}

export function matchingPatterns(patterns: SessionPattern[], start: string, end: string) {
  return patterns.filter(p => matchesSpan(p.days, start, end));
}
