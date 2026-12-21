import pool from '../db';
import { guardAttendedLearner } from '../enrolment/attendedCancelGuard';
import { cancelEnrolmentByRef } from '../ssg/mutateEnrolmentForLearner';
import { pushEnrolmentToSsgForLearner, type EnrolmentDetailsOverride } from '../ssg/pushEnrolmentToSsgForLearner';
import { employerFromSsgRecord } from './rescheduleRequestRule';

/**
 * Class Reschedule, when TPGateway refuses to move the enrolment (user rule 2026-12-21: "if the
 * enrollment cannot be rescheduled, then would need to create a new enrollment for the learner
 * after rescheduling"). The learner is put on the new class and a NEW TPGateway enrolment is made
 * on the new course run; only once TPGateway has accepted it is the old enrolment cancelled, so the
 * learner is never left without an enrolment. A new enrolment TPGateway refuses puts the learner
 * back on the old class with the old enrolment: nothing is changed and staff are told.
 * Never throws.
 */
export interface ReEnrolResult {
  ok: boolean;
  enrollmentId?: string;
  newRef?: string;
  oldRef?: string | null;
  /** The old TPGateway enrolment was cancelled (or there was none). */
  oldCancelled: boolean;
  note: string;
}

const ACTIVE = `LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`;

export async function reEnrolOnNewRun(input: {
  currentRunUuid: string; targetRunUuid: string; currentRunId: string; targetRunId: string;
  email: string; oldRef: string | null; refusal: string;
}): Promise<ReEnrolResult> {
  const refused = `TPGateway refused to move the enrolment (${input.refusal})`;
  try {
    const row = (await pool.query<{ id: string; user_id: string | null; enrolment_id: string | null; nric: string | null }>(
      `SELECT e.id, e.user_id::text AS user_id, e.enrolment_id, COALESCE(NULLIF(TRIM(e.nric), ''), lp.nric) AS nric
         FROM enrollment e
         LEFT JOIN app_user u ON u.id = e.user_id
         LEFT JOIN learner_profile lp ON lp.user_id = e.user_id
        WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1)) AND e.course_run_id = $2 AND ${ACTIVE}
        LIMIT 1`,
      [input.email, input.currentRunUuid]
    )).rows[0];
    if (!row) return { ok: false, oldCancelled: false, note: `${refused}, and the learner has no active enrolment on class ${input.currentRunId} in the TMS.` };
    const oldRef = input.oldRef || row.enrolment_id || null;

    // The old enrolment will be cancelled: a learner marked present is never cancelled.
    const guard = await guardAttendedLearner(
      { run: input.currentRunUuid, userId: row.user_id, email: input.email, nric: row.nric, enrolmentRef: oldRef },
      { override: false, what: 'cancel' }
    );
    if (guard.blocked) return { ok: false, oldRef, oldCancelled: false, note: `${refused}, and a new enrolment was not made: ${guard.message || 'the learner attended the class'}` };

    // An employer-sponsored enrolment needs the employer again: taken from the SSG enrolment on record.
    let details: EnrolmentDetailsOverride | undefined;
    if (oldRef) {
      const raw = (await pool.query<{ raw_data: unknown }>(
        `SELECT raw_data FROM ssg_enrolment_record WHERE enrolment_reference = $1 ORDER BY updated_at DESC LIMIT 1`, [oldRef]
      ).catch(() => ({ rows: [] as { raw_data: unknown }[] }))).rows[0]?.raw_data;
      const employer = employerFromSsgRecord(raw);
      if (employer) details = { sponsorshipType: 'Employer', employer };
    }

    // The learner on the new class, with no enrolment ID yet (a stale removed row there would collide).
    await pool.query(
      `DELETE FROM enrollment
        WHERE course_run_id = $1 AND id <> $2
          AND (user_id = (SELECT user_id FROM enrollment WHERE id = $2 LIMIT 1) OR LOWER(COALESCE(email, '')) = LOWER($3))
          AND LOWER(COALESCE(enrolment_status, '')) IN ('admin removed', 'cancelled', 'withdrawn')`,
      [input.targetRunUuid, row.id, input.email]
    );
    await pool.query(`UPDATE enrollment SET course_run_id = $1, enrolment_id = NULL, updated_at = NOW() WHERE id = $2`, [input.targetRunUuid, row.id]);

    const made = await pushEnrolmentToSsgForLearner(input.targetRunUuid, { userId: row.user_id, email: input.email }, details);
    if ((made.status !== 'synced' && made.status !== 'already_enrolled') || !made.enrolmentRef) {
      // Back as it was: the old class, the old enrolment.
      await pool.query(`UPDATE enrollment SET course_run_id = $1, enrolment_id = $2, updated_at = NOW() WHERE id = $3`, [input.currentRunUuid, row.enrolment_id, row.id]);
      return { ok: false, oldRef, oldCancelled: false, note: `${refused}, and a new enrolment on course run ${input.targetRunId} could not be made (${made.message}).` };
    }
    const newRef = made.enrolmentRef;

    // Only now the old enrolment goes.
    let oldCancelled = true;
    let cancelNote = 'there was no old TPGateway enrolment to cancel';
    if (oldRef && oldRef !== newRef) {
      const cancelled = await cancelEnrolmentByRef(oldRef, input.currentRunId);
      oldCancelled = cancelled.ok;
      cancelNote = cancelled.ok
        ? `old enrolment ${oldRef} cancelled on TPGateway`
        : `old enrolment ${oldRef} could NOT be cancelled on TPGateway (${cancelled.message}): cancel it on Reschedule & Cancel`;
    }

    // The TMS copy of the SSG enrolment: the old record becomes the new enrolment on the new run.
    if (oldRef && oldRef !== newRef) {
      await pool.query(
        `UPDATE ssg_enrolment_record r
            SET enrolment_reference = $2, course_run_id = $4,
                start_date = COALESCE((SELECT cr.start_date::date FROM course_run cr WHERE cr.course_run_id = $4
                                        ORDER BY COALESCE(cr.is_deleted, false) LIMIT 1), r.start_date),
                updated_at = NOW()
          WHERE r.enrolment_reference = $1 AND r.course_run_id = $3
            AND NOT EXISTS (SELECT 1 FROM ssg_enrolment_record x WHERE x.enrolment_reference = $2)`,
        [oldRef, newRef, input.currentRunId, input.targetRunId]
      ).catch((e) => console.error('[reschedule-request] SSG enrolment record not replaced', e));
    }

    return {
      ok: true, enrollmentId: row.id, newRef, oldRef, oldCancelled,
      note: `${refused}, so a new enrolment ${newRef} was made on course run ${input.targetRunId}; ${cancelNote}. Invoices already issued carry the old enrolment ID.`,
    };
  } catch (e) {
    return { ok: false, oldCancelled: false, note: `${refused}, and the new enrolment failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
