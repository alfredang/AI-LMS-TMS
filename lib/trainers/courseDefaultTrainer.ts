import fs from 'fs';
import path from 'path';
import pool from '../db';
import { runHasLearnersSql } from '../class/confirmedClassRule';

let ensured: Promise<void> | null = null;

/** Start of the database comment default_trainer_is_invited.sql leaves on the function. */
export const DEFAULT_TRAINER_INVITED_MARK = 'default-trainer-invited';

/**
 * Lazily applies database/migrations/add_course_default_trainer.sql (column + trigger)
 * and then confirmed_class_needs_learners.sql (a class is Confirmed only with learners,
 * lib/class/confirmedClassRule.ts), and last default_trainer_is_invited.sql: the default
 * trainer is never put on a class without asking, they get the first invitation (user
 * rule, 2026-12-17). Migrations are not run on deploy, so the API self-heals the schema
 * once per process; the invitation flow calls this before it invites.
 */
export function ensureCourseDefaultTrainerSchema(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const col = await pool.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'course' AND column_name = 'default_trainer_id'`
      );
      const trg = await pool.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'trg_apply_course_default_trainer' AND NOT tgisinternal`
      );
      const guard = await pool.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'trg_course_run_confirm_needs_learners' AND NOT tgisinternal`
      );
      const dir = path.join(process.cwd(), 'database', 'migrations');
      const invited = async () => {
        const fn = await pool.query(
          `SELECT COALESCE(obj_description(p.oid, 'pg_proc'), '') AS note
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'apply_course_default_trainer_to_run'`
        );
        // No such function: the tenant has no default-trainer trigger, so nothing assigns anyone.
        if (!fn.rowCount || String(fn.rows[0].note).startsWith(DEFAULT_TRAINER_INVITED_MARK)) return;
        await pool.query(fs.readFileSync(path.join(dir, 'default_trainer_is_invited.sql'), 'utf8'));
        console.log('[courseDefaultTrainer] default trainer is now invited, not assigned (default_trainer_is_invited.sql)');
      };
      if (col.rowCount && trg.rowCount && guard.rowCount) return invited();
      if (!col.rowCount || !trg.rowCount) {
        await pool.query(fs.readFileSync(path.join(dir, 'add_course_default_trainer.sql'), 'utf8'));
      }
      // Always after the file above: it must never leave the old auto-confirm in place.
      await pool.query(fs.readFileSync(path.join(dir, 'confirmed_class_needs_learners.sql'), 'utf8'));
      console.log('[courseDefaultTrainer] schema ensured (default trainer + confirmed-needs-learners rule)');
      // Always last: the files above define the function with the old assignment in it.
      await invited();
    })().catch(err => { ensured = null; throw err; });
  }
  return ensured;
}

export interface TrainerOption { id: string; name: string; email: string }

/** Active trainers (Trainer role, profile not Inactive) for the picker. */
export async function listTrainerOptions(): Promise<TrainerOption[]> {
  const r = await pool.query(
    `SELECT DISTINCT u.id, u.full_name AS name, u.email
       FROM app_user u
       JOIN user_role_map m ON m.user_id = u.id AND m.role = 'Trainer'
       LEFT JOIN trainer_profile tp ON tp.user_id = u.id
      WHERE COALESCE(tp.status::text, 'Active') <> 'Inactive'
        AND u.email IS NOT NULL
      ORDER BY u.full_name ASC`
  );
  return r.rows;
}

/**
 * Upcoming (not ended), non-cancelled runs of a course with no trainer at all and
 * with learners: a class with no learners gets no trainer (confirmedClassRule.ts).
 */
export async function listUnassignedUpcomingRuns(courseId: string): Promise<{ id: string; course_run_id: string; start_date: string }[]> {
  const r = await pool.query(
    `SELECT cr.id, cr.course_run_id, to_char(cr.start_date, 'YYYY-MM-DD') AS start_date
       FROM course_run cr
      WHERE cr.course_id = $1
        AND (cr.end_date IS NULL OR cr.end_date >= CURRENT_DATE)
        AND cr.class_status IS DISTINCT FROM 'Cancelled'
        AND cr.assigned_trainer_id IS NULL
        AND cr.tpg_assigned_trainer_id IS NULL
        AND NULLIF(BTRIM(COALESCE(cr.assigned_trainer_name, '')), '') IS NULL
        AND NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NULL
        AND NOT EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = cr.id)
        AND ${runHasLearnersSql('cr')}
      ORDER BY cr.start_date`,
    [courseId]
  );
  return r.rows;
}

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/**
 * Keeps the course's default trainer at position 1 of the approved trainer list
 * (course.trainers_list, with trainers_email_list kept aligned), adding them when
 * missing. No-op when the course has no default trainer or the column does not exist
 * yet. Safe to call inside a transaction (pass the client).
 */
export async function putDefaultTrainerFirst(courseId: string, db: Queryable = pool): Promise<void> {
  const col = await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'course' AND column_name = 'default_trainer_id'`
  );
  if (!col.rows.length) return;
  const r = await db.query(
    `SELECT c.trainers_list, c.trainers_email_list, u.full_name, u.email
       FROM course c JOIN app_user u ON u.id = c.default_trainer_id
      WHERE c.id = $1`, [courseId]
  );
  const row = r.rows[0];
  if (!row?.full_name) return;

  const split = (raw: string | null) => {
    const s = String(raw || '').trim();
    if (!s) return [] as string[];
    return (s.includes('|') ? s.split('|') : s.split(',')).map(x => x.trim());
  };
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const names = split(row.trainers_list).filter(Boolean);
  const emailsRaw = split(row.trainers_email_list);
  const aligned = emailsRaw.length === names.length;
  const emails = aligned ? emailsRaw : [];

  const target = norm(row.full_name);
  const idx = names.findIndex(n => norm(n) === target);
  if (idx === 0) return;

  let newNames: string[];
  let newEmails: string[] = emails;
  if (idx > 0) {
    newNames = [names[idx], ...names.filter((_, i) => i !== idx)];
    if (aligned) newEmails = [emails[idx], ...emails.filter((_, i) => i !== idx)];
  } else {
    newNames = [row.full_name, ...names];
    if (aligned) newEmails = [row.email || '', ...emails];
  }

  if (aligned) {
    await db.query(
      `UPDATE course SET trainers_list = $2, trainers_email_list = $3 WHERE id = $1`,
      [courseId, newNames.join(' | '), newEmails.join(' | ')]
    );
  } else {
    await db.query(`UPDATE course SET trainers_list = $2 WHERE id = $1`, [courseId, newNames.join(' | ')]);
  }
}
