/**
 * A trainer's non-WSQ classes on the storefront count as clashes too (user rule, 2026-12-21:
 * "if the trainer schedule conflicts on the day, then move to the next trainer to invite").
 *
 * The TMS schedules funded (TGS) classes; non-WSQ (C-code) classes are scheduled on the
 * storefront (ai-mms). A trainer teaches both, so "does this trainer already teach a class
 * at the same time" must look at both systems. The storefront answers
 * GET /courses/api_trainer_classes?trainer_email=<email> with the trainer's upcoming
 * assigned classes; this file decides which of them clash with a TMS class.
 *
 * A storefront class counts when:
 *   - it is assigned to this trainer;
 *   - it is a non-WSQ class (course code C + digit): a funded class is the TMS's own, and
 *     the TMS check (public.trainer_run_clashes) already covers it;
 *   - it has a learner (the same rule as a TMS class: an empty class may never run);
 *   - it runs on a day of the TMS class, and the hours overlap. A side with no hours
 *     counts as the whole day. 09:30-17:30 and 19:00-22:00 do not clash.
 *
 * The storefront gives a class's first and last day, not its session days, so every day
 * from the first to the last counts.
 *
 * One trainer may hold more than one account, each with its own email (a personal and a
 * work address): every email of the trainer is asked. sameTrainerName is the name test
 * that joins two Trainer accounts of one person.
 *
 * Pure: no database, no network. Reader: ./storefrontTrainerClasses.ts.
 *
 * 2026-12-19: Subramaniam Kumaran accepted TMS run 1362356 (22 to 23 Dec, invited at
 * his yahoo address) while the storefront had him on class C004172 the same two days,
 * under his gmail address. The TMS looked at neither the storefront nor the second account.
 */

/** Non-WSQ course code: C followed by a digit (as STOREFRONT_COURSE_CODE_PATTERN). */
const NON_WSQ_COURSE_CODE = /^C[0-9]/i;

export interface StorefrontTrainerClass {
  classId: string;
  courseCode: string;
  courseTitle: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD */
  endDate: string;
  /** HH:MM, or null when the storefront has no hours for the class. */
  startTime: string | null;
  endTime: string | null;
  learners: number;
  assignedToTrainer: boolean;
  /** Taught online, and its meeting link (null when the storefront has none). */
  virtual: boolean;
  virtualLink: string | null;
}

/** One day of the TMS class. Null hours = the whole day. */
export interface ClassDaySlot {
  /** YYYY-MM-DD */
  date: string;
  startTime: string | null;
  endTime: string | null;
}

export interface StorefrontClash {
  classId: string;
  courseTitle: string;
  /** The first clashing day, YYYY-MM-DD. */
  date: string;
  /** '' when the storefront class has no hours (all day). */
  startTime: string;
  endTime: string;
}

const isoDate = (v: unknown): string => {
  const s = String(v ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};

const hhmm = (v: unknown): string | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

/** The storefront's answer as classes. Anything that is not its list is an error, never "no classes". */
export function parseStorefrontTrainerClasses(body: any): StorefrontTrainerClass[] {
  if (!body || body.success !== true || !Array.isArray(body.classes)) {
    throw new Error('the storefront reply was not the trainer class list');
  }
  const out: StorefrontTrainerClass[] = [];
  for (const c of body.classes) {
    const startDate = isoDate(c?.start_date);
    if (!startDate) continue;
    const endDate = isoDate(c?.end_date) || startDate;
    const startTime = hhmm(c?.start_time);
    const endTime = hhmm(c?.end_time);
    out.push({
      classId: String(c?.class_id ?? '').trim(),
      courseCode: String(c?.course_sku ?? '').trim(),
      courseTitle: String(c?.course_title ?? '').trim(),
      startDate,
      endDate: endDate < startDate ? startDate : endDate,
      // Hours count only as a pair.
      startTime: startTime && endTime ? startTime : null,
      endTime: startTime && endTime ? endTime : null,
      learners: Number(c?.learners_enrolled) || 0,
      // In trainer-only mode every class is the trainer's; the flag is absent only on an older storefront.
      assignedToTrainer: c?.assigned_to_trainer !== false,
      virtual: /virtual/i.test(String(c?.mode ?? '')),
      virtualLink: /^https?:\/\//i.test(String(c?.virtual_link ?? '').trim()) ? String(c.virtual_link).trim() : null,
    });
  }
  return out;
}

/** Does this storefront class count at all (before the dates are compared)? */
export function storefrontClassCounts(c: StorefrontTrainerClass): boolean {
  return c.assignedToTrainer && NON_WSQ_COURSE_CODE.test(c.courseCode) && c.learners > 0;
}

const hoursOverlap = (a: { startTime: string | null; endTime: string | null }, b: { startTime: string | null; endTime: string | null }): boolean => {
  if (!a.startTime || !a.endTime || !b.startTime || !b.endTime) return true; // no hours = the whole day
  return a.startTime < b.endTime && b.startTime < a.endTime;
};

/** The storefront classes that clash with the TMS class's days: one row per class, at its first clashing day. */
export function storefrontClashes(slots: ClassDaySlot[], classes: StorefrontTrainerClass[]): StorefrontClash[] {
  const days = slots.filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.date)).sort((a, b) => a.date.localeCompare(b.date));
  const out: StorefrontClash[] = [];
  const seen = new Set<string>();
  for (const c of classes) {
    if (!storefrontClassCounts(c)) continue;
    const key = c.classId || `${c.courseCode}|${c.startDate}`;
    if (seen.has(key)) continue;
    const day = days.find((s) => s.date >= c.startDate && s.date <= c.endDate && hoursOverlap(s, c));
    if (!day) continue;
    seen.add(key);
    out.push({ classId: c.classId, courseTitle: c.courseTitle, date: day.date, startTime: c.startTime || '', endTime: c.endTime || '' });
  }
  return out;
}

/** Every day from `start` to `end` (YYYY-MM-DD), as whole-day slots: a class with no sessions yet. At most 60 days. */
export function wholeDaySlots(start: string, end: string | null | undefined): ClassDaySlot[] {
  const from = isoDate(start);
  if (!from) return [];
  const to = isoDate(end) >= from ? isoDate(end) : from;
  const out: ClassDaySlot[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  for (let i = 0; i < 60; i++) {
    const date = d.toISOString().slice(0, 10);
    if (date > to) break;
    out.push({ date, startTime: null, endTime: null });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** A person's name as compared between accounts: lower case, single spaces. */
export const normalizedPersonName = (name: string | null | undefined): string =>
  String(name ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Are two Trainer accounts the same person by name? Only a full name (two words or more)
 * can say so: "Raja" and "raja" are too little to go on.
 */
export function sameTrainerName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizedPersonName(a);
  return x.includes(' ') && x === normalizedPersonName(b);
}

/** Emails as asked of the storefront: lower case, each once, only real-looking addresses. */
export function distinctEmails(emails: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const e of emails) {
    const v = String(e ?? '').toLowerCase().trim();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}
