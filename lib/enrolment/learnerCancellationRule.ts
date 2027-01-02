/**
 * Learner Cancellation Agentic Flow (user requests, 2027-01-02): when a class or a learner's enrolment is
 * cancelled, in the TMS or on TPGateway, the enrolment's calendars, invoices and SkillsFuture Credit claim are
 * cleaned up, and the learner is emailed: cancelled due to unforeseen circumstances, an apology, what was
 * cancelled with its number, other dates and the course link to sign up again. Cc the template's list and
 * the Operations team, and never sent while that list is empty.
 *
 * The job finds a cancellation from the records, so it does not matter who cancelled or on which screen.
 * It waits CANCELLATION_WAIT_MINUTES first, because staff cancel an enrolment to move or re-create it.
 * Pure: no database, no network. Applied by ./learnerCancellation.ts; tests/learner-cancellation-rule.test.ts.
 */
import { escapeHtml } from '../orderIntake/orderIntakeRule';
import { scheduleKind, scheduleLabel, type StorefrontSchedule } from '../reschedule/rescheduleTargetRule';
import type { CancelStep } from './enrolmentCancellationRule';

export const LEARNER_CANCELLATION_JOB = 'learner_cancellation_notice';
/** Staff cancel an enrolment and make it again, or move the learner: the flow waits before it does anything. */
export const CANCELLATION_WAIT_MINUTES = 15;
/** No scan for longer than this: what was cancelled meanwhile is old news and is recorded, never emailed. */
export const MAX_SCAN_GAP_HOURS = 72;
/** TPGateway could not be read for this long: the learner is told, and the clean-up is left for staff. */
export const TPG_GIVE_UP_HOURS = 6;
/** Classes read on TPGateway in one run, the ones read longest ago first. */
export const TPG_CLASSES_PER_SCAN = 20;
export const MAX_DATES = 6;
/** A class starting within this many days is suggested only when there is nothing later. */
export const MIN_DAYS_AHEAD = 3;

const text = (v: unknown): string => String(v ?? '').trim();
const lower = (v: unknown): string => text(v).toLowerCase();

/* ---------- Who is cancelled ---------- */

/** One record of a learner on a class that has not started: an enrolment, an SSG enrolment or a Direct Application. */
export interface ClassPerson {
  source: 'enrollment' | 'ssg' | 'application';
  rowId: string;
  userId: string | null;
  runUuid: string;
  runId: string;
  courseId: string;
  startDate: string;
  /** The class's last day; without it the start date counts. */
  endDate?: string;
  classStatus: string;
  /** TPGateway says the course run is cancelled or deleted (read twice). */
  tpgRunCancelled: boolean;
  name: string;
  emails: string[];
  nric: string | null;
  ref: string | null;
  status: string;
  /** Taken off in the TMS while the copy of TPGateway still shows the enrolment live. */
  staleCopy?: boolean;
  /** When the record, or its class, last changed. */
  changedAt?: string | null;
}

export type CancellationCause = 'class' | 'enrolment';
export interface FoundCancellation {
  runUuid: string; runId: string; courseId: string; startDate: string;
  name: string; emails: string[]; nric: string | null; userId: string | null; ref: string | null; enrollmentIds: string[];
  changedAt: string | null;
  cause: CancellationCause;
  where: 'TMS' | 'TPGateway';
}

export const isOffStatus = (status: unknown): boolean => /^(admin removed|cancelled|canceled|withdrawn|rejected)$/.test(lower(status));
const fullNric = (v: unknown): string => { const n = text(v).toUpperCase(); return n && !n.includes('*') && /^[A-Z]\d{7}[A-Z]$/.test(n) ? n : ''; };
const nameWords = (v: unknown): string => lower(v).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
export const usableEmails = (list: unknown[]): string[] => [...new Set(list.map(lower).filter((e) => EMAIL.test(e)))];

/**
 * The same person: the same full NRIC; two different full NRICs never. Without both, the same email with the
 * same name (colleagues share their company's address), or the same name.
 */
export function samePerson(a: Pick<ClassPerson, 'nric' | 'emails' | 'name'>, b: Pick<ClassPerson, 'nric' | 'emails' | 'name'>): boolean {
  const [na, nb] = [fullNric(a.nric), fullNric(b.nric)];
  if (na && nb) return na === nb;
  const [wa, wb] = [nameWords(a.name), nameWords(b.name)];
  if (wa && wa === wb) return true;
  return (!wa || !wb) && a.emails.some((e) => b.emails.includes(e));
}

/**
 * Every learner whose class or enrolment is cancelled, and who is on no other class of the course, for classes
 * that have not ended (2027-01-02: a withdrawal on day 2 was missed because only unstarted classes counted; a
 * learner marked present is left alone by the runner). `people` also holds ended classes: a learner who moved
 * to one of them is not told.
 */
export function findCancellations(people: ClassPerson[], today: string): FoundCancellation[] {
  const classOff = (p: ClassPerson) => lower(p.classStatus) === 'cancelled' || p.tpgRunCancelled;
  const active = people.filter((p) => !isOffStatus(p.status) && !classOff(p));
  const out: FoundCancellation[] = [];
  const byRun = new Map<string, ClassPerson[]>();
  for (const p of people.filter((x) => (x.endDate || x.startDate) >= today)) byRun.set(p.runUuid, [...(byRun.get(p.runUuid) || []), p]);
  for (const rows of byRun.values()) {
    const groups: ClassPerson[][] = [];
    for (const p of rows) {
      const mine = groups.find((g) => g.some((o) => samePerson(o, p)));
      if (mine) mine.push(p); else groups.push([p]);
    }
    for (const g of groups) {
      const off = classOff(g[0]);
      if (!off && !g.every((p) => isOffStatus(p.status))) continue;
      // Still learning with us: the same person, active on this or another class of the course.
      if (active.some((a) => a.courseId === g[0].courseId && g.some((p) => samePerson(p, a)))) continue;
      const first = <K extends keyof ClassPerson>(key: K) => g.map((p) => p[key]).find(Boolean);
      const main = g.find((p) => p.source === 'enrollment') || g[0];
      const ssg = g.find((p) => p.source === 'ssg');
      out.push({
        runUuid: main.runUuid, runId: main.runId, courseId: main.courseId, startDate: main.startDate,
        name: text(ssg?.name) || text(first('name')), emails: usableEmails(g.flatMap((p) => p.emails)),
        nric: g.map((p) => fullNric(p.nric)).find(Boolean) || null, userId: main.userId,
        ref: g.map((p) => text(p.ref)).find((r) => /^ENR-/i.test(r)) || null,
        enrollmentIds: g.filter((p) => p.source === 'enrollment').map((p) => p.rowId),
        changedAt: g.map((p) => text(p.changedAt)).filter(Boolean).sort().pop() || null,
        cause: off ? 'class' : 'enrolment',
        where: off ? (lower(main.classStatus) === 'cancelled' ? 'TMS' : 'TPGateway')
          : g.some((p) => lower(p.status) === 'admin removed' || p.staleCopy) ? 'TMS' : 'TPGateway',
      });
    }
  }
  return out;
}

/**
 * Nothing is done or emailed for what was cancelled before the workflow watched: its first run, a run after a
 * long break, or a record that changed long before the last run and only looks cancelled now. A class
 * TPGateway cancelled is judged by when the TMS saw it, not by its record.
 */
export function isOldNews(lastScan: Date | string | null | undefined, now: Date, found?: Pick<FoundCancellation, 'changedAt' | 'cause' | 'where'>): boolean {
  if (!lastScan) return true;
  const limit = MAX_SCAN_GAP_HOURS * 3_600_000;
  const last = new Date(lastScan).getTime();
  if (now.getTime() - last > limit) return true;
  if (!found?.changedAt || (found.cause === 'class' && found.where === 'TPGateway')) return false;
  return last - new Date(found.changedAt).getTime() > limit;
}

/* ---------- What TPGateway says ---------- */

export interface TpgEnrolment { ref: string; nric: string; status: string }
/**
 * cancelled: the enrolment is cancelled there. live: still enrolled there. again: enrolled again with a new
 * enrolment ID. none: nothing on TPGateway to cancel. unknown: not read, or not listed: never "cancelled".
 */
export type TpgAnswer = { state: 'cancelled' | 'live' | 'again' | 'none' | 'unknown'; ref: string | null };
export function tpgAnswer(list: TpgEnrolment[] | null, learner: { nric: string | null; ref: string | null }): TpgAnswer {
  const ref = text(learner.ref).toUpperCase();
  if (!list) return { state: 'unknown', ref: learner.ref };
  const nric = fullNric(learner.nric);
  const mine = list.filter((e) => (ref && e.ref.toUpperCase() === ref) || (nric && e.nric === nric));
  const live = mine.find((e) => !isOffStatus(e.status));
  if (live) return ref && live.ref.toUpperCase() !== ref ? { state: 'again', ref: live.ref } : { state: 'live', ref: live.ref };
  const own = mine.find((e) => e.ref.toUpperCase() === ref) || mine[0];
  if (own) return { state: 'cancelled', ref: own.ref };
  return ref ? { state: 'unknown', ref: learner.ref } : { state: 'none', ref: null };
}

/* ---------- Other dates ---------- */

const plusDays = (ymd: string, days: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The dates suggested to the learner, soonest first: open classes of the course that have not started, never
 * the cancelled one. Dates of the same kind as the cancelled class (weekend or weekday) are preferred.
 */
export function suggestDates(input: {
  schedules: Array<StorefrontSchedule & { full?: boolean }>; today: string; cancelledStart: string; cancelledEnd?: string | null; cancelledStarts?: string[];
}): StorefrontSchedule[] {
  const gone = new Set([input.cancelledStart, ...(input.cancelledStarts || [])]);
  const seen = new Set<string>();
  const open = input.schedules
    .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.start) && s.start > input.today && !gone.has(s.start) && !s.full)
    .sort((a, b) => a.start.localeCompare(b.start))
    .filter((s) => { const k = `${s.start}|${s.end}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const later = open.filter((s) => s.start >= plusDays(input.today, MIN_DAYS_AHEAD));
  const pool = later.length ? later : open;
  const kind = scheduleKind({ start: input.cancelledStart, end: input.cancelledEnd || input.cancelledStart });
  const same = pool.filter((s) => scheduleKind(s) === kind);
  const other = pool.filter((s) => scheduleKind(s) !== kind);
  return [...same, ...other].slice(0, MAX_DATES).sort((a, b) => a.start.localeCompare(b.start));
}

const day = (ymd: string, withYear = true): string => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB',
  { weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
/** The website's own label names the exact days of a class ("4/11/18 Apr 2027 (Sat/Sun)"). */
export const dateLabel = (s: StorefrontSchedule): string =>
  text(s.raw) ? scheduleLabel(s) : !s.end || s.end === s.start ? day(s.start) : `${day(s.start, s.start.slice(0, 4) !== s.end.slice(0, 4))} to ${day(s.end)}`;

/** The {NEW_DATES} list of the email. */
export const datesHtml = (dates: StorefrontSchedule[]): string =>
  `<ul style="margin:8px 0;padding-left:20px;">${dates.map((d) => `<li style="margin:4px 0;">${escapeHtml(dateLabel(d))}</li>`).join('')}</ul>`;

/** The {COURSE_LINK} button, with the address under it for a mail app that drops buttons. */
export function courseLinkHtml(url: string): string {
  const href = escapeHtml(url);
  return `<p style="margin:16px 0;"><a href="${href}" style="display:inline-block;background:#1d4ed8;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold;">Choose a new date</a></p>`
    + `<p style="font-size:13px;">Course page: <a href="${href}">${href}</a></p>`;
}

/* ---------- What was cancelled, for the learner ---------- */

/** Only what is really cancelled, each with its number. What staff still have to check is never called cancelled. */
export function cancelledForLearner(steps: CancelStep[]): Array<{ label: string; ref: string }> {
  const NAMES: Partial<Record<CancelStep['key'], string>> = { tpg: 'Enrolment ID', sfc: 'SkillsFuture Credit claim ID', grant: 'Grant ID' };
  return steps
    .filter((s) => s.result === 'done' && s.ref && (NAMES[s.key] || s.key === 'invoice') && !/^QuickBooks ID/.test(s.ref))
    .map((s) => ({ label: s.key === 'invoice' ? `${s.label} number` : NAMES[s.key]!, ref: s.ref! }));
}

const PENDING: Partial<Record<CancelStep['key'], string>> = { tpg: 'enrolment', sfc: 'SkillsFuture Credit claim', grant: 'grant', invoice: 'invoice' };
/** The {CANCELLED_ITEMS} table of the learner's email: the class or their place in it, then each number. */
export function learnerItemsHtml(steps: CancelStep[], cls: { runId: string; cause: CancellationCause }): string {
  const cell = 'padding:6px 10px;border:1px solid #e5e7eb;text-align:left;vertical-align:top;';
  const rows = [{ label: cls.cause === 'class' ? 'Class, Course Run ID' : 'Your place in the class, Course Run ID', ref: cls.runId }, ...cancelledForLearner(steps)]
    .filter((r) => r.ref)
    .map((r) => `<tr><td style="${cell}background:#f9fafb;">${escapeHtml(r.label)}</td><td style="${cell}">${escapeHtml(r.ref)}</td><td style="${cell}">Cancelled</td></tr>`).join('');
  const open = [...new Set(steps.filter((s) => s.result === 'check').map((s) => PENDING[s.key]).filter((v): v is string => !!v))];
  const note = open.length ? `<p>Our team is still working on your ${open.length > 1 ? `${open.slice(0, -1).join(', ')} and ${open[open.length - 1]}` : open[0]}. You do not need to do anything.</p>` : '';
  return `<table style="border-collapse:collapse;font-size:14px;margin:8px 0;"><tbody>${rows}</tbody></table>${note}`;
}

/* ---------- The record ---------- */

/**
 * One row per learner and cancellation. `closed_at` is set when the learner is on the class again, so a second
 * cancellation is told again. No NRIC or phone number is kept here.
 */
export const LEARNER_CANCELLATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS learner_cancellation (
  id BIGSERIAL PRIMARY KEY,
  course_run_uuid TEXT NOT NULL,
  course_run_id TEXT,
  course_title TEXT,
  start_date DATE,
  learner_name TEXT,
  learner_emails TEXT[] NOT NULL DEFAULT '{}',
  enrolment_ref TEXT,
  cause TEXT NOT NULL,
  cancelled_in TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  reason TEXT,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  cleaned_at TIMESTAMPTZ,
  new_dates JSONB,
  course_link TEXT,
  email_to TEXT,
  email_cc TEXT,
  email_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS learner_cancellation_run_idx ON learner_cancellation (course_run_uuid) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS learner_cancellation_created_idx ON learner_cancellation (created_at DESC);
CREATE TABLE IF NOT EXISTS learner_cancellation_scan (
  scope TEXT PRIMARY KEY,
  first_scan_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_scan_at TIMESTAMPTZ,
  run_cancelled_seen INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS enrolment_invoice_snapshot (
  enrolment_ref TEXT PRIMARY KEY,
  invoices JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;
/** waiting: in its 15 minutes, or a step will be tried again. held: cannot go without staff. sending: never sent a second time. */
export type NoticeStatus = 'baseline' | 'waiting' | 'processing' | 'sending' | 'held' | 'sent' | 'skipped' | 'failed';
