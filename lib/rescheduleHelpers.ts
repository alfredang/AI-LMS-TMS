/**
 * Shared reschedule logic — LMS readiness check + calendar readiness + full flow execution.
 *
 * Execution order (TPG first so external system is the commit point):
 *   1. TPG repoint  — move the SSG enrolment reference to the target run
 *   2. LMS move     — UPDATE enrollment.course_run_id to target
 *   3. GCal move    — remove learner from current run events, add to target run events
 *
 * executeRescheduleFlow accepts a previousResult so retries can skip already-completed steps.
 *
 * Used by:
 *   pages/api/admin/reschedule-request-readiness.ts     (UI preflight — LMS + calendar)
 *   pages/api/admin/action-reschedule-request.ts        (manual approve + retry)
 *   pages/api/external/reschedule-request.ts            (auto-approve at ingestion)
 *   pages/api/external/auto-approve-reschedule-requests (daily cron — pending + failed retry)
 */

import { patchRunAttendee } from './calendar/runAttendees';
import { repointEnrolmentPreMove } from './ssg/mutateEnrolmentForLearner';
import { enrolAgainAfterClassCancelled, reEnrolOnNewRun, findWaitingPlace } from './reschedule/reEnrolOnNewRun';
import { cancelledWithClassSql, runNotReadyOnTpg, shouldReEnrol } from './reschedule/rescheduleRequestRule';

type QueryFn = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

// ── Sibling-run date-collision check (session/day reschedule) ─────────────────

export interface SiblingRunConflict {
  course_run_id: string;
  matched_dates: string[]; // YYYY-MM-DD
}

/**
 * Exact-date-match check: does any OTHER active run of the same course already have a
 * session on one of the dates a session/day reschedule is about to move onto?
 * Soft warning only — the caller still executes the move and surfaces this so the agent
 * can ask the user whether they meant to consolidate into that sibling run instead.
 */
export async function checkSiblingRunDateConflicts(
  courseId: string,
  excludeRunUuid: string,
  datesYmd: string[], // YYYY-MM-DD
  query: QueryFn
): Promise<SiblingRunConflict[]> {
  const datesCompact = [...new Set(datesYmd.map((d) => d.replace(/-/g, '')))];
  if (datesCompact.length === 0) return [];

  const rows = await query(
    `SELECT cr2.course_run_id, array_agg(DISTINCT cs2.start_date ORDER BY cs2.start_date) AS matched_dates
       FROM course_session cs2
       JOIN course_run cr2 ON cr2.id = cs2.course_run_id
      WHERE cr2.course_id = $1
        AND cr2.id <> $2
        AND cs2.start_date = ANY($3::text[])
        AND COALESCE(cs2.deleted, false) = false
        AND LOWER(COALESCE(cr2.class_status::text, '')) <> 'cancelled'
      GROUP BY cr2.course_run_id`,
    [courseId, excludeRunUuid, datesCompact]
  );

  return rows.rows.map((r: any) => ({
    course_run_id: r.course_run_id as string,
    matched_dates: (r.matched_dates as string[]).map((d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`),
  }));
}

export interface LmsReadinessResult {
  canApprove: boolean;
  blockers: string[];
  warnings: string[];
  lms: {
    current_enrolment_found: boolean;
    target_in_lms: boolean;
    same_course: boolean;
    target_not_cancelled: boolean;
    has_sessions: boolean;
    no_conflict: boolean;
    same_run: boolean;
  };
}

/** The learner has no active place on this class, and their enrolment was cancelled together with it. */
async function enrolmentCancelledWithClass(runUuid: string, email: string, query: QueryFn): Promise<boolean> {
  const mine = `e.course_run_id = $2 AND (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))`;
  const r = await query(
    `SELECT 1 FROM enrollment e
       JOIN course_run cr ON cr.id = e.course_run_id
       LEFT JOIN app_user u ON u.id = e.user_id
      WHERE ${mine} AND ${cancelledWithClassSql()}
        AND NOT EXISTS (SELECT 1 FROM enrollment a WHERE a.course_run_id = e.course_run_id AND a.user_id = e.user_id
                          AND LOWER(COALESCE(a.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn'))
      LIMIT 1`,
    [email, runUuid]
  );
  return r.rows.length > 0;
}

/**
 * Run all LMS-side readiness checks for a reschedule request.
 * Returns canApprove=true only when there are zero hard blockers.
 * Does NOT hit SSG/TPG — call-site handles that separately.
 */
export async function checkLmsReadiness(
  rr: { current_run_id: string | null; target_run_id: string | null; learner_email: string },
  query: QueryFn,
  /** reEnrolIfRefused: the caller can make a new enrolment, so one cancelled with its class is not a blocker. */
  opts: { reEnrolIfRefused?: boolean } = {}
): Promise<LmsReadinessResult> {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const lms = {
    current_enrolment_found: false,
    target_in_lms: false,
    same_course: false,
    target_not_cancelled: false,
    has_sessions: false,
    no_conflict: false,
    same_run: false,
  };

  if (!rr.current_run_id || !rr.target_run_id) {
    blockers.push('Request is missing a current or target run id — cannot auto-move (manual move required).');
    return { canApprove: false, blockers, warnings, lms };
  }

  // Guard: same source and target run — no move possible
  if (rr.current_run_id === rr.target_run_id) {
    lms.same_run = true;
    blockers.push('current_run_id and target_run_id are the same — the learner is already on this run, no move is needed.');
    return { canApprove: false, blockers, warnings, lms };
  }

  const runs = (await query(
    `SELECT
       (SELECT id        FROM course_run WHERE course_run_id = $1 LIMIT 1) AS cur_uuid,
       (SELECT course_id FROM course_run WHERE course_run_id = $1 LIMIT 1) AS cur_course,
       (SELECT id        FROM course_run WHERE course_run_id = $2 LIMIT 1) AS tgt_uuid,
       (SELECT course_id FROM course_run WHERE course_run_id = $2 LIMIT 1) AS tgt_course,
       (SELECT class_status::text FROM course_run WHERE course_run_id = $2 LIMIT 1) AS tgt_status,
       (SELECT COUNT(*) FROM course_session s
          JOIN course_run cr ON cr.id = s.course_run_id
         WHERE cr.course_run_id = $2 AND s.deleted = false
           AND s.start_date ~ '^[0-9]{8}$') AS tgt_sessions`,
    [rr.current_run_id, rr.target_run_id]
  )).rows[0];

  const curUuid = runs.cur_uuid as string | null;
  const tgtUuid = runs.tgt_uuid as string | null;

  lms.target_in_lms = !!tgtUuid;
  if (!tgtUuid) blockers.push(`Target run ${rr.target_run_id} not found in the LMS.`);
  if (!curUuid) blockers.push(`Current run ${rr.current_run_id} not found in the LMS.`);

  lms.same_course = !!(runs.cur_course && runs.tgt_course && runs.cur_course === runs.tgt_course);
  if (curUuid && tgtUuid && !lms.same_course) {
    blockers.push('Target run belongs to a different course than the current run.');
  }

  lms.target_not_cancelled = !!tgtUuid && String(runs.tgt_status || '').toLowerCase() !== 'cancelled';
  if (tgtUuid && !lms.target_not_cancelled) blockers.push('Target run is cancelled in the LMS.');

  lms.has_sessions = Number(runs.tgt_sessions || 0) > 0;
  if (tgtUuid && !lms.has_sessions) blockers.push('Target run has no active sessions in the LMS.');

  // On the new class already, its TPGateway enrolment still to be made: the request goes on, it is no conflict.
  const waiting = opts.reEnrolIfRefused && curUuid && tgtUuid ? await findWaitingPlace(tgtUuid, curUuid, rr.learner_email) : null;

  if (curUuid) {
    const enrol = await query(
      `SELECT e.id FROM enrollment e
         LEFT JOIN app_user u ON u.id = e.user_id
        WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
          AND e.course_run_id = $2
          AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')
        LIMIT 1`,
      [rr.learner_email, curUuid]
    );
    lms.current_enrolment_found = enrol.rows.length > 0;
    if (!lms.current_enrolment_found && opts.reEnrolIfRefused && await enrolmentCancelledWithClass(curUuid, rr.learner_email, query)) {
      lms.current_enrolment_found = true;
      warnings.push(`Class ${rr.current_run_id} and the learner's enrolment were cancelled: a new TPGateway enrolment is made on ${rr.target_run_id}.`);
    }
    if (!lms.current_enrolment_found && waiting) {
      lms.current_enrolment_found = true;
      warnings.push(`The learner is already on ${rr.target_run_id}: only the TPGateway enrolment is still to be made.`);
    }
    if (!lms.current_enrolment_found) {
      blockers.push(`No active enrollment found for ${rr.learner_email} in the current run.`);
    }
  }

  if (tgtUuid) {
    const conflict = await query(
      `SELECT e.id FROM enrollment e
         LEFT JOIN app_user u ON u.id = e.user_id
        WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
          AND e.course_run_id = $2
        LIMIT 1`,
      [rr.learner_email, tgtUuid]
    );
    lms.no_conflict = !!waiting || conflict.rows.length === 0;
    if (!lms.no_conflict) blockers.push('Learner is already enrolled in the target run.');
  }

  // Advisory: assessment submissions on the source run (not a blocker, but agent should warn user)
  if (curUuid) {
    const subs = await query(
      `SELECT (
         (SELECT COUNT(*)::int FROM link_assessment_submission las
            LEFT JOIN app_user u ON u.id = las.user_id
           WHERE (LOWER(u.email) = LOWER($1) OR LOWER(COALESCE(las.user_id::text,'')) = LOWER($1))
             AND las.course_run_id = $2)
         + (SELECT COUNT(*)::int FROM submission s JOIN enrollment e ON e.id = s.enrollment_id
              LEFT JOIN app_user u ON u.id = e.user_id
             WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
               AND e.course_run_id = $2)
       ) AS total`,
      [rr.learner_email, curUuid]
    );
    const subCount = Number(subs.rows[0]?.total ?? 0);
    if (subCount > 0) {
      warnings.push(`Learner has ${subCount} assessment submission(s) on the source run. Moving them will not transfer these submissions — they stay associated with the source run.`);
    }
  }

  // Advisory: target run end_date is in the past
  if (tgtUuid) {
    const past = await query(
      `SELECT end_date < CURRENT_DATE AS is_past FROM course_run WHERE id = $1`,
      [tgtUuid]
    );
    if (past.rows[0]?.is_past) {
      warnings.push(`Target run ended before today. SSG/TPGateway may reject an enrolment re-point to a completed run.`);
    }
  }

  return { canApprove: blockers.length === 0, blockers, warnings, lms };
}

// ── Calendar readiness ────────────────────────────────────────────────────────

export interface CalendarReadinessResult {
  canSync: boolean;
  blockers: string[];
  target_has_calendar: boolean;
  current_has_calendar: boolean;
}

/**
 * Check whether both runs have Google Calendar events in course_run_calendar_event.
 * A missing target calendar event is a hard blocker (we can't add the learner).
 * A missing current calendar event is not a hard blocker (learner just won't be
 * removed from an old event, which is acceptable).
 */
export async function checkCalendarReadiness(
  rr: { current_run_id: string | null; target_run_id: string | null },
  query: QueryFn
): Promise<CalendarReadinessResult> {
  let target_has_calendar = false;
  let current_has_calendar = false;
  const blockers: string[] = [];

  if (!rr.target_run_id) {
    blockers.push('Target run ID is missing — cannot check calendar readiness.');
    return { canSync: false, blockers, target_has_calendar, current_has_calendar };
  }

  try {
    const row = (await query(
      `SELECT
         (SELECT COUNT(*)::int FROM course_run_calendar_event cce
            JOIN course_run cr ON cr.id = cce.course_run_id
           WHERE cr.course_run_id = $1) AS cur_events,
         (SELECT COUNT(*)::int FROM course_run_calendar_event cce
            JOIN course_run cr ON cr.id = cce.course_run_id
           WHERE cr.course_run_id = $2) AS tgt_events`,
      [rr.current_run_id || '', rr.target_run_id]
    )).rows[0];

    current_has_calendar = Number(row?.cur_events || 0) > 0;
    target_has_calendar  = Number(row?.tgt_events || 0) > 0;

    if (!target_has_calendar) {
      blockers.push(
        `Target run ${rr.target_run_id} has no Google Calendar event yet — ` +
        `create the calendar event for this run before approving.`
      );
    }
  } catch (e: any) {
    blockers.push(`Calendar readiness check failed: ${e?.message || 'database error'}`);
  }

  return { canSync: blockers.length === 0, blockers, target_has_calendar, current_has_calendar };
}

// ── Full reschedule flow ──────────────────────────────────────────────────────

export interface RescheduleFlowResult {
  // Step 1 — TPG (external commit, happens first)
  tpg_synced: boolean;
  tpg_status: string | null;
  tpg_enrolment_ref: string | null;
  tpg_note: string;
  /** TPGateway refused the move and a new enrolment was made on the new run (tpg_status 're_enrolled'). */
  re_enrol_note?: string | null;
  /** The new course run does not take enrolments on TPGateway yet (just published): ask again later. */
  pending?: boolean;
  /** The learner is already on the new class while the enrolment waits (reEnrolOnNewRun.ts): 'new' = put there by this call. */
  held?: 'new' | 'again';
  // Step 2 — LMS
  enrollment_moved: boolean;
  enrollment_id: string | null;
  // Step 3 — Google Calendar
  calendar_synced: boolean;
  calendar_remove_status: string | null;
  calendar_add_status: string | null;
  calendar_note: string;
  // Overall
  error: string | null;
}

/**
 * Execute the full reschedule flow: TPG repoint → LMS move → GCal move.
 *
 * TPG is done FIRST so the external system is the commit point. If TPG fails,
 * nothing local changes and the request can be safely retried.
 *
 * Pass previousResult from a failed prior attempt to skip already-completed steps
 * (idempotent retry). Each step is skipped when its "done" flag is true in previousResult.
 *
 * Does NOT update the mms_reschedule_request row — caller handles that.
 */
export async function executeRescheduleFlow(
  rr: { current_run_id: string; target_run_id: string; learner_email: string },
  query: QueryFn,
  previousResult?: Partial<RescheduleFlowResult>,
  /** reEnrolIfRefused: when TPGateway refuses the move, make a new enrolment on the new run (lib/reschedule/reEnrolOnNewRun.ts). */
  opts: { reEnrolIfRefused?: boolean } = {}
): Promise<RescheduleFlowResult> {
  const result: RescheduleFlowResult = {
    tpg_synced: previousResult?.tpg_synced ?? false,
    tpg_status: previousResult?.tpg_status ?? null,
    tpg_enrolment_ref: previousResult?.tpg_enrolment_ref ?? null,
    tpg_note: previousResult?.tpg_note ?? '',
    enrollment_moved: previousResult?.enrollment_moved ?? false,
    enrollment_id: previousResult?.enrollment_id ?? null,
    calendar_synced: previousResult?.calendar_synced ?? false,
    calendar_remove_status: previousResult?.calendar_remove_status ?? null,
    calendar_add_status: previousResult?.calendar_add_status ?? null,
    calendar_note: previousResult?.calendar_note ?? '',
    error: null,
  };

  // Resolve internal UUIDs once (needed by all three steps)
  const [curRun, tgtRun] = await Promise.all([
    query(`SELECT id FROM course_run WHERE course_run_id = $1 LIMIT 1`, [rr.current_run_id]),
    query(`SELECT id FROM course_run WHERE course_run_id = $1 LIMIT 1`, [rr.target_run_id]),
  ]);
  if (curRun.rows.length === 0) { result.error = `Current run ${rr.current_run_id} not found in LMS`; return result; }
  if (tgtRun.rows.length === 0) { result.error = `Target run ${rr.target_run_id} not found in LMS`; return result; }
  const currentRunUuid = curRun.rows[0].id as string;
  const targetRunUuid  = tgtRun.rows[0].id as string;

  // ── Step 1: TPG repoint ────────────────────────────────────────────────────
  // TPG is the external commit point. If it fails, nothing local changes.
  if (!result.tpg_synced && opts.reEnrolIfRefused && (await enrolmentCancelledWithClass(currentRunUuid, rr.learner_email, query)
      || await findWaitingPlace(targetRunUuid, currentRunUuid, rr.learner_email))) {
    // The class was called off and the enrolment with it, or the learner's place is already held:
    // nothing to move, a new enrolment is made.
    const again = await enrolAgainAfterClassCancelled({
      currentRunUuid, targetRunUuid, currentRunId: rr.current_run_id, targetRunId: rr.target_run_id, email: rr.learner_email,
    });
    result.re_enrol_note = again.note;
    result.tpg_note = again.note;
    if (!again.ok) {
      result.pending = again.pending;
      result.held = again.held;
      result.error = again.note;
      return result; // Pending: the place on the new class is held. Refused: a place made now was taken away again
    }
    result.tpg_status = 're_enrolled';
    result.tpg_enrolment_ref = again.newRef ?? null;
    result.tpg_synced = true;
    result.enrollment_moved = true;
    result.enrollment_id = again.enrollmentId ?? null;
  }
  if (!result.tpg_synced) {
    const tpgResult = await repointEnrolmentPreMove(
      currentRunUuid, targetRunUuid, { email: rr.learner_email }
    );
    result.tpg_status = tpgResult.status;
    result.tpg_enrolment_ref = tpgResult.enrolmentRef ?? null;
    result.tpg_note = tpgResult.message;

    // A course run published minutes ago: neither a move nor a new enrolment is taken yet.
    if (tpgResult.status === 'error' && runNotReadyOnTpg(tpgResult.message)) {
      result.pending = true;
      result.error = `TPGateway does not take enrolments on course run ${rr.target_run_id} yet (${tpgResult.message}).`;
      return result; // Nothing changed
    }

    // skipped_no_enrolment_id = learner has no TPG enrolment; LMS move should still proceed
    if (opts.reEnrolIfRefused && shouldReEnrol(tpgResult.status)) {
      // The enrolment cannot be moved: a new one on the new run, then the old one cancelled.
      const again = await reEnrolOnNewRun({
        currentRunUuid, targetRunUuid, currentRunId: rr.current_run_id, targetRunId: rr.target_run_id,
        email: rr.learner_email, oldRef: tpgResult.enrolmentRef ?? null, refusal: tpgResult.message,
      });
      result.re_enrol_note = again.note;
      if (!again.ok) {
        result.pending = again.pending;
        result.held = again.held;
        result.error = again.note;
        return result; // The learner is back on the old class with the old enrolment
      }
      result.tpg_status = 're_enrolled';
      result.tpg_enrolment_ref = again.newRef ?? null;
      result.tpg_note = again.note;
      result.tpg_synced = true;
      result.enrollment_moved = true;
      result.enrollment_id = again.enrollmentId ?? null;
    } else if (tpgResult.status !== 'synced' && tpgResult.status !== 'skipped_no_enrolment_id') {
      result.error = `TPG repoint failed (${tpgResult.status}): ${tpgResult.message}`;
      return result; // Hard stop — nothing local has changed, safe to retry
    }
    result.tpg_synced = true;
  }

  // ── Step 2: LMS enrollment move ────────────────────────────────────────────
  if (!result.enrollment_moved) {
    const enrolRow = await query(
      `SELECT e.id FROM enrollment e
         LEFT JOIN app_user u ON u.id = e.user_id
        WHERE (LOWER(u.email) = LOWER($1) OR LOWER(e.email) = LOWER($1))
          AND e.course_run_id = $2
          AND LOWER(COALESCE(e.enrolment_status, '')) NOT IN ('admin removed', 'cancelled', 'withdrawn')
        LIMIT 1`,
      [rr.learner_email, currentRunUuid]
    );
    if (enrolRow.rows.length === 0) {
      result.error = `No active enrollment found for ${rr.learner_email} in run ${rr.current_run_id} — TPG was already updated, so LMS needs a manual fix.`;
      return result;
    }
    const enrolId = enrolRow.rows[0].id as string;
    // Remove any stale inactive enrollment in the target run to avoid a unique-key collision
    // (can happen when a learner was previously removed from the target run).
    await query(
      `DELETE FROM enrollment
        WHERE course_run_id = $1
          AND id <> $2
          AND (user_id = (SELECT user_id FROM enrollment WHERE id = $2 LIMIT 1)
               OR LOWER(COALESCE(email, '')) = LOWER($3))
          AND LOWER(COALESCE(enrolment_status, '')) IN ('admin removed', 'cancelled', 'withdrawn')`,
      [targetRunUuid, enrolId, rr.learner_email]
    );
    await query(
      `UPDATE enrollment SET course_run_id = $1, updated_at = NOW() WHERE id = $2`,
      [targetRunUuid, enrolId]
    );
    result.enrollment_moved = true;
    result.enrollment_id = enrolId;
  }

  // ── Step 3: Google Calendar move ───────────────────────────────────────────
  if (!result.calendar_synced) {
    try {
      const [removeResult, addResult] = await Promise.all([
        patchRunAttendee(currentRunUuid, rr.learner_email, 'remove'),
        patchRunAttendee(targetRunUuid,  rr.learner_email, 'add'),
      ]);
      result.calendar_remove_status = removeResult.status;
      result.calendar_add_status    = addResult.status;
      result.calendar_synced = addResult.status === 'ok';
      result.calendar_note = result.calendar_synced
        ? `Learner moved on calendar: removed from ${rr.current_run_id} (${removeResult.changed} event(s)), added to ${rr.target_run_id} (${addResult.changed} event(s)).`
        : `Calendar sync incomplete — remove: ${removeResult.status}${removeResult.reason ? ' ('+removeResult.reason+')' : ''}, add: ${addResult.status}${addResult.reason ? ' ('+addResult.reason+')' : ''}`;
    } catch (calErr: any) {
      result.calendar_synced = false;
      result.calendar_note = `Calendar sync threw: ${calErr?.message || 'unexpected error'}`;
    }
  }

  return result;
}

/** @deprecated Use executeRescheduleFlow — kept to avoid import errors during transition */
export type EnrollmentMoveResult = RescheduleFlowResult;
/** @deprecated Use executeRescheduleFlow */
export const executeEnrollmentMove = (
  rr: { current_run_id: string; target_run_id: string; learner_email: string },
  query: QueryFn
) => executeRescheduleFlow(rr, query);
