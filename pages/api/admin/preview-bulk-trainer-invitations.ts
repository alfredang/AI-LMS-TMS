import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@lib/db';
import { normalizeTrainerName } from '@/lib/trainerInvitations';
import { rankedTrainersToInvite } from '@/lib/trainers/approvedTrainerStats';
import { ensureCourseLastTrainerSchema } from '@/lib/trainers/courseLastTrainer';
import { remainingStages, type StageTrainer } from '@/lib/trainers/invitationStageRule';
import { lastTrainerInvitationSql, TRAINER_INVITATION_WINDOW_DAYS } from '@/lib/trainers/trainerInvitationTriggerRule';

/**
 * GET /api/admin/preview-bulk-trainer-invitations
 *
 * Returns a preview of which course runs would receive trainer invitations
 * if the bulk send were triggered. Shows the trainer or trainers of the next stage per run
 * without actually sending anything.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    // Read window from scheduler_config (same as the auto-send sweep)
    let windowDays = TRAINER_INVITATION_WINDOW_DAYS;
    try {
      const cfgRes = await pool.query(
        `SELECT days_in_advance FROM scheduler_config WHERE id = 'auto_send_trainer_invitations' LIMIT 1`
      );
      const n = cfgRes.rows[0]?.days_in_advance;
      if (typeof n === 'number' && n > 0) windowDays = n;
    } catch { /* table may not exist */ }

    // Optional date range from query params (override the default window)
    const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : null;
    const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : null;

    // Eligible course runs: upcoming, no local trainer assigned
    const eligibleRes = await pool.query(
      `SELECT cr.id, cr.course_run_id, cr.start_date, cr.end_date,
              c.title AS course_title, c.course_code, c.trainers_list, c.id::text AS course_uuid,
              COALESCE(enr.cnt, 0)::int AS confirmed_enrolments
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS cnt FROM enrollment e WHERE e.course_run_id = cr.id AND e.enrolment_status = 'Confirmed'
       ) enr ON true
       WHERE cr.start_date >= COALESCE($2::date, CURRENT_DATE)
         AND cr.start_date <= COALESCE($3::date, CURRENT_DATE + ($1::int * INTERVAL '1 day'))
         AND NOT EXISTS (
           SELECT 1 FROM course_run_trainer crt WHERE crt.course_run_id = cr.id
         )
       ORDER BY cr.start_date ASC`,
      [windowDays, dateFrom, dateTo]
    );

    if (eligibleRes.rows.length === 0) {
      return res.status(200).json({ success: true, preview: [], windowDays });
    }

    const courseRunIds = eligibleRes.rows.map(r => r.id);

    // Who was already invited for each class, and whose invitation is still out
    await ensureCourseLastTrainerSchema();
    const invitationsOf = new Map<string, Array<{ name: string; status: string; last: boolean }>>();
    const invRes = await pool.query(
      `SELECT ti.course_run_id::text AS run, ti.trainer_name, ti.status, ${lastTrainerInvitationSql('ti')} AS last_trainer
         FROM trainer_invitation ti WHERE ti.course_run_id = ANY($1::uuid[]) AND ti.status NOT IN ('reset', 'closed')`,
      [courseRunIds]
    ).catch(() => ({ rows: [] as any[] }));
    for (const r of invRes.rows) {
      invitationsOf.set(r.run, [...(invitationsOf.get(r.run) || []), { name: r.trainer_name, status: r.status, last: r.last_trainer === true }]);
    }

    // Each course's approved trainers in ranked order
    const rankedOf = new Map<string, StageTrainer[]>();
    for (const row of eligibleRes.rows) {
      if (!rankedOf.has(row.course_uuid)) rankedOf.set(row.course_uuid, await rankedTrainersToInvite(row.course_uuid, row.trainers_list));
    }

    // Resolve trainer emails in bulk
    const allTrainerNames = new Set<string>([...rankedOf.values()].flat().map((t) => t.name.toLowerCase()));
    const trainerEmailMap = new Map<string, { full_name: string; email: string }>();
    if (allTrainerNames.size > 0) {
      const trainerRes = await pool.query(
        `SELECT DISTINCT ON (LOWER(au.full_name))
                au.full_name,
                COALESCE(NULLIF(au.email, ''), NULLIF(au.secondary_email, '')) AS email
         FROM app_user au
         JOIN user_role_map urm ON urm.user_id = au.id
         WHERE urm.role = 'Trainer'
           AND LOWER(au.full_name) = ANY($1::text[])
         ORDER BY LOWER(au.full_name), au.created_at ASC`,
        [Array.from(allTrainerNames)]
      );
      for (const row of trainerRes.rows) {
        if (row.email) {
          trainerEmailMap.set(normalizeTrainerName(row.full_name), {
            full_name: row.full_name,
            email: row.email,
          });
        }
      }
    }

    // The stage the sender would invite next (lib/trainers/invitationStageRule.ts): one trainer, or
    // every trainer of the stage. Schedule conflicts are checked when it is sent, not here.
    const preview = eligibleRes.rows.map(row => {
      const ranked = rankedOf.get(row.course_uuid) || [];
      const invitations = invitationsOf.get(row.id) || [];
      const pending = invitations.filter((i) => i.status === 'pending');
      let next: Array<{ full_name: string; email: string }> = [];
      let reason = '';
      if (ranked.length === 0) {
        reason = 'No approved trainers on course';
      } else if (pending.length > 0) {
        reason = `Already has pending invitation: ${pending.map((i) => i.name).join(', ')}`;
      } else {
        for (const group of remainingStages(ranked, invitations.map((i) => i.name), invitations.some((i) => i.last))) {
          next = group.names.map((n) => trainerEmailMap.get(normalizeTrainerName(n))).filter((t): t is { full_name: string; email: string } => !!t);
          if (next.length > 0) break;
        }
        if (next.length === 0) reason = 'All trainers invited or unresolvable';
      }

      return {
        courseRunUuid: row.id,
        courseRunId: row.course_run_id,
        courseTitle: row.course_title,
        courseCode: row.course_code,
        startDate: row.start_date,
        nextTrainer: next.map((t) => t.full_name).join(', '),
        nextEmail: next.map((t) => t.email).join(', '),
        reason,
        confirmedEnrolments: row.confirmed_enrolments,
        canSend: next.length > 0,
      };
    });

    return res.status(200).json({ success: true, preview, windowDays });
  } catch (err) {
    console.error('❌ preview-bulk-trainer-invitations error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Unknown error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
