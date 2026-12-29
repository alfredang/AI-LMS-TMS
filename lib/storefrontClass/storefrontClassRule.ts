/**
 * Non-WSQ (C-code) classes of the storefront on the LMS Admin Calendar (user request, 2026-12-28:
 * "for non-wsq courses, all the registrations are always added to the LMS admin calendar first,
 * then the LMS admin calendar will add to Google Calendar, also all edit/delete must start from
 * the LMS admin calendar").
 *
 *   - The storefront (ai-mms, Singapore) forms the class, keeps its roster, trainer invitations,
 *     class emails, attendance and certificates, and sends a full copy of the class here the moment
 *     it changes (POST /api/external/storefront-class).
 *   - This LMS shows the class on the Admin Calendar and is the only writer of its Google events.
 *   - Staff edit or delete the class on the Admin Calendar; the storefront applies the change to its
 *     own record and answers with the class as it now is, which is saved and written to Google.
 *
 * These classes live in `storefront_class`, never in `course_run`: TPGateway, the trainer
 * invitations, class emails and payroll of the funded classes cannot reach them.
 *
 * Pure module (no DB, no Google, safe in the browser). The Google events: ./storefrontEventRule.ts.
 */

/** Twin of database/migrations/storefront_class.sql (tests/storefront-class-rule.test.ts compares them). */
export const STOREFRONT_CLASS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS storefront_class (
  site TEXT NOT NULL,
  run_id BIGINT NOT NULL,
  class_id TEXT NOT NULL,
  course_code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  snapshot JSONB NOT NULL,
  version BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  event_ids JSONB NOT NULL DEFAULT '{}'::jsonb,
  guests JSONB NOT NULL DEFAULT '[]'::jsonb,
  meet_link TEXT,
  meet_setup TEXT,
  calendar_ok BOOLEAN,
  calendar_note TEXT,
  calendar_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (site, run_id)
);
CREATE INDEX IF NOT EXISTS idx_storefront_class_dates ON storefront_class (start_date, end_date) WHERE status = 'active';
`;

export const STOREFRONT_TZ = 'Asia/Singapore';

export type StorefrontMode = 1 | 2 | 3;
export const STOREFRONT_MODE_LABEL: Record<StorefrontMode, string> = { 1: 'Physical', 2: 'Virtual', 3: 'Hybrid' };

export interface StorefrontClass {
  site: string;
  runId: number;
  /** The storefront's class number, C######. */
  classId: string;
  courseCode: string;
  courseTitle: string;
  /** Every class day, YYYY-MM-DD, in order. */
  days: string[];
  startTime: string; // HH:MM, '' when the class has no times
  endTime: string;
  mode: StorefrontMode;
  /** The address written on the event; `venueText` is what staff typed on the class ('' = the academy address). */
  venue: string;
  venueText: string;
  /** `guest` false = the trainer is the calendar's own mailbox, never invited to its own event. */
  trainer: { name: string; email: string; guest: boolean } | null;
  confirmed: boolean;
  cancelled: boolean;
  learners: { name: string; email: string }[];
  /** People the storefront knows have left the class. */
  departed: string[];
  meetLink: string;
  loginUrl: string;
  adminUrl: string;
  eventIds: Record<string, string>;
  /** Milliseconds at which the storefront read the class: an older copy never replaces a newer one. */
  version: number;
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max = 500): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const email = (v: unknown): string => { const e = text(v, 254).toLowerCase(); return EMAIL.test(e) ? e : ''; };
const time = (v: unknown): string => { const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(text(v, 8)); return m ? `${m[1]}:${m[2]}` : ''; };
const httpUrl = (v: unknown): string => { const u = text(v); return /^https?:\/\/[^\s<>"']+$/i.test(u) ? u : ''; };
export const isClassDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; // 2026-02-30 is refused
};

function eventMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [day, id] of Object.entries(raw as Record<string, unknown>)) {
    const eventId = text(id, 1024);
    if (DAY.test(day) && eventId) out[day] = eventId;
  }
  return out;
}

/** The class number and run the storefront names, checked. */
export function parseStorefrontKey(raw: any): { site: string; runId: number; classId: string } | null {
  const site = text(raw?.site, 10).toLowerCase();
  const runId = Number(raw?.runId);
  const classId = text(raw?.classId, 20).toUpperCase();
  return /^[a-z]{2}$/.test(site) && Number.isSafeInteger(runId) && runId > 0 && /^C\d{6,}$/.test(classId) ? { site, runId, classId } : null;
}

/** The class as the storefront sent it, or what is wrong with it. Only a non-WSQ (C + digit) class is taken. */
export function parseStorefrontClass(raw: any): { value: StorefrontClass | null; errors: string[] } {
  const errors: string[] = [];
  const key = parseStorefrontKey(raw);
  if (!key) errors.push('site, runId and classId (C######) are required');
  const courseCode = text(raw?.courseCode, 40).toUpperCase();
  if (!/^C\d/.test(courseCode)) errors.push('courseCode must be a non-WSQ (C) code');
  const courseTitle = text(raw?.courseTitle, 300);
  if (!courseTitle) errors.push('courseTitle is required');
  const days = Array.isArray(raw?.days) ? [...new Set(raw.days as unknown[])].sort() : [];
  if (!days.length || days.length > 60 || !days.every(isClassDay)) errors.push('days must be 1 to 60 dates (YYYY-MM-DD)');
  const startTime = time(raw?.startTime), endTime = time(raw?.endTime);
  const timed = !!startTime && !!endTime && startTime < endTime;
  const version = Number(raw?.version);
  if (!Number.isSafeInteger(version) || version <= 0) errors.push('version is required');
  if (errors.length || !key) return { value: null, errors };
  const mode = ([1, 2, 3].includes(Number(raw.mode)) ? Number(raw.mode) : 1) as StorefrontMode;
  const trainerName = text(raw.trainer?.name, 200), trainerEmail = email(raw.trainer?.email);
  return {
    errors,
    value: {
      ...key, courseCode, courseTitle, days: days as string[],
      startTime: timed ? startTime : '', endTime: timed ? endTime : '', mode,
      venue: text(raw.venue), venueText: text(raw.venueText),
      trainer: trainerName || trainerEmail ? { name: trainerName || trainerEmail, email: trainerEmail, guest: !!trainerEmail && raw.trainer?.guest !== false } : null,
      confirmed: raw.confirmed === true, cancelled: raw.cancelled === true,
      learners: (Array.isArray(raw.learners) ? raw.learners : []).slice(0, 500)
        .map((l: any) => ({ name: text(l?.name, 200), email: email(l?.email) })).filter((l: any) => l.name || l.email),
      departed: (Array.isArray(raw.departed) ? raw.departed : []).map(email).filter(Boolean),
      meetLink: httpUrl(raw.meetLink), loginUrl: httpUrl(raw.loginUrl), adminUrl: httpUrl(raw.adminUrl),
      eventIds: eventMap(raw.eventIds), version,
    },
  };
}

/** SGT "today", YYYY-MM-DD. */
export const sgtToday = (now = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: STOREFRONT_TZ }).format(now);
export const classHasEnded = (c: Pick<StorefrontClass, 'days'>, today = sgtToday()): boolean => c.days[c.days.length - 1] < today;

/** Everyone who belongs on the events: the learners and, when there is one, the trainer. */
export function storefrontGuests(c: StorefrontClass): string[] {
  const learners = c.learners.map((l) => l.email).filter(Boolean);
  return [...new Set([...learners, ...(c.learners.length && c.trainer?.guest ? [c.trainer.email] : [])])].sort();
}

/** `write` = the class has events; `remove` = nobody is in it any more; `leave` = its events stay as they are. */
export function storefrontCalendarAction(c: StorefrontClass, today = sgtToday()): 'write' | 'remove' | 'leave' {
  if (c.cancelled) return 'leave';
  if (!c.learners.length) return classHasEnded(c, today) ? 'leave' : 'remove';
  return classHasEnded(c, today) && !c.confirmed ? 'leave' : 'write';
}

/**
 * Which event serves which class day. A day keeps its own event; an event whose day the class no
 * longer has moves to a day without one (its guests and replies stay); what is left over goes.
 */
export function planDayEvents(days: string[], known: Record<string, string>): { byDay: Record<string, string | null>; drop: string[] } {
  const spare = Object.keys(known).sort().filter((d) => !days.includes(d)).map((d) => known[d]);
  const byDay: Record<string, string | null> = {};
  for (const day of days) byDay[day] = known[day] || spare.shift() || null;
  return { byDay, drop: spare };
}

/** A change staff make on the Admin Calendar. */
export interface StorefrontClassEdit {
  action: 'update' | 'remove_learner' | 'remove_class';
  days?: string[];
  startTime?: string;
  endTime?: string;
  mode?: StorefrontMode;
  venue?: string;
  learnerEmail?: string;
  /** Delete only: also take this date off the course page, so nobody can register for it. */
  removeDate?: boolean;
}

export function parseStorefrontEdit(raw: any): { value: StorefrontClassEdit | null; error: string | null } {
  const fail = (error: string) => ({ value: null, error });
  if (raw?.action === 'remove_class') return { value: { action: 'remove_class', removeDate: raw.removeDate !== false }, error: null };
  if (raw?.action === 'remove_learner') {
    const e = email(raw.learnerEmail);
    return e ? { value: { action: 'remove_learner', learnerEmail: e }, error: null } : fail('Choose the learner to remove');
  }
  if (raw?.action !== 'update') return fail('Unknown action');
  const edit: StorefrontClassEdit = { action: 'update' };
  if (raw.days !== undefined) {
    const days = Array.isArray(raw.days) ? [...raw.days] : [];
    if (!days.length || !days.every(isClassDay)) return fail('Enter every class date');
    if (new Set(days).size !== days.length) return fail('Two class days have the same date');
    edit.days = (days as string[]).sort();
  }
  if (raw.startTime !== undefined || raw.endTime !== undefined) {
    edit.startTime = time(raw.startTime); edit.endTime = time(raw.endTime);
    if (!edit.startTime || !edit.endTime || edit.startTime >= edit.endTime) return fail('The end time must be after the start time');
  }
  if (raw.mode !== undefined) {
    if (![1, 2, 3].includes(Number(raw.mode))) return fail('Unknown class type');
    edit.mode = Number(raw.mode) as StorefrontMode;
  }
  if (raw.venue !== undefined) edit.venue = text(raw.venue, 255);
  return Object.keys(edit).length > 1 ? { value: edit, error: null } : fail('Nothing to change');
}
