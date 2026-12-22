// The Take Attendance form (pages/checkin/[token].tsx) remembers on the phone who checked in
// (localStorage lmsCheckinProfiles), so the next scan only needs a signature. A trainer check-in is
// remembered with its own class only: a person who teaches one class and attends another as a learner
// on the same phone gets the learners' form on the other class. 2026-12-22: a trainer of run
// 1362104 (21 Dec) saw "Trainer Check In" on run 1225216, where they are a learner.

export type CheckinRole = 'learner' | 'trainer';

/** A check-in this phone remembers. `run`: the Course Run ID of a trainer check-in. */
export interface CheckinProfile { name: string; email: string; phone: string; role?: CheckinRole; run?: string }

/** The role a remembered profile opens with on the class `run`. A profile saved before trainer
 *  check-ins were kept per class has no `run` and opens as Learner; when it is this class's trainer
 *  the server answers IS_TRAINER and the form switches over. */
export const roleOnClass = (p: Pick<CheckinProfile, 'role' | 'run'>, run: string | undefined): CheckinRole =>
  p.role === 'trainer' && !!run && p.run === run ? 'trainer' : 'learner';
