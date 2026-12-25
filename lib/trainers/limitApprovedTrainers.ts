import pool from '../db';
import { splitTrainerList } from '../trainerInvitations';
import { loadApprovedTrainerRanking } from './approvedTrainerStats';
import { trainerKey } from './approvedTrainerRankRule';

/**
 * Take the approved trainers beyond the limits off a course (user rule, 2026-12-25: "remove the rest
 * of the approved trainers from the course if they are rank 9 and above"): what stays is the default
 * trainer, ranks 1 to 8 and the default last trainer (overLimit in ./approvedTrainerRankRule.ts).
 * Only the course's approved list changes: no account, class or invitation is touched. Each change
 * keeps the list as it was in approved_trainer_trim, so a course can be put back. Run by staff
 * (pages/api/external/limit-approved-trainers.ts), never by a job.
 */
export interface TrimResult { courseId: string; courseCode: string | null; title: string; before: number; keep: string[]; removed: string[] }

const ENSURE_SQL = `CREATE TABLE IF NOT EXISTS approved_trainer_trim (
  id BIGSERIAL PRIMARY KEY,
  course_id UUID NOT NULL,
  previous_trainers_list TEXT,
  previous_trainers_email_list TEXT,
  removed JSONB NOT NULL,
  trimmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`;

/** The list without the removed names, its emails kept beside their names. Pure. */
export function trimmedLists(trainersList: string | null, emailList: string | null, removed: string[]): { names: string; emails: string | null } {
  const gone = new Set(removed.map(trainerKey));
  const names = splitTrainerList(trainersList);
  const raw = String(emailList || '');
  const emails = raw.trim() ? (raw.includes('|') ? raw.split('|') : raw.split(',')).map((e) => e.trim()) : null;
  const kept = names.map((name, i) => ({ name, email: emails?.[i] || '' })).filter((t) => !gone.has(trainerKey(t.name)));
  return { names: kept.map((t) => t.name).join(' | '), emails: emails ? kept.map((t) => t.email).join(' | ') : null };
}

export async function limitApprovedTrainers(opts: { courseId?: string; dryRun: boolean }): Promise<TrimResult[]> {
  const courses = (await pool.query(
    `SELECT id::text AS id, title, COALESCE(NULLIF(new_course_code, ''), course_code) AS code, trainers_list
       FROM course WHERE ($1::uuid IS NULL OR id = $1::uuid) ORDER BY title`, [opts.courseId || null])).rows;
  if (!opts.dryRun) await pool.query(ENSURE_SQL);
  const out: TrimResult[] = [];
  for (const c of courses) {
    const listed = new Set(splitTrainerList(c.trainers_list).map(trainerKey));
    const ranked = await loadApprovedTrainerRanking(c.id);
    const removed = ranked.filter((t) => t.overLimit && listed.has(trainerKey(t.name))).map((t) => t.name);
    if (!removed.length) continue;
    if (!opts.dryRun) {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        const row = (await db.query(`SELECT trainers_list, trainers_email_list FROM course WHERE id = $1 FOR UPDATE`, [c.id])).rows[0];
        const next = trimmedLists(row.trainers_list, row.trainers_email_list, removed);
        await db.query(
          `INSERT INTO approved_trainer_trim (course_id, previous_trainers_list, previous_trainers_email_list, removed) VALUES ($1, $2, $3, $4::jsonb)`,
          [c.id, row.trainers_list, row.trainers_email_list, JSON.stringify(removed)]);
        await db.query(`UPDATE course SET trainers_list = $2, trainers_email_list = $3 WHERE id = $1`, [c.id, next.names, next.emails ?? row.trainers_email_list]);
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        db.release();
      }
    }
    out.push({ courseId: c.id, courseCode: c.code, title: c.title, before: ranked.length, keep: ranked.filter((t) => !t.overLimit).map((t) => t.name), removed });
  }
  return out;
}
