import pool from '../db';
import { ensureClassAutoCancelTable } from '../class/autoCancelEmptyClasses';
import { removeClassCalendarEvents } from '../calendar/ensureClassCalendarEvent';
import { patchRunAttendee } from '../calendar/runAttendees';
import { guardAttendedLearner } from '../enrolment/attendedCancelGuard';
import { cancelEnrolmentForLearnerOnRun } from '../ssg/mutateEnrolmentForLearner';
import { loadRunFacts } from './rescheduleRequest';
import { shouldCancelOldClass } from './rescheduleRequestRule';
import { withdrawalBlocker, type WithdrawalOutcome } from './withdrawalRequestRule';
import type { WithdrawalFollowUp } from './withdrawalFollowUpRule';
import { cancelWithdrawnLearnerSfcClaims } from './withdrawalSfcClaim';

/**
 * Class Withdrawal workflow, the WSQ half (user request 2026-12-21; rule: withdrawalRequestRule.ts).
 * The storefront (ai-mms MMD_Refund_Model_Service) asks; pages/api/external/withdrawal-request.ts
 * answers with this.
 */

const MATCH = `(LOWER(u.email) = LOWER($2) OR LOWER(e.email) = LOWER($2))`;
const INACTIVE = `('admin removed', 'cancelled', 'withdrawn')`;

export type WithdrawalResult =
  | { ok: false; blockers: string[] }
  | { ok: true; outcome: WithdrawalOutcome; startDate: string | null; endDate: string | null;
      /** For ./withdrawalFollowUp.ts; null when the learner was already off the class. */
      followUp: WithdrawalFollowUp | null };

/**
 * Take the learner off a class that has not started: their TPGateway enrolment is cancelled (user
 * rule 2026-12-21: the flow does it, not staff), the enrolment becomes Admin Removed (off the
 * class list and the Admin Calendar), the learner leaves its Google Calendar events, and a class
 * with nobody left is Cancelled with its calendar events removed (sendUpdates none: Google emails
 * nobody). A learner marked present is never removed (lib/enrolment/attendedCancelRule.ts).
 * Then the learner's SkillsFuture Credit claim, when the TMS holds its claim ID, is cancelled on SSG
 * and the learner is emailed that it was (user rule 2026-12-21; ./withdrawalSfcClaim.ts).
 * `tmsEmailsLearner`: that email is left out, because ./withdrawalFollowUp.ts tells the learner everything in one.
 * Safe to repeat: a learner already off the class answers alreadyRemoved.
 */
export async function withdrawLearner(
  courseRunId: string, email: string, form: { learnerName?: string | null; sfcClaimed?: string | null; tmsEmailsLearner?: boolean } = {},
): Promise<WithdrawalResult> {
  const run = await loadRunFacts(courseRunId);
  const rows = run ? (await pool.query(
    `SELECT e.id::text AS id, e.user_id::text AS user_id, NULLIF(TRIM(e.enrolment_id), '') AS ref,
            (LOWER(COALESCE(e.enrolment_status, '')) NOT IN ${INACTIVE}) AS active
       FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id = $1 AND ${MATCH}`,
    [run.uuid, email]
  )).rows : [];
  const active = rows.filter((r) => r.active);
  const today = (await pool.query(`SELECT to_char((NOW() AT TIME ZONE 'Asia/Singapore')::date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  const blocker = withdrawalBlocker({ found: !!run, startDate: run?.startDate ?? null, today, inClass: active.length > 0, everInClass: rows.length > 0 });
  if (blocker || !run) return { ok: false, blockers: [blocker || 'The class was not found in the LMS'] };

  const outcome: WithdrawalOutcome = { runId: courseRunId, alreadyRemoved: active.length === 0, tpg: null, calendarGuest: null, classHasLearners: true, classCancelled: false, classCalendar: null };

  let enrolmentRef: string | null = null;
  if (active.length > 0) {
    const attended = await guardAttendedLearner({ run: run.uuid, userId: active[0].user_id, email }, { what: 'remove', who: email });
    if (attended.blocked) return { ok: false, blockers: [attended.message || 'The learner attended the class'] };

    // TPGateway first, while the enrolment is still active. Never throws; a failure does not stop
    // the withdrawal, it is reported (summary + the website's alert) for staff to finish by hand.
    const tpg = await cancelEnrolmentForLearnerOnRun(run.uuid, { userId: active[0].user_id, email });
    outcome.tpg = { status: tpg.status, message: tpg.message };
    enrolmentRef = tpg.enrolmentRef || active.map((r) => r.ref).find(Boolean) || null;

    await pool.query(
      `UPDATE enrollment SET enrolment_status = 'Admin Removed', updated_at = NOW() WHERE id::text = ANY($1::text[])`,
      [active.map((r) => r.id)]
    );
    const userIds = active.map((r) => r.user_id).filter(Boolean);
    if (userIds.length) {
      await pool.query(`UPDATE app_user SET courses_updated_at = NOW() WHERE id::text = ANY($1::text[])`, [userIds]).catch(() => undefined);
    }
    try {
      const cal = await patchRunAttendee(run.uuid, email, 'remove');
      outcome.calendarGuest = cal.status === 'ok' ? `removed from ${cal.changed} event(s)` : `not removed (${cal.reason || cal.status})`;
    } catch (e) {
      outcome.calendarGuest = `not removed (${e instanceof Error ? e.message : String(e)})`;
    }
  }

  // Nobody left: the class is Cancelled the way the reschedule flow and the "Cancel Classes With No
  // Learners" job do it, so it goes back to its status if a learner joins it later.
  try {
    const after = await loadRunFacts(courseRunId);
    if (after) {
      outcome.classHasLearners = after.hasLearners;
      if (shouldCancelOldClass({ hasLearners: after.hasLearners, classStatus: after.classStatus, ended: after.ended })) {
        await ensureClassAutoCancelTable();
        const upd = await pool.query(
          `UPDATE course_run SET class_status = 'Cancelled', updated_at = NOW()
            WHERE id = $1 AND class_status IS NOT DISTINCT FROM $2`,
          [after.uuid, after.classStatus]
        );
        if (upd.rowCount) {
          await pool.query(
            `INSERT INTO class_auto_cancel (course_run_id, previous_status, cancelled_at, reinstated_at)
             VALUES ($1, $2, NOW(), NULL)
             ON CONFLICT (course_run_id) DO UPDATE
               SET previous_status = EXCLUDED.previous_status, cancelled_at = NOW(), reinstated_at = NULL`,
            [after.uuid, after.classStatus]
          );
          outcome.classCancelled = true;
          const cal = await removeClassCalendarEvents(after.uuid, { reason: 'last learner withdrew' })
            .catch((e) => ({ status: 'error', removed: 0, reason: e instanceof Error ? e.message : String(e) } as any));
          outcome.classCalendar = cal?.status === 'ok' ? `removed ${cal.removed ?? 0}` : `${cal?.status}${cal?.reason ? `: ${cal.reason}` : ''}`;
        }
      }
    }
  } catch (e) {
    console.error('[withdrawal-request] class check failed', e);
  }

  // The SkillsFuture Credit claim, last: the learner is off the class whatever SSG answers. Never throws.
  outcome.sfc = await cancelWithdrawnLearnerSfcClaims({
    runUuid: run.uuid, courseRunId, email, userId: rows.find((r) => r.user_id)?.user_id ?? null,
    learnerName: form.learnerName, startDate: run.startDate, endDate: run.endDate, formSfcClaimed: form.sfcClaimed,
  }, active.length > 0, { notifyLearner: !form.tmsEmailsLearner });
  return {
    ok: true, outcome, startDate: run.startDate, endDate: run.endDate,
    followUp: active.length > 0 ? {
      runUuid: run.uuid, enrollmentIds: active.map((r) => r.id), enrolmentRef, tpgStatus: outcome.tpg?.status || 'error', classCancelled: outcome.classCancelled,
    } : null,
  };
}
