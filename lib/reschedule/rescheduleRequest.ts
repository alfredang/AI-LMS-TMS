import pool from '../db';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import { ensureClassAutoCancelTable } from '../class/autoCancelEmptyClasses';
import {
  ensureClassCalendarEvent, removeClassCalendarEvents, storeClassMeetIfMissing, syncClassAttendees, syncExistingCalendarCourseInfo,
} from '../calendar/ensureClassCalendarEvent';
import { inviteTrainerForClassNow } from '../trainers/trainerInvitationTrigger';
import { resolveClassHasTrainerSql } from '../trainers/trainerInvitationTriggerRule';
import { cancelledWithClassSql, shouldCancelOldClass } from './rescheduleRequestRule';

/**
 * Class Reschedule workflow, the WSQ half (user request 2026-12-20). The storefront (ai-mms
 * MMD_Reschedule_Model_Service) asks; pages/api/external/reschedule-request.ts answers with these.
 */

const ACTIVE = `LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')`;
const SGT_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;

export interface RescheduleTarget { courseRunId: string; startDate: string; endDate: string | null; }
export interface LearnerClass {
  courseRunId: string; courseCode: string; courseTitle: string; startDate: string; endDate: string | null;
  targets: RescheduleTarget[];
}

/**
 * A learner's WSQ (TGS-) classes that have not started, each with the other classes of the same
 * course they can move to: starting after today, not cancelled, with sessions, and not already theirs.
 * A class that was cancelled together with the learner's enrolment is listed too, until they have
 * another class of that course: they join the new class with a new enrolment.
 */
export async function listLearnerReschedules(email: string): Promise<LearnerClass[]> {
  const mine = (await pool.query(
    `SELECT DISTINCT cr.id::text AS uuid, cr.course_id::text AS course_id, cr.course_run_id,
            c.course_code, c.title,
            to_char(cr.start_date::date, 'YYYY-MM-DD') AS start_date,
            to_char(cr.end_date::date, 'YYYY-MM-DD') AS end_date
       FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN app_user u ON u.id = e.user_id
      WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
        AND c.course_code ILIKE 'TGS-%'
        AND cr.course_run_id IS NOT NULL
        AND cr.start_date::date > ${SGT_TODAY}
        AND NOT COALESCE(cr.is_deleted, false)
        AND ((${ACTIVE} AND LOWER(COALESCE(cr.class_status::text, '')) <> 'cancelled')
          OR (${cancelledWithClassSql()} AND NOT EXISTS (
                SELECT 1 FROM enrollment o JOIN course_run ocr ON ocr.id = o.course_run_id
                 WHERE o.user_id = e.user_id AND ocr.course_id = cr.course_id AND ocr.start_date::date > ${SGT_TODAY}
                   AND NOT COALESCE(ocr.is_deleted, false)
                   AND LOWER(COALESCE(ocr.class_status::text, '')) <> 'cancelled'
                   AND LOWER(COALESCE(o.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn'))))
      ORDER BY start_date
      LIMIT 20`,
    [email]
  )).rows;
  if (mine.length === 0) return [];

  const others = (await pool.query(
    `SELECT cr.course_id::text AS course_id, cr.course_run_id,
            to_char(cr.start_date::date, 'YYYY-MM-DD') AS start_date,
            to_char(cr.end_date::date, 'YYYY-MM-DD') AS end_date
       FROM course_run cr
      WHERE cr.course_id::text = ANY($1::text[])
        AND cr.course_run_id IS NOT NULL
        AND cr.start_date::date > ${SGT_TODAY}
        AND NOT COALESCE(cr.is_deleted, false)
        AND LOWER(COALESCE(cr.class_status::text, '')) <> 'cancelled'
        AND EXISTS (SELECT 1 FROM course_session s
                     WHERE s.course_run_id = cr.id AND s.deleted = false AND s.start_date ~ '^[0-9]{8}$')
        AND NOT EXISTS (SELECT 1 FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
                         WHERE e.course_run_id = cr.id
                           AND (LOWER(u.email) = LOWER($2) OR LOWER(e.email) = LOWER($2)))
      ORDER BY cr.start_date`,
    [[...new Set(mine.map((m) => m.course_id as string))], email]
  )).rows;

  return mine.map((m) => ({
    courseRunId: m.course_run_id, courseCode: m.course_code, courseTitle: m.title,
    startDate: m.start_date, endDate: m.end_date,
    targets: others.filter((o) => o.course_id === m.course_id && o.course_run_id !== m.course_run_id)
      .map((o) => ({ courseRunId: o.course_run_id, startDate: o.start_date, endDate: o.end_date })),
  }));
}

export interface RunFacts { uuid: string; courseRunId: string; startDate: string | null; endDate: string | null; classStatus: string | null; ended: boolean; hasLearners: boolean; hasTrainer: boolean; }

/** A class by its SSG course run ID, with what the workflow needs to know about it. */
export async function loadRunFacts(courseRunId: string): Promise<RunFacts | null> {
  const hasTrainerSql = await resolveClassHasTrainerSql(pool, 'cr');
  const r = (await pool.query(
    `SELECT cr.id::text AS uuid, cr.course_run_id, cr.class_status::text AS class_status,
            to_char(cr.start_date::date, 'YYYY-MM-DD') AS start_date,
            to_char(cr.end_date::date, 'YYYY-MM-DD') AS end_date,
            (cr.end_date IS NOT NULL AND cr.end_date::date < ${SGT_TODAY}) AS ended,
            ${runHasLearnersSql('cr')} AS has_learners,
            ${hasTrainerSql} AS has_trainer
       FROM course_run cr WHERE cr.course_run_id = $1
      ORDER BY COALESCE(cr.is_deleted, false) LIMIT 1`,
    [courseRunId]
  )).rows[0];
  if (!r) return null;
  return { uuid: r.uuid, courseRunId: r.course_run_id, startDate: r.start_date, endDate: r.end_date,
    classStatus: r.class_status, ended: !!r.ended, hasLearners: !!r.has_learners, hasTrainer: !!r.has_trainer };
}

/** Is the learner an active member of this class? */
export async function learnerInRun(runUuid: string, email: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
      WHERE e.course_run_id = $1 AND (LOWER(u.email) = LOWER($2) OR LOWER(e.email) = LOWER($2)) AND ${ACTIVE} LIMIT 1`,
    [runUuid, email]
  );
  return r.rows.length > 0;
}

/**
 * The learner's SSG enrolment record follows the move. TPGateway now holds the enrolment under the
 * new course run; the TMS copy (ssg_enrolment_record) is what says a funded class has a learner
 * (runHasLearnersSql, calendarHasLearnersSql), so without this the old class never looks empty and
 * the new class is not on the Admin Calendar until the next SSG sync. Never throws.
 */
export async function moveSsgEnrolmentRecord(enrolmentRef: string | null, currentRunId: string, targetRunId: string): Promise<number> {
  if (!enrolmentRef) return 0;
  try {
    const r = await pool.query(
      `UPDATE ssg_enrolment_record r
          SET course_run_id = $3,
              start_date = COALESCE((SELECT cr.start_date::date FROM course_run cr WHERE cr.course_run_id = $3
                                      ORDER BY COALESCE(cr.is_deleted, false) LIMIT 1), r.start_date),
              updated_at = NOW()
        WHERE r.enrolment_reference = $1 AND r.course_run_id = $2`,
      [enrolmentRef, currentRunId, targetRunId]
    );
    return r.rowCount ?? 0;
  } catch (e) {
    console.error('[reschedule-request] SSG enrolment record not moved', e);
    return 0;
  }
}

/**
 * Class Creation Subflow for the new class, awaited: its ONE Google event (later days as repeat
 * dates) with ONE Meet room, its guests, then the course-info pass. Every write is sendUpdates
 * none: Google emails nobody. Returns true when the learner is a guest of the class's events.
 */
export async function settleNewClassCalendar(targetRunUuid: string): Promise<{ ok: boolean; note: string }> {
  try {
    const applied = await ensureClassCalendarEvent(targetRunUuid);
    if (applied.status !== 'ok') return { ok: false, note: `Google event not made: ${applied.reason || applied.status}` };
    if (applied.meetLink) await storeClassMeetIfMissing(targetRunUuid, applied.meetLink);
    const guests = await syncClassAttendees(targetRunUuid);
    await syncExistingCalendarCourseInfo({ courseRunId: targetRunUuid }).catch(() => undefined);
    return { ok: guests.status === 'ok' && guests.errors === 0, note: guests.status === 'ok' ? `guests added ${guests.added}` : `guests not updated: ${guests.reason || guests.status}` };
  } catch (e) {
    return { ok: false, note: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * After the move. The new class with no trainer: the Trainer Assignment event trigger invites the
 * next approved trainer. The old class with nobody left: Cancelled, and its calendar events removed
 * (sendUpdates none: Google emails nobody). The cancel is recorded like the "Cancel Classes With No
 * Learners" job's, so the class goes back to its status if a learner joins it later.
 * Never throws: the learner is already moved.
 */
export async function afterLearnerMoved(currentRunId: string, targetRunId: string): Promise<{
  targetHasTrainer: boolean; trainerInvite: string | null;
  oldClassHasLearners: boolean; oldClassCancelled: boolean; oldClassCalendar: string | null;
}> {
  const out = { targetHasTrainer: true, trainerInvite: null as string | null, oldClassHasLearners: true, oldClassCancelled: false, oldClassCalendar: null as string | null };
  try {
    const target = await loadRunFacts(targetRunId);
    if (target && !target.hasTrainer) {
      out.targetHasTrainer = false;
      const invite = await inviteTrainerForClassNow(target.uuid, 'learner rescheduled into the class');
      out.trainerInvite = invite.status || (invite.decision.invite ? 'invited' : `not sent: ${(invite.decision as any).reason ?? 'not ready'}`);
    }
  } catch (e) {
    out.trainerInvite = `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  try {
    const old = await loadRunFacts(currentRunId);
    if (old) {
      out.oldClassHasLearners = old.hasLearners;
      if (shouldCancelOldClass({ hasLearners: old.hasLearners, classStatus: old.classStatus, ended: old.ended })) {
        await ensureClassAutoCancelTable();
        const upd = await pool.query(
          `UPDATE course_run SET class_status = 'Cancelled', updated_at = NOW()
            WHERE id = $1 AND class_status IS NOT DISTINCT FROM $2`,
          [old.uuid, old.classStatus]
        );
        if (upd.rowCount) {
          await pool.query(
            `INSERT INTO class_auto_cancel (course_run_id, previous_status, cancelled_at, reinstated_at)
             VALUES ($1, $2, NOW(), NULL)
             ON CONFLICT (course_run_id) DO UPDATE
               SET previous_status = EXCLUDED.previous_status, cancelled_at = NOW(), reinstated_at = NULL`,
            [old.uuid, old.classStatus]
          );
          out.oldClassCancelled = true;
          const cal = await removeClassCalendarEvents(old.uuid, { reason: 'last learner rescheduled to another class' })
            .catch((e) => ({ status: 'error', removed: 0, reason: e instanceof Error ? e.message : String(e) } as any));
          out.oldClassCalendar = cal?.status === 'ok' ? `removed ${cal.removed ?? 0}` : `${cal?.status}${cal?.reason ? `: ${cal.reason}` : ''}`;
        }
      }
    }
  } catch (e) {
    console.error('[reschedule-request] old class check failed', e);
  }
  return out;
}
