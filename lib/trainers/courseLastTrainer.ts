import { readFile } from 'fs/promises';
import path from 'path';
import pool from '../db';
import { splitTrainerList } from '../trainerInvitations';
import { isLastTrainerInvitation, trainerKey } from './approvedTrainerRankRule';

/**
 * The course's default last trainer (user rules, 2026-12-20 and 2026-12-25): the last
 * stage of the invitations (./invitationStageRule.ts), invited only after the default,
 * the starred and the unstarred trainers. They are reminded every 3 days until they
 * answer or the day before the class starts (user rule, 2027-01-01); then staff are alerted to source a trainer. They accept or decline: nobody is put on a class without accepting.
 *
 * One per course: the course's own (course.last_trainer_id), else the tenant's default last trainer
 * for ALL courses (training_provider.default_last_trainer_id; user rule, 2026-12-25: "add ... to be
 * Default Last Trainer for all the courses"), so a new course has one from the start.
 */
let ensured: Promise<void> | null = null;

/** database/migrations/course_last_trainer.sql and trainer_invitation_stages.sql, applied once per process (migrations do not run on deploy). */
export function ensureCourseLastTrainerSchema(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const have = await pool.query(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE (table_name = 'course' AND column_name = 'last_trainer_id')
             OR (table_name = 'training_provider' AND column_name = 'default_last_trainer_id')
             OR (table_name = 'trainer_invitation' AND column_name = 'invite_stage')
             OR (table_name = 'course' AND column_name IN ('no_last_trainer', 'reserved_trainers', 'favorite_trainers'))`);
      const columns = new Set(have.rows.map((r: any) => r.column_name));
      const tables = new Set(have.rows.filter((r: any) => !/^(no_last_trainer|reserved_trainers|favorite_trainers)$/.test(r.column_name)).map((r: any) => r.table_name));
      if (!tables.has('course')) {
        await pool.query(`ALTER TABLE course ADD COLUMN IF NOT EXISTS last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL`);
      }
      if (!tables.has('training_provider')) {
        await pool.query(`ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS default_last_trainer_id UUID REFERENCES app_user(id) ON DELETE SET NULL`);
      }
      if (!columns.has('favorite_trainers')) await pool.query(`ALTER TABLE course ADD COLUMN IF NOT EXISTS favorite_trainers TEXT`);
      if (!columns.has('no_last_trainer') || !columns.has('reserved_trainers')) {
        await pool.query(await readFile(path.join(process.cwd(), 'database/migrations/course_trainer_groups.sql'), 'utf8'));
      }
      const invitations = await pool.query(`SELECT to_regclass('public.trainer_invitation') IS NOT NULL AS present`);
      if (!tables.has('trainer_invitation') && invitations.rows[0]?.present) {
        await pool.query(`ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS last_trainer BOOLEAN NOT NULL DEFAULT false`);
        await pool.query(`ALTER TABLE trainer_invitation ADD COLUMN IF NOT EXISTS invite_stage TEXT`);
      }
    })().catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

export interface CourseTrainerRef { id: string; name: string; email: string }

/**
 * SQL (course alias `c`): the id of the default last trainer, the course's own else the tenant's.
 * A course marked no_last_trainer has no last stage (user rule, 2026-12-30, the video courses: a default
 * and starred trainers only): the tenant's default last trainer is not asked, and staff are alerted after
 * the others. A course whose last trainer is also its default trainer asks them first and again at the end.
 */
export const effectiveLastTrainerIdSql = (c = 'c') =>
  `CASE WHEN COALESCE((to_jsonb(${c}) ->> 'no_last_trainer')::boolean, false) THEN NULL
        ELSE COALESCE(${c}.last_trainer_id, (SELECT tp_last.default_last_trainer_id FROM training_provider tp_last ORDER BY tp_last.id LIMIT 1)) END`;

/** The tenant's default last trainer for all courses, or null. */
export async function tenantLastTrainer(): Promise<CourseTrainerRef | null> {
  await ensureCourseLastTrainerSchema();
  return (await pool.query(
    `SELECT u.id::text AS id, u.full_name AS name, u.email
       FROM training_provider tp JOIN app_user u ON u.id = tp.default_last_trainer_id ORDER BY tp.id LIMIT 1`)).rows[0] || null;
}

/** The user as a trainer, or an error: a default last trainer must hold the Trainer role. */
async function requireTrainer(trainerId: string): Promise<CourseTrainerRef> {
  const trainer = (await pool.query(
    `SELECT u.id::text AS id, u.full_name AS name, u.email FROM app_user u
      WHERE u.id::text = $1 AND EXISTS (SELECT 1 FROM user_role_map m WHERE m.user_id = u.id AND m.role = 'Trainer')`,
    [trainerId])).rows[0];
  if (!trainer) throw new Error('That user is not a trainer');
  return trainer;
}

/** Set or clear (null) the tenant's default last trainer for all courses. Sends no invitation. */
export async function setTenantLastTrainer(trainerId: string | null): Promise<CourseTrainerRef | null> {
  await ensureCourseLastTrainerSchema();
  const trainer = trainerId ? await requireTrainer(trainerId) : null;
  await pool.query(`UPDATE training_provider SET default_last_trainer_id = $1`, [trainerId]);
  return trainer;
}

/** The course's default last trainer (its own, else the tenant's) and default trainer; either may be null. Never throws. */
export async function courseBackupTrainers(courseId: string): Promise<{ last: CourseTrainerRef | null; defaultName: string | null; none?: boolean; own?: boolean }> {
  try {
    await ensureCourseLastTrainerSchema();
    const row = (await pool.query(
      `SELECT l.id::text AS id, l.full_name AS name, l.email, to_jsonb(c) ->> 'default_trainer_id' AS default_id,
              c.no_last_trainer AS none, c.last_trainer_id IS NOT NULL AS own
         FROM course c LEFT JOIN app_user l ON l.id = ${effectiveLastTrainerIdSql('c')}
        WHERE c.id::text = $1`, [courseId])).rows[0];
    if (!row) return { last: null, defaultName: null };
    const defaultName = row.default_id
      ? (await pool.query(`SELECT full_name FROM app_user WHERE id::text = $1`, [row.default_id])).rows[0]?.full_name || null
      : null;
    return { last: row.id ? { id: row.id, name: row.name, email: row.email } : null, defaultName, none: row.none === true, own: row.own === true };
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

/**
 * Set the course's default last trainer, clear it (trainerId null: the tenant's applies again), or give
 * the course none at all (`none`). The trainer must hold the Trainer role.
 */
export async function setCourseLastTrainer(courseId: string, trainerId: string | null, none = false): Promise<CourseTrainerRef | null> {
  await ensureCourseLastTrainerSchema();
  const trainer = trainerId ? await requireTrainer(trainerId) : null;
  const done = await pool.query(`UPDATE course SET last_trainer_id = $2, no_last_trainer = $3, updated_at = NOW() WHERE id::text = $1`, [courseId, trainerId, none && !trainerId]);
  if (!done.rowCount) throw new Error('Course not found');
  if (trainer) await putLastTrainerLast(courseId);
  return trainer;
}
