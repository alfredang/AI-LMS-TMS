import pool from '../db';

/**
 * A trainer teaches one class at a time (user rule, 2026-12-14).
 *
 * A trainer may have at most one day class and one night class on the same day:
 * two classes clash when they have sessions on the same date whose times overlap
 * (09:15-18:00 and 19:00-22:00 do not clash). The rule lives in the database
 * function public.trainer_run_clashes (database/migrations/trainer_no_double_booking.sql),
 * which the course default-trainer trigger also uses; this module is its TS face.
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
  startTime: string;
  endTime: string;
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

/** Words for the staff or the trainer: which class clashes, when. */
export function trainerClashMessage(trainerName: string, clashes: TrainerClash[]): string {
  const list = clashes
    .slice(0, 3)
    .map((c) => `run ${c.courseRunId} (${c.courseTitle}) on ${shortDate(c.date)}, ${c.startTime}–${c.endTime}`)
    .join('; ');
  const more = clashes.length > 3 ? ` and ${clashes.length - 3} more` : '';
  return `${trainerName || 'This trainer'} already teaches a class at the same time: ${list}${more}. A trainer teaches one class at a time (one day class and one night class a day at most).`;
}

/**
 * The trainer's other classes that clash with `runUuid`. Empty when the run has no
 * sessions yet. When the database function is missing (migration not applied yet),
 * logs and returns [] so assignments keep working.
 */
export async function findTrainerClashes(
  runUuid: string,
  trainer: { id?: string | null; email?: string | null },
): Promise<TrainerClash[]> {
  if (!trainer.id && !trainer.email) return [];
  try {
    const r = await pool.query(
      `SELECT course_run_uuid, course_run_id, course_title, session_date, start_time, end_time
         FROM public.trainer_run_clashes($1::uuid, $2::uuid, $3::text)
        ORDER BY session_date, start_time`,
      [runUuid, trainer.id || null, trainer.email || null]
    );
    return r.rows.map((row: any) => ({
      courseRunUuid: row.course_run_uuid,
      courseRunId: String(row.course_run_id ?? ''),
      courseTitle: row.course_title || '',
      date: isoOf(row.session_date || ''),
      startTime: String(row.start_time || '').slice(0, 5),
      endTime: String(row.end_time || '').slice(0, 5),
    }));
  } catch (err: any) {
    if (err?.code === '42883') {
      console.warn('[trainerClashRule] public.trainer_run_clashes is missing: apply database/migrations/trainer_no_double_booking.sql');
      return [];
    }
    throw err;
  }
}

/** Throws TrainerClashError when the trainer already teaches a class at the same time. */
export async function assertNoTrainerClash(
  runUuid: string,
  trainer: { id?: string | null; email?: string | null; name?: string | null },
): Promise<void> {
  const clashes = await findTrainerClashes(runUuid, trainer);
  if (clashes.length > 0) throw new TrainerClashError(trainer.name || trainer.email || '', clashes);
}
