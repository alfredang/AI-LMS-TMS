import pool from '../db';
import { clearTrainerOnTpgForRun, pushTrainerToTpgForRun } from '../ssg/pushTrainerToTpgForRun';
import { patchRunAttendee } from '../calendar/runAttendees';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { inviteTrainerForClassNow } from './trainerInvitationTrigger';
import { removeFormerCohosts } from './classTrainerSetup';
import { defaultTrainerAcceptedSql, releaseDecision, type TpgAction } from './defaultTrainerAcceptRule';

/**
 * Takes a course's default trainer off every class they were put on without accepting, and invites
 * them instead (user rule, 2026-12-18; rule: ./defaultTrainerAcceptRule.ts). For each class that has
 * not started: TPGateway first (cleared, or given the class's other trainer), then the TMS (junction
 * row and the legacy assigned_trainer_* columns), the class's Google Calendar guest list
 * (sendUpdates 'none') and the trainer set-up record; the database triggers then put a class with
 * no trainer back to Pending. A class with learners gets the Trainer Assignment Subflow's next
 * invitation at once, which is the default trainer (rank 1); a class with none is invited with its
 * first learner. Every release is recorded in `default_trainer_release`. A class whose TPGateway
 * change fails is left as it is and reported.
 *
 * POST /api/external/release-default-trainers (dryRun default true).
 */

export interface ReleaseItem {
  courseRunId: string;
  runUuid: string;
  startDate: string;
  course: string;
  trainer: string;
  trainerEmail: string;
  status: string;
  hasLearners: boolean;
  tpg?: TpgAction;
  result?: string;
  invite?: string;
  calendar?: string;
  error?: string;
}

export interface ReleaseOptions {
  dryRun?: boolean;
  /** One class only (course run ID or UUID). */
  courseRunId?: string;
  /** Only classes starting on or after this day (YYYY-MM-DD); default: every class not started yet. */
  fromDate?: string;
  limit?: number;
}

async function ensureLogTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS default_trainer_release (
      id BIGSERIAL PRIMARY KEY,
      course_run_uuid UUID NOT NULL,
      course_run_id TEXT,
      trainer_id UUID,
      trainer_email TEXT,
      trainer_name TEXT,
      class_status_before TEXT,
      had_tpg_trainer BOOLEAN,
      tpg_result TEXT,
      calendar_result TEXT,
      invite_result TEXT,
      released_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
}

export async function releaseUnacceptedDefaultTrainers(opts: ReleaseOptions = {}): Promise<{
  dryRun: boolean; today: string; found: number; released: number; failed: number; kept: Record<string, number>; items: ReleaseItem[];
}> {
  const dryRun = opts.dryRun !== false;
  const limit = Math.max(1, Math.min(Number(opts.limit) || 500, 1000));
  const one = String(opts.courseRunId || '').trim();
  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.fromDate || '')) ? String(opts.fromDate) : null;

  const today = String((await pool.query(`SELECT to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYY-MM-DD') AS d`)).rows[0].d);
  const rows = (await pool.query(
    `SELECT cr.id::text AS run_uuid, cr.course_run_id, to_char(cr.start_date, 'YYYY-MM-DD') AS start_date,
            cr.class_status::text AS status, c.title AS course,
            u.id::text AS trainer_id, u.full_name AS trainer, LOWER(u.email) AS trainer_email,
            (COALESCE(cr.is_deleted, false) OR cr.class_status::text = 'Cancelled') AS cancelled,
            ${defaultTrainerAcceptedSql('cr', 'u')} AS accepted,
            EXISTS (SELECT 1 FROM course_run_trainer o WHERE o.course_run_id = cr.id
                      AND NOT (o.trainer_id = u.id OR LOWER(COALESCE(o.trainer_email, '')) = LOWER(u.email))) AS other_trainer,
            CASE WHEN NULLIF(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, '')), '') IS NULL
                      AND cr.tpg_assigned_trainer_id IS NULL AND cr.tpg_assigned_trainer_email IS NULL THEN NULL
                 ELSE (cr.tpg_assigned_trainer_id = u.id
                       OR LOWER(COALESCE(cr.tpg_assigned_trainer_email, '')) = LOWER(u.email)
                       OR LOWER(BTRIM(COALESCE(cr.tpg_assigned_trainer_name, ''))) = LOWER(BTRIM(u.full_name)))
            END AS tpg_is_default,
            ${runHasLearnersSql('cr')} AS has_learners
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id
       JOIN app_user u ON u.id = c.default_trainer_id
      WHERE (EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = cr.id
                       AND (t.trainer_id = u.id OR LOWER(COALESCE(t.trainer_email, '')) = LOWER(u.email)))
             OR cr.assigned_trainer_id = u.id
             OR LOWER(COALESCE(cr.assigned_trainer_email, '')) = LOWER(u.email))
        AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
        AND ($1 = '' OR cr.id::text = $1 OR cr.course_run_id = $1)
        AND ($2::date IS NULL OR cr.start_date >= $2::date)
      ORDER BY cr.start_date, cr.course_run_id
      LIMIT $3`,
    [one, fromDate, limit]
  )).rows;

  const kept: Record<string, number> = {};
  const items: ReleaseItem[] = [];
  if (!dryRun) await ensureLogTable();

  for (const r of rows) {
    const d = releaseDecision({
      startDate: r.start_date, today, cancelledOrDeleted: r.cancelled, accepted: r.accepted,
      otherTrainerOnClass: r.other_trainer, tpgTrainerIsDefault: r.tpg_is_default,
    });
    if (!d.release) { kept[d.reason] = (kept[d.reason] || 0) + 1; continue; }
    const item: ReleaseItem = {
      courseRunId: r.course_run_id, runUuid: r.run_uuid, startDate: r.start_date, course: r.course,
      trainer: r.trainer, trainerEmail: r.trainer_email, status: r.status, hasLearners: r.has_learners, tpg: d.tpg,
    };
    items.push(item);
    if (dryRun) { item.result = 'would_release'; continue; }

    try {
      // 1. TPGateway first: a class whose TPGateway trainer cannot be cleared keeps its trainer.
      let tpgResult = 'unchanged';
      if (d.tpg === 'clear') {
        const t = await clearTrainerOnTpgForRun(r.run_uuid);
        if (t.status === 'error') throw new Error(`TPGateway: ${t.message}`);
        tpgResult = t.status;
      }
      // 2. The TMS.
      await pool.query(
        `DELETE FROM course_run_trainer WHERE course_run_id = $1::uuid AND (trainer_id = $2::uuid OR LOWER(COALESCE(trainer_email, '')) = $3)`,
        [r.run_uuid, r.trainer_id, r.trainer_email]);
      await pool.query(
        `UPDATE course_run SET assigned_trainer_id = NULL, assigned_trainer_name = NULL, assigned_trainer_email = NULL, updated_at = NOW()
          WHERE id = $1::uuid AND (assigned_trainer_id = $2::uuid OR LOWER(COALESCE(assigned_trainer_email, '')) = $3)`,
        [r.run_uuid, r.trainer_id, r.trainer_email]);
      if (d.tpg === 'push_other') {
        const t = await pushTrainerToTpgForRun(r.run_uuid);
        tpgResult = `push_other:${t.status}`;
      }
      // Off the class's Google Meet co-hosts, while the record still says they are one; a removal
      // Google refused keeps its record, so the hourly set-up job tries again.
      await removeFormerCohosts({ runUuid: r.run_uuid }).catch(() => []);
      await pool.query(`DELETE FROM class_trainer_setup WHERE course_run_uuid = $1::uuid AND LOWER(trainer_email) = $2
                           AND COALESCE(cohost_status, '') NOT IN ('added', 'cohost')`, [r.run_uuid, r.trainer_email])
        .catch(() => undefined); // table exists only where the set-up job has run
      // 3. Google Calendar guest list, no notice to anyone.
      const cal = await patchRunAttendee(r.run_uuid, r.trainer_email, 'remove').catch((e) => ({ status: 'error', reason: e?.message } as any));
      item.calendar = cal.status === 'ok' ? `removed from ${cal.changed} event(s)` : `${cal.status}${cal.reason ? `: ${cal.reason}` : ''}`;
      // 4. Ask instead: the default trainer is rank 1, so a class with learners invites them now.
      const inv = await inviteTrainerForClassNow(r.run_uuid, 'default trainer released (not accepted)');
      item.invite = inv.status || (inv.decision.invite ? 'sent' : inv.decision.reason);
      item.result = 'released';
      await pool.query(
        `INSERT INTO default_trainer_release (course_run_uuid, course_run_id, trainer_id, trainer_email, trainer_name,
                                              class_status_before, had_tpg_trainer, tpg_result, calendar_result, invite_result)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10)`,
        [r.run_uuid, r.course_run_id, r.trainer_id, r.trainer_email, r.trainer, r.status, r.tpg_is_default === true,
         tpgResult, item.calendar, item.invite]);
      console.log(`[releaseDefaultTrainers] run ${r.course_run_id}: ${r.trainer} released (TPG ${tpgResult}; invite ${item.invite})`);
    } catch (e) {
      item.result = 'failed';
      item.error = e instanceof Error ? e.message : String(e);
      console.warn(`[releaseDefaultTrainers] run ${r.course_run_id}: ${item.error}`);
    }
  }

  return {
    dryRun, today, found: rows.length,
    released: items.filter((i) => i.result === 'released' || i.result === 'would_release').length,
    failed: items.filter((i) => i.result === 'failed').length,
    kept, items,
  };
}
