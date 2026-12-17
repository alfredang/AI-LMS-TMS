/**
 * The default trainer is listed on a class only after accepting its invitation (user rule, 2026-12-18):
 *
 *   "do not auto assign the default trainer to the class as confirmed trainer, send the first
 *    invitation to the default trainer. He must accept before list him as the trainer for the
 *    class. if default trainer did not accept, the trainer is still vacant."
 *
 * Since 2026-12-17 nothing assigns the default trainer (database/migrations/default_trainer_is_invited.sql),
 * but the old trigger (2026-11-19 to 2026-12-16) had already put them on 172 classes without asking.
 * A default trainer sitting on a class with no accepted invitation from them was put there without
 * asking: lib/trainers/releaseUnacceptedDefaultTrainers.ts takes them off (TMS, TPGateway, Google
 * Calendar guest list, never with a Google notice) and invites them instead, so the class stays
 * vacant until they accept. Pure module: no DB.
 */

/** A class this rule may change: not started yet, not cancelled or deleted. */
export interface DefaultTrainerOnClass {
  /** The class's first day (YYYY-MM-DD, SGT). */
  startDate: string;
  /** Today in SGT (YYYY-MM-DD). */
  today: string;
  cancelledOrDeleted: boolean;
  /** The default trainer accepted an invitation for this class. */
  accepted: boolean;
  /** Another trainer is also on the class (TMS junction). */
  otherTrainerOnClass: boolean;
  /** The class's TPGateway trainer, when known; null when TPGateway has none on file. */
  tpgTrainerIsDefault: boolean | null;
}

/** What to do on TPGateway: clear its trainer, push the class's other TMS trainer in its place, or nothing. */
export type TpgAction = 'clear' | 'push_other' | 'none';

export type ReleaseDecision =
  | { release: true; tpg: TpgAction }
  | { release: false; reason: 'accepted' | 'started' | 'cancelled' };

/**
 * Whether to take the default trainer off the class. A class already running keeps its trainer
 * (attendance, grading and the ASR need one). TPGateway is changed only when it lists the default
 * trainer: cleared when nobody else is on the class, else given the class's other trainer.
 */
export function releaseDecision(c: DefaultTrainerOnClass): ReleaseDecision {
  if (c.accepted) return { release: false, reason: 'accepted' };
  if (c.cancelledOrDeleted) return { release: false, reason: 'cancelled' };
  if (!(c.startDate > c.today)) return { release: false, reason: 'started' };
  const tpg: TpgAction = c.tpgTrainerIsDefault !== true ? 'none' : c.otherTrainerOnClass ? 'push_other' : 'clear';
  return { release: true, tpg };
}

/**
 * SQL: the course's default trainer accepted an invitation for run alias `cr` (course alias `c`,
 * default trainer `u`). Accepting is the only way the default trainer joins a class.
 */
export function defaultTrainerAcceptedSql(cr = 'cr', u = 'u'): string {
  return `EXISTS (SELECT 1 FROM trainer_invitation ti
                   WHERE ti.course_run_id = ${cr}.id
                     AND LOWER(ti.trainer_email) = LOWER(${u}.email)
                     AND ti.status::text = 'accepted')`;
}
