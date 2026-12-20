import pool from '../db';
import { splitTrainerList } from '../trainerInvitations';
import { isLastTrainerInvitation, trainerKey } from './approvedTrainerRankRule';

/**
 * The course's default last trainer (user rule, 2026-12-20: "create a default last trainer role and
 * it will be the last backup trainer in the approved list ... keep reminding every 3 days until the
 * default last trainer decline the invitation"). One per course (course.last_trainer_id), always the
 * last of the approved trainers (rule: ./approvedTrainerRankRule.ts), invited after every other
 * approved trainer, with an invitation that never expires (./trainerInvitationTriggerRule.ts).
 * Like every trainer they accept or decline: nobody is put on a class without accepting.
 */
let ensured: Promise<void> | null = null;

/** database/migrations/course_last_trainer.sql, applied once per process (migrations do not run on deploy). */
export function ensureCourseLastTrainerSchema(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const have = await pool.query(
        `SELECT table_name FROM information_schema.columns
          WHERE (table_name = 'course' AND column_name = 'last_trainer_id')
             OR (table_name = 'trainer_invitation' AND column_name = 'last_trainer')`);
      const tables = new Set(have.rows.map((r: any) => r.table_name));
      if (!tables.has('course')) {
        await pool.query(`ALTER TABLE course ADD COLUMN IF NOT EXISTS last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL`);
      }
      const invitations = await pool.query(`SELECT to_regclass('public.trainer_invitation') IS NOT NULL AS present`);
      if (!tables.has('trainer_invitation') && invitations.rows[0]?.present) {
        await pool.query(`ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS last_trainer BOOLEAN NOT NULL DEFAULT false`);
      }
    })().catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

export interface CourseTrainerRef { id: string; name: string; email: string }

/** The course's default last trainer and default trainer (either may be null). Never throws. */
export async function courseBackupTrainers(courseId: string): Promise<{ last: CourseTrainerRef | null; defaultName: string | null }> {
  try {
    await ensureCourseLastTrainerSchema();
    const row = (await pool.query(
      `SELECT l.id::text AS id, l.full_name AS name, l.email, to_jsonb(c) ->> 'default_trainer_id' AS default_id
         FROM course c LEFT JOIN app_user l ON l.id = c.last_trainer_id
        WHERE c.id::text = $1`, [courseId])).rows[0];
    if (!row) return { last: null, defaultName: null };
    const defaultName = row.default_id
      ? (await pool.query(`SELECT full_name FROM app_user WHERE id::text = $1`, [row.default_id])).rows[0]?.full_name || null
      : null;
    return { last: row.id ? { id: row.id, name: row.name, email: row.email } : null, defaultName };
  } catch (e) {
    console.warn('[courseLastTrainer] could not read the default last trainer:', e instanceof Error ? e.message : e);
    return { last: null, defaultName: null };
  }
}

/** Whether an invitation to `trainerName` for a class of this course is the default last trainer's. */
export async function isCourseLastTrainer(courseId: string, trainerName: string): Promise<boolean> {
  const { last, defaultName } = await courseBackupTrainers(courseId);
  return isLastTrainerInvitation(trainerName, last?.name, defaultName);
}

/**
 * Keeps the default last trainer at the end of the approved trainer list (course.trainers_list,
 * with trainers_email_list kept aligned), adding them when missing.
 */
export async function putLastTrainerLast(courseId: string): Promise<void> {
  const row = (await pool.query(
    `SELECT c.trainers_list, c.trainers_email_list, u.full_name, u.email,
            (to_jsonb(c) ->> 'default_trainer_id') = u.id::text AS is_default
       FROM course c JOIN app_user u ON u.id = c.last_trainer_id WHERE c.id::text = $1`, [courseId])).rows[0];
  // Also the course's default trainer: they stay first in the list (putDefaultTrainerFirst).
  if (!row?.full_name || row.is_default === true) return;
  const names = splitTrainerList(row.trainers_list);
  const emailsRaw = String(row.trainers_email_list || '').trim();
  const emails = emailsRaw ? (emailsRaw.includes('|') ? emailsRaw.split('|') : emailsRaw.split(',')).map((x) => x.trim()) : [];
  const aligned = emails.length === names.length;
  const key = trainerKey(row.full_name);
  const idx = names.findIndex((n) => trainerKey(n) === key);
  if (idx === names.length - 1 && idx >= 0) return;
  const newNames = [...names.filter((_, i) => i !== idx), idx >= 0 ? names[idx] : row.full_name];
  if (aligned) {
    const newEmails = [...emails.filter((_, i) => i !== idx), idx >= 0 ? emails[idx] : (row.email || '')];
    await pool.query(`UPDATE course SET trainers_list = $2, trainers_email_list = $3 WHERE id::text = $1`,
      [courseId, newNames.join(' | '), newEmails.join(' | ')]);
  } else {
    await pool.query(`UPDATE course SET trainers_list = $2 WHERE id::text = $1`, [courseId, newNames.join(' | ')]);
  }
}

/** Set or clear (trainerId null) the course's default last trainer. The trainer must hold the Trainer role. */
export async function setCourseLastTrainer(courseId: string, trainerId: string | null): Promise<CourseTrainerRef | null> {
  await ensureCourseLastTrainerSchema();
  let trainer: CourseTrainerRef | null = null;
  if (trainerId) {
    trainer = (await pool.query(
      `SELECT u.id::text AS id, u.full_name AS name, u.email FROM app_user u
        WHERE u.id::text = $1 AND EXISTS (SELECT 1 FROM user_role_map m WHERE m.user_id = u.id AND m.role = 'Trainer')`,
      [trainerId])).rows[0] || null;
    if (!trainer) throw new Error('That user is not a trainer');
  }
  const done = await pool.query(`UPDATE course SET last_trainer_id = $2, updated_at = NOW() WHERE id::text = $1`, [courseId, trainerId]);
  if (!done.rowCount) throw new Error('Course not found');
  if (trainer) await putLastTrainerLast(courseId);
  return trainer;
}
