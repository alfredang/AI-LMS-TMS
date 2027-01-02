import pool from '../db';
import { distinctEmails, storefrontClashes, wholeDaySlots, type ClassDaySlot } from './storefrontTrainerClashRule';
import { fetchStorefrontTrainerClasses } from './storefrontTrainerClasses';

/**
 * A trainer teaches one class at a time (user rule, 2026-12-14).
 *
 * A trainer may have at most one day class and one night class on the same day:
 * two classes clash when they have sessions on the same date whose times overlap
 * (09:15-18:00 and 19:00-22:00 do not clash). The rule lives in the database
 * function public.trainer_run_clashes (database/migrations/trainer_no_double_booking.sql),
 * which the course default-trainer trigger also uses; this module is its TS face.
 *
 * Since 2026-12-21 (user rule: "if the trainer schedule conflicts on the day, then move
 * to the next trainer to invite") the check covers the trainer's whole schedule:
 *   - every account of the trainer: one person may hold two Trainer accounts, each with
 *     its own email (trainerIdentities: the given account, and Trainer accounts with the
 *     same full name);
 *   - the non-WSQ (C-code) classes the storefront (ai-mms) has assigned to any of their
 *     emails (./storefrontTrainerClashRule.ts), which the TMS does not hold.
 *
 * Any new code that assigns a trainer to a class, invites one, or accepts an
 * invitation must call findTrainerClashes first and refuse on a clash.
 *
 * 2026-12-14: Dr. Alfred Ang was the trainer of three 09:15-18:00 classes on
 * 29 Dec 2026 (runs 1361865, 1362278, 1363053).
 */

export interface TrainerClash {
  courseRunUuid: string;
  courseRunId: string;
  courseTitle: string;
  date: string; // YYYY-MM-DD
  /** '' when the class has no hours on record (it counts as the whole day). */
  startTime: string;
  endTime: string;
  /** Where the clashing class is scheduled. Absent = the TMS. */
  source?: 'tms' | 'storefront';
}

export class TrainerClashError extends Error {
  readonly clashes: TrainerClash[];
  constructor(trainerName: string, clashes: TrainerClash[]) {
    super(trainerClashMessage(trainerName, clashes));
    this.name = 'TrainerClashError';
    this.clashes = clashes;
  }
}

const isoOf = (compact: string): string =>
  /^\d{8}$/.test(compact) ? `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}` : compact;

/** "4 Jan 2027" from YYYY-MM-DD. */
const shortDate = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** One clashing class in words: "course run 1362356 on 22 Dec 2026, 09:15–18:00". */
export function trainerClashLine(c: TrainerClash): string {
  const what = c.source === 'storefront' ? `non-WSQ class ${c.courseRunId}` : `course run ${c.courseRunId}`;
  const hours = c.startTime && c.endTime ? `${c.startTime}–${c.endTime}` : 'all day';
  return `${what} on ${shortDate(c.date)}, ${hours}`;
}

/** Words for the staff or the trainer: which class clashes, when. */
export function trainerClashMessage(trainerName: string, clashes: TrainerClash[]): string {
  const list = clashes
    .slice(0, 3)
    .map((c) => `${c.source === 'storefront' ? 'non-WSQ class' : 'run'} ${c.courseRunId} (${c.courseTitle}) on ${shortDate(c.date)}, ${c.startTime && c.endTime ? `${c.startTime}–${c.endTime}` : 'all day'}`)
    .join('; ');
  const more = clashes.length > 3 ? ` and ${clashes.length - 3} more` : '';
  return `${trainerName || 'This trainer'} already teaches a class at the same time: ${list}${more}. A trainer teaches one class at a time (one day class and one night class a day at most).`;
}

interface TrainerIdentity { id: string | null; email: string | null }

/**
 * Every account and email this trainer is known by: the given account (by id, or by any
 * of its emails), plus Trainer accounts with the same full name (two words or more; the
 * SQL twin of sameTrainerName). Falls back to what was given when no account is found.
 */
async function trainerIdentities(trainer: { id?: string | null; email?: string | null }): Promise<{ identities: TrainerIdentity[]; emails: string[] }> {
  const given: TrainerIdentity = { id: trainer.id || null, email: (trainer.email || '').toLowerCase().trim() || null };
  let rows: any[] = [];
  try {
    const r = await pool.query(
      `WITH seed AS (
         SELECT u.id, regexp_replace(LOWER(BTRIM(COALESCE(u.full_name, ''))), '\\s+', ' ', 'g') AS name
           FROM app_user u
          WHERE ($1::uuid IS NOT NULL AND u.id = $1::uuid)
             OR ($2::text IS NOT NULL AND (
                   LOWER(BTRIM(COALESCE(u.email, ''))) = $2
                OR LOWER(BTRIM(COALESCE(u.secondary_email, ''))) = $2
                OR $2 = ANY (SELECT LOWER(TRIM(x)) FROM unnest(COALESCE(u.additional_emails, '{}'::text[])) x)))
       )
       SELECT u.id, u.email, u.secondary_email, u.additional_emails
         FROM app_user u
        WHERE u.id IN (SELECT id FROM seed)
           OR (regexp_replace(LOWER(BTRIM(COALESCE(u.full_name, ''))), '\\s+', ' ', 'g')
                 IN (SELECT name FROM seed WHERE name LIKE '% %')
               AND EXISTS (SELECT 1 FROM user_role_map m WHERE m.user_id = u.id AND m.role::text = 'Trainer'))`,
      [given.id, given.email]
    );
    rows = r.rows;
  } catch (err: any) {
    console.warn(`[trainerClashRule] the trainer's other accounts were not read, checking the given one only: ${err?.message || err}`);
  }
  const identities: TrainerIdentity[] = [given];
  const emails: Array<string | null> = [given.email];
  for (const row of rows) {
    const rowEmails = distinctEmails([row.email, row.secondary_email, ...(Array.isArray(row.additional_emails) ? row.additional_emails : [])]);
    emails.push(...rowEmails);
    // The SQL function matches a class by trainer id or by one email: ask once per email of the account.
    if (!rowEmails.length) identities.push({ id: row.id, email: null });
    for (const e of rowEmails) identities.push({ id: row.id, email: e });
  }
  const seen = new Set<string>();
  return {
    identities: identities.filter((i) => {
      const k = `${i.id || ''}|${i.email || ''}`;
      if ((!i.id && !i.email) || seen.has(k)) return false;
      seen.add(k);
      return true;
    }),
    emails: distinctEmails(emails),
  };
}

/** Every email of a trainer, over all their Trainer accounts: what the storefront is asked about. */
export async function trainerEmails(trainerId: string): Promise<string[]> {
  return (await trainerIdentities({ id: trainerId })).emails;
}

/** The days and hours of a TMS class: its sessions, else every day from its start to its end date. */
async function classDaySlots(runUuid: string): Promise<ClassDaySlot[]> {
  const s = await pool.query(
    `SELECT start_date, LEFT(start_time, 5) AS start_time, LEFT(end_time, 5) AS end_time
       FROM course_session
      WHERE course_run_id = $1::uuid AND deleted = false AND start_date ~ '^\\d{8}$'`,
    [runUuid]
  );
  if (s.rows.length) {
    return s.rows.map((row: any) => {
      const timed = /^\d{2}:\d{2}$/.test(row.start_time || '') && /^\d{2}:\d{2}$/.test(row.end_time || '');
      return { date: isoOf(row.start_date), startTime: timed ? row.start_time : null, endTime: timed ? row.end_time : null };
    });
  }
  const r = await pool.query(
    `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(COALESCE(end_date, start_date), 'YYYY-MM-DD') AS end_date
       FROM course_run WHERE id = $1::uuid`,
    [runUuid]
  );
  return r.rows[0]?.start_date ? wholeDaySlots(r.rows[0].start_date, r.rows[0].end_date) : [];
}

/**
 * The other runs that are the same class as `runUuid` (user rule, 2027-01-02): the same course
 * on the same days at the same hours, as Physical, Virtual or Hybrid. One trainer may teach them
 * together. Two Physical or two Virtual runs are not: they still clash. Takes one parameter, the run. $1 = course_run.id.
 */
export const SAME_CLASS_RUNS_SQL = `
  WITH me AS (SELECT id, course_id FROM course_run WHERE id = $1::uuid AND COALESCE(class_type::text, 'Physical') <> 'External'),
  sig AS (
    SELECT d.id, d.mode, string_agg(d.start_date || ' ' || d.st || '-' || d.et, ',' ORDER BY d.start_date) AS days
      FROM (SELECT cr.id, COALESCE(cr.class_type::text, 'Physical') AS mode, s.start_date, MIN(LEFT(s.start_time, 5)) AS st, MAX(LEFT(s.end_time, 5)) AS et
              FROM me
              JOIN course_run cr ON cr.course_id = me.course_id
                               AND COALESCE(cr.class_type::text, 'Physical') <> 'External'
                               AND COALESCE(cr.is_deleted, false) = false
                               AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
              JOIN course_session s ON s.course_run_id = cr.id AND s.deleted = false AND s.start_date ~ '^\\d{8}$'
             GROUP BY cr.id, s.start_date) d
     GROUP BY d.id, d.mode
  )
  SELECT o.id FROM me JOIN sig m ON m.id = me.id JOIN sig o ON o.days = m.days AND o.id <> m.id
   WHERE o.mode <> m.mode OR m.mode = 'Hybrid'`;

export async function sameClassRunIds(runUuid: string): Promise<Set<string>> {
  try {
    const r = await pool.query(SAME_CLASS_RUNS_SQL, [runUuid]);
    return new Set<string>(r.rows.map((row: any) => String(row.id)));
  } catch (err: any) {
    // Not known = no exception: a clash stays a clash.
    console.warn(`[trainerClashRule] same-class runs not read: ${err?.message || err}`);
    return new Set<string>();
  }
}

/** The trainer's TMS classes that clash, for one account or email (public.trainer_run_clashes). */
async function tmsClashes(runUuid: string, who: TrainerIdentity): Promise<TrainerClash[]> {
  try {
    const r = await pool.query(
      `SELECT course_run_uuid, course_run_id, course_title, session_date, start_time, end_time
         FROM public.trainer_run_clashes($1::uuid, $2::uuid, $3::text)
        ORDER BY session_date, start_time`,
      [runUuid, who.id, who.email]
    );
    return r.rows.map((row: any) => ({
      courseRunUuid: row.course_run_uuid,
      courseRunId: String(row.course_run_id ?? ''),
      courseTitle: row.course_title || '',
      date: isoOf(row.session_date || ''),
      startTime: String(row.start_time || '').slice(0, 5),
      endTime: String(row.end_time || '').slice(0, 5),
      source: 'tms' as const,
    }));
  } catch (err: any) {
    if (err?.code === '42883') {
      console.warn('[trainerClashRule] public.trainer_run_clashes is missing: apply database/migrations/trainer_no_double_booking.sql');
      return [];
    }
    throw err;
  }
}

/**
 * The trainer's other classes that clash with `runUuid`: on the TMS (every account of the
 * trainer) and, where the tenant has a storefront, its non-WSQ classes (every email of the
 * trainer). When the database function is missing (migration not applied yet) or the
 * storefront cannot be read, that part is logged and skipped so assignments keep working.
 */
export async function findTrainerClashes(
  runUuid: string,
  trainer: { id?: string | null; email?: string | null },
  /** Runs the trainer is leaving in the same action (move class), so they do not count. */
  opts: { ignoreRunUuids?: string[] } = {},
): Promise<TrainerClash[]> {
  if (!trainer.id && !trainer.email) return [];
  const { identities, emails } = await trainerIdentities(trainer);

  const out: TrainerClash[] = [];
  const seen = new Set<string>();
  const add = (c: TrainerClash) => {
    const k = `${c.source}|${c.courseRunUuid || c.courseRunId}|${c.date}`;
    if (!seen.has(k)) { seen.add(k); out.push(c); }
  };

  const skip = await sameClassRunIds(runUuid);
  for (const id of opts.ignoreRunUuids || []) skip.add(id);
  for (const who of identities) (await tmsClashes(runUuid, who)).filter((c) => !skip.has(c.courseRunUuid)).forEach(add);

  if (emails.length) {
    let slots: ClassDaySlot[] | null = null;
    for (const email of emails) {
      const classes = await fetchStorefrontTrainerClasses(email);
      if (!classes?.length) continue;
      slots = slots || await classDaySlots(runUuid);
      for (const c of storefrontClashes(slots, classes)) {
        add({ courseRunUuid: '', courseRunId: c.classId, courseTitle: c.courseTitle, date: c.date, startTime: c.startTime, endTime: c.endTime, source: 'storefront' });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
}

/** Throws TrainerClashError when the trainer already teaches a class at the same time. */
export async function assertNoTrainerClash(
  runUuid: string,
  trainer: { id?: string | null; email?: string | null; name?: string | null },
): Promise<void> {
  const clashes = await findTrainerClashes(runUuid, trainer);
  if (clashes.length > 0) throw new TrainerClashError(trainer.name || trainer.email || '', clashes);
}

/**
 * The words to refuse with when any of these trainers would clash on `runUuid`, else null.
 * A trainer given by name only is looked up by it.
 */
export async function trainerClashFor(
  runUuid: string,
  trainers: Array<{ id?: string | null; name?: string | null; email?: string | null }>,
  opts: { ignoreRunUuids?: string[]; onDate?: string } = {},
): Promise<string | null> {
  for (const t of trainers) {
    const email = (t.email || '').toLowerCase().trim();
    const name = (t.name || '').trim();
    let found: any = null;
    if (!t.id) {
      found = (await pool.query(
        `SELECT id, email, full_name FROM app_user
          WHERE ($1 <> '' AND lower(email) = $1) OR ($2 <> '' AND lower(full_name) = lower($2))
          ORDER BY (lower(email) = $1) DESC LIMIT 1`,
        [email, name]
      )).rows[0];
    }
    let clashes = await findTrainerClashes(runUuid, { id: t.id || found?.id, email: email || found?.email }, opts);
    if (opts.onDate) clashes = clashes.filter((c) => c.date === opts.onDate);
    if (clashes.length) return trainerClashMessage(name || found?.full_name || email, clashes);
  }
  return null;
}
