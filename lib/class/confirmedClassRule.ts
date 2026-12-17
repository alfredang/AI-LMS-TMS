/**
 * A class is Confirmed only when it has learners (user rule, 2026-12-09) and a
 * trainer (user rule, 2026-12-17).
 *
 * A class that has not ended is Confirmed only when it has a trainer AND a learner.
 * With no learner it is Pending, and on its start date the job
 * auto_cancel_empty_classes cancels it (./emptyClassRule.ts). No learners also means
 * no trainer: the trainer invitation job waits for a confirmed enrolment, and the
 * course's default trainer gets the first invitation when the first learner joins
 * (they accept or decline; nobody is assigned without asking, 2026-12-17). Cancelled and Unconfirmed are set by people and never derived.
 *
 * A learner is any of: an enrolment that is not Admin Removed / Withdrawn /
 * Cancelled, a learner marked present, an SSG enrolment record that is not
 * Cancelled / Withdrawn, or a self-registration request. The database holds the
 * rule so that every writer obeys it (database/migrations/
 * confirmed_class_needs_learners.sql): `public.course_run_has_learners(id, code)`,
 * a BEFORE trigger on course_run that stores Pending for an empty Confirmed class,
 * and triggers on enrollment / ssg_enrolment_record that confirm a Pending class
 * with a trainer when its first learner arrives.
 *
 * 2026-12-09: trainer Dr. Alfred Ang saw three Confirmed classes for 9 Dec; two
 * (runs 1361798, 1361799) were empty, confirmed by the default-trainer trigger the
 * moment they were created. 2,389 upcoming runs were Confirmed with no learners.
 *
 * Pure module (no DB import): safe for API routes and client components.
 */
import { classMemberSql } from '../enrolment/classMembership';

/**
 * SQL boolean: the class aliased `alias` (a course_run row) has a learner. Needs the
 * migration above. `alias` is a server-defined identifier, never user input.
 */
export function runHasLearnersSql(alias = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  return `public.course_run_has_learners(${alias}.id, ${alias}.course_run_id)`;
}

/**
 * SQL boolean: the class aliased `alias` has a trainer on the TMS or TPGateway, the trainer half
 * of Confirmed (database/migrations/confirmed_class_needs_trainer.sql).
 */
export function runHasTrainerSql(alias = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  return `public.course_run_has_trainer(${alias}.id)`;
}

/**
 * The status a class should show, the same as the database triggers decide it.
 * Cancelled and Unconfirmed are manual and kept; an ended class keeps its stored
 * status (history is not rewritten). Otherwise a class is Confirmed only with at
 * least one learner AND one trainer (user rule, 2026-12-17: "The class is only
 * confirmed if at least one enrolled learner and one confirmed trainer"); without
 * either it is Pending. The database holds the same rule
 * (database/migrations/confirmed_class_needs_trainer.sql).
 */
export function deriveClassStatus(input: {
  current: string | null | undefined;
  hasTrainer: boolean;
  hasLearners: boolean;
  ended?: boolean;
}): string {
  const current = (input.current || '').trim();
  if (current === 'Cancelled' || current === 'Unconfirmed') return current;
  if (input.ended && current) return current;
  return input.hasLearners && input.hasTrainer ? 'Confirmed' : 'Pending';
}

/**
 * Which classes a trainer sees (user rule, 2026-12-09): current and upcoming classes
 * only when Confirmed (= they have learners; Pending is empty); past classes only
 * when they were completed with real enrolments (not Cancelled, at least one class
 * member by classMemberSql). Applies to My Classes (list and count cards) and the
 * trainer's mobile app.
 */
export function trainerClassVisible(input: {
  status: string | null | undefined;
  ended: boolean;
  hasEnrolments: boolean;
}): boolean {
  const s = (input.status || '').trim();
  if (!input.ended) return s === 'Confirmed';
  return s !== 'Cancelled' && input.hasEnrolments;
}

/** SQL: the class has a real enrolment (a class member, classMemberSql). */
export function runHasEnrolmentsSql(alias = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  return `EXISTS (SELECT 1 FROM enrollment tv_e WHERE tv_e.course_run_id = ${alias}.id AND ${classMemberSql('tv_e')})`;
}

/** SQL form of trainerClassVisible for the course_run aliased `alias`. */
export function trainerClassVisibleSql(alias = 'cr'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`Invalid SQL alias: ${alias}`);
  const today = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
  return `(
    (COALESCE(${alias}.end_date, ${alias}.start_date) >= ${today} AND ${alias}.class_status::text = 'Confirmed')
    OR (COALESCE(${alias}.end_date, ${alias}.start_date) < ${today}
        AND COALESCE(${alias}.class_status::text, '') <> 'Cancelled'
        AND ${runHasEnrolmentsSql(alias)})
  )`;
}
