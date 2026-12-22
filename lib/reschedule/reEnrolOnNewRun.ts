import pool from '../db';
import { guardAttendedLearner } from '../enrolment/attendedCancelGuard';
import { cancelEnrolmentByRef } from '../ssg/mutateEnrolmentForLearner';
import { pushEnrolmentToSsgForLearner, type EnrolmentDetailsOverride } from '../ssg/pushEnrolmentToSsgForLearner';
import { upsertSsgEnrolmentFromLocalEnrollment } from '../services/billingSync';
import { RESCHEDULE_WAITING_SOURCE } from '../calendar/myCalendarRule';
import { cancelledWithClassSql, employerFromSsgRecord, refusedAsDoubleEnrolment, runNotReadyOnTpg, traineeFromSsgRecord } from './rescheduleRequestRule';

/**
 * Class Reschedule, when TPGateway refuses to move the enrolment (user rule 2026-12-21: "if the
 * enrollment cannot be rescheduled, then would need to create a new enrollment for the learner
 * after rescheduling"). The learner is put on the new class and a NEW TPGateway enrolment is made
 * on the new course run; only once TPGateway has accepted it is the old enrolment cancelled, so the
 * learner is never left without an enrolment. A new enrolment TPGateway refuses puts the learner
 * back on the old class with the old enrolment: nothing is changed and staff are told.
 * One exception (user rule 2026-12-21: "SSG does not allow the learner to enrolled twice to the same
 * course"): refused BECAUSE of the old enrolment, the old one is cancelled first and the new one made
 * after it; if that fails the learner's place on the new class is held and staff are told at once.
 * Never throws.
 */
export interface ReEnrolResult {
  ok: boolean;
  enrollmentId?: string;
  newRef?: string;
  oldRef?: string | null;
  /** The old TPGateway enrolment was cancelled (or there was none). */
  oldCancelled: boolean;
  /** The new course run does not take enrolments on TPGateway yet: ask again later. */
  pending?: boolean;
  /** Pending with the learner already on the new class: put there now ('new'), or by an earlier pass ('again'). */
  held?: 'new' | 'again';
  note: string;
}

const ACTIVE = `LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`;

/**
 * What TPGateway accepted on the old enrolment, from the SSG enrolment on record: the learner's name,
 * date of birth and phone, and the employer of an employer-sponsored one.
 */
async function detailsOfOldEnrolment(oldRef: string | null): Promise<EnrolmentDetailsOverride | undefined> {
  if (!oldRef) return undefined;
  const raw = (await pool.query<{ raw_data: unknown }>(
    `SELECT raw_data FROM ssg_enrolment_record WHERE enrolment_reference = $1 ORDER BY updated_at DESC LIMIT 1`, [oldRef]
  ).catch(() => ({ rows: [] as { raw_data: unknown }[] }))).rows[0]?.raw_data;
  const employer = employerFromSsgRecord(raw);
  const details: EnrolmentDetailsOverride = { ...traineeFromSsgRecord(raw), ...(employer ? { sponsorshipType: 'Employer' as const, employer } : {}) };
  return Object.keys(details).length ? details : undefined;
}

/** A stale removed or cancelled place on the new class would collide with the learner's new one. */
const CLEAR_STALE_PLACE_SQL = `DELETE FROM enrollment
  WHERE course_run_id = $1 AND id <> $2
    AND (user_id = (SELECT user_id FROM enrollment WHERE id = $2 LIMIT 1) OR LOWER(COALESCE(email, '')) = LOWER($3))
    AND LOWER(COALESCE(enrolment_status, '')) IN ('admin removed', 'cancelled', 'withdrawn')`;

export interface WaitingPlace { id: string; user_id: string; held: boolean; old_ref: string | null }

/**
 * The learner is on the new class, but their TPGateway enrolment there is still to be made: a place
 * this flow holds (RESCHEDULE_WAITING_SOURCE), or one staff made with Assign Student for a learner whose
 * old class was cancelled with the enrolment. Such a request is not finished, whatever the TMS shows.
 */
export async function findWaitingPlace(targetRunUuid: string, currentRunUuid: string, email: string): Promise<WaitingPlace | null> {
  return (await pool.query<WaitingPlace>(
    `SELECT e.id, e.user_id::text AS user_id, COALESCE(e.raw_data->>'source', '') = $4 AS held, e.raw_data->>'old_enrolment' AS old_ref
       FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id = $1 AND (LOWER(u.email) = LOWER($3) OR LOWER(e.email) = LOWER($3)) AND ${ACTIVE}
        AND NULLIF(TRIM(e.enrolment_id), '') IS NULL
        AND (e.raw_data->>'source' = $4
          OR EXISTS (SELECT 1 FROM enrollment o JOIN course_run ocr ON ocr.id = o.course_run_id
                      WHERE o.course_run_id = $2 AND o.user_id = e.user_id AND ${cancelledWithClassSql('o', 'ocr')}))
      LIMIT 1`,
    [targetRunUuid, currentRunUuid, email, RESCHEDULE_WAITING_SOURCE]
  )).rows[0] ?? null;
}

/** Hold the learner's place on the new class until TPGateway takes the enrolment. */
async function holdPlace(placeId: string, oldRef: string | null): Promise<void> {
  await pool.query(
    `UPDATE enrollment SET enrolment_id = NULL, updated_at = NOW(),
            raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('source', $2::text, 'old_enrolment', $3::text)
      WHERE id = $1`, [placeId, RESCHEDULE_WAITING_SOURCE, oldRef]);
}

/** The enrolment is made: an ordinary place again, and the TMS copy of the SSG enrolment (a funded class is on the calendars only with one). */
async function placeEnrolled(placeId: string, newRef: string): Promise<void> {
  await pool.query(`UPDATE enrollment SET raw_data = raw_data - 'source' - 'old_enrolment' WHERE id = $1 AND raw_data->>'source' = $2`, [placeId, RESCHEDULE_WAITING_SOURCE]);
  await upsertSsgEnrolmentFromLocalEnrollment(newRef)
    .catch((e) => console.error('[reschedule-request] new SSG enrolment not copied to the TMS', e));
}

/**
 * The learner has no TPGateway enrolment left to move: their class was cancelled and the enrolment
 * with it (user request 2026-12-21: run 1422856, called off, its learner then agreed to new dates),
 * or an earlier pass of this flow holds their place. The learner gets a place on the new class and a
 * new TPGateway enrolment there; the cancelled enrolment stays on the old class as it was.
 *   - The new course run takes no enrolments yet (published today): the learner STAYS on the new
 *     class, so it is on the Admin Calendar and Google Calendar and its trainer is invited, and the
 *     answer is pending: asked again, the same place gets the enrolment.
 *   - TPGateway refuses for another reason: a place made just now is taken away again; one that was
 *     there before is kept, and staff are told.
 * Never throws.
 */
export async function enrolAgainAfterClassCancelled(input: {
  currentRunUuid: string; targetRunUuid: string; currentRunId: string; targetRunId: string; email: string;
}): Promise<ReEnrolResult> {
  let madeNow: string | null = null;
  try {
    const waiting = await findWaitingPlace(input.targetRunUuid, input.currentRunUuid, input.email);
    const old = (await pool.query<{ id: string; user_id: string; enrolment_id: string | null }>(
      `SELECT e.id, e.user_id::text AS user_id, e.enrolment_id
         FROM enrollment e
         JOIN course_run cr ON cr.id = e.course_run_id
         LEFT JOIN app_user u ON u.id = e.user_id
        WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1)) AND e.course_run_id = $2 AND ${cancelledWithClassSql()}
        LIMIT 1`,
      [input.email, input.currentRunUuid]
    )).rows[0];
    if (!old && !waiting) return { ok: false, oldCancelled: false, note: `${input.email} has no enrolment on class ${input.currentRunId} in the TMS.` };
    const oldRef = old?.enrolment_id || waiting?.old_ref || null;
    const why = `The learner's enrolment${oldRef ? ` ${oldRef}` : ''} on class ${input.currentRunId} had been cancelled`;

    const details = await detailsOfOldEnrolment(oldRef);
    let placeId = waiting?.id ?? null;
    if (!placeId) {
      await pool.query(CLEAR_STALE_PLACE_SQL, [input.targetRunUuid, old.id, input.email]);
      placeId = madeNow = (await pool.query<{ id: string }>(
        `INSERT INTO enrollment (user_id, course_id, course_run_id, payment_status, assessment_status, progress_percent,
                                 course_sponsorship, enrolment_date, enrolment_status, nric, email, course_reference, training_partner_code)
         SELECT e.user_id, e.course_id, $1, e.payment_status, 'Pending', 0,
                e.course_sponsorship, NOW(), 'Confirmed', e.nric, e.email, e.course_reference, e.training_partner_code
           FROM enrollment e WHERE e.id = $2
         RETURNING id`,
        [input.targetRunUuid, old.id]
      )).rows[0].id;
    }

    const made = await pushEnrolmentToSsgForLearner(input.targetRunUuid, { userId: waiting?.user_id || old.user_id, email: input.email }, details);
    if ((made.status !== 'synced' && made.status !== 'already_enrolled') || !made.enrolmentRef) {
      if (runNotReadyOnTpg(made.message)) {
        await holdPlace(placeId, oldRef);
        madeNow = null;
        return { ok: false, oldRef, oldCancelled: true, pending: true, held: waiting?.held ? 'again' : 'new', enrollmentId: placeId,
          note: `${why}. The learner is on class ${input.targetRunId}; course run ${input.targetRunId} does not take enrolments on TPGateway yet, so the new enrolment is made once it does.` };
      }
      if (madeNow) await pool.query(`DELETE FROM enrollment WHERE id = $1`, [madeNow]);
      return { ok: false, oldRef, oldCancelled: true,
        note: `${why}, and a new enrolment on course run ${input.targetRunId} could not be made (${made.message}).${madeNow ? '' : ` The learner is on class ${input.targetRunId} with no TPGateway enrolment: staff to enrol them.`}` };
    }
    await placeEnrolled(placeId, made.enrolmentRef);
    return {
      ok: true, enrollmentId: placeId, newRef: made.enrolmentRef, oldRef, oldCancelled: true,
      note: `${why}, so a new enrolment ${made.enrolmentRef} was made on course run ${input.targetRunId}. Finance: check what the learner paid for the cancelled enrolment.`,
    };
  } catch (e) {
    if (madeNow) {
      await pool.query(`DELETE FROM enrollment WHERE id = $1 AND NULLIF(enrolment_id, '') IS NULL`, [madeNow]).catch(() => undefined);
    }
    return { ok: false, oldCancelled: true, note: `The new enrolment on course run ${input.targetRunId} failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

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

    const details = await detailsOfOldEnrolment(oldRef);

    // The learner on the new class, with no enrolment ID yet (a stale removed row there would collide).
    await pool.query(CLEAR_STALE_PLACE_SQL, [input.targetRunUuid, row.id, input.email]);
    await pool.query(`UPDATE enrollment SET course_run_id = $1, enrolment_id = NULL, updated_at = NOW() WHERE id = $2`, [input.targetRunUuid, row.id]);

    let made = await pushEnrolmentToSsgForLearner(input.targetRunUuid, { userId: row.user_id, email: input.email }, details);
    let cancelledFirst = false;
    if (made.status === 'error' && oldRef && refusedAsDoubleEnrolment(made.message)) {
      // The run takes enrolments; only the old enrolment is in the way.
      const gone = await cancelEnrolmentByRef(oldRef, input.currentRunId);
      if (gone.ok) {
        cancelledFirst = true;
        await pool.query(`UPDATE ssg_enrolment_record SET status = 'Cancelled', updated_at = NOW() WHERE enrolment_reference = $1`, [oldRef]).catch(() => undefined);
        made = await pushEnrolmentToSsgForLearner(input.targetRunUuid, { userId: row.user_id, email: input.email }, details);
        if ((made.status !== 'synced' && made.status !== 'already_enrolled') || !made.enrolmentRef) {
          await holdPlace(row.id, oldRef);
          return { ok: false, oldRef, oldCancelled: true, pending: runNotReadyOnTpg(made.message), held: 'new', enrollmentId: row.id,
            note: `${refused}; the old enrolment ${oldRef} was cancelled because SSG allows one enrolment per course, but the new one on course run ${input.targetRunId} could not be made (${made.message}). The learner is on class ${input.targetRunId} with NO TPGateway enrolment: staff to enrol them.` };
        }
      }
    }
    if ((made.status !== 'synced' && made.status !== 'already_enrolled') || !made.enrolmentRef) {
      // Back as it was: the old class, the old enrolment.
      await pool.query(`UPDATE enrollment SET course_run_id = $1, enrolment_id = $2, updated_at = NOW() WHERE id = $3`, [input.currentRunUuid, row.enrolment_id, row.id]);
      return { ok: false, oldRef, oldCancelled: false, pending: runNotReadyOnTpg(made.message), note: `${refused}, and a new enrolment on course run ${input.targetRunId} could not be made (${made.message}).` };
    }
    const newRef = made.enrolmentRef;

    // Only now the old enrolment goes.
    let oldCancelled = true;
    let cancelNote = 'there was no old TPGateway enrolment to cancel';
    if (cancelledFirst) {
      cancelNote = `old enrolment ${oldRef} cancelled on TPGateway first, because SSG allows one enrolment per course`;
    } else if (oldRef && oldRef !== newRef) {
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
            SET enrolment_reference = $2, course_run_id = $4, status = 'Confirmed',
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
