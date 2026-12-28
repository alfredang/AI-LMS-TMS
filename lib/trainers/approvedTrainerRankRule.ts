/**
 * The order of a course's approved trainers (user rule, 2026-12-17):
 *
 *   "In the approved trainer list for the course, show the no of times the trainer have conducted
 *    the course, the average scoring. Rank the order based on the scoring in the descending order
 *    automatically, except the admin can star the trainer to be favorite or preferred and add the
 *    starred trainers to the top of the list."
 *   "For the trainer assignment subflow, always send the trainer from the order listed."
 *
 *   "the trainer ranking should be auto rank based on the no of classes conducted and the average
 *    scoring. But manually overwrite by admin with stars the trainer first."
 *
 *   "Treat the default trainer as the star of the star, the system still needs to send the
 *    invitation to the default trainer to accept or decline the invitation. The order of the
 *    trainer is: Default Trainer (there is only one default trainer), Starred Trainers (can have
 *    1 to 3 starred trainers), Ranked Trainers based on the score. But show the score and no of
 *    classes conducted by all the trainers."
 *
 * The order: the course's one default trainer leads (the star of the stars; invited like every
 * trainer, never assigned without asking: database/migrations/default_trainer_is_invited.sql), then
 * the starred trainers (at most MAX_STARRED_TRAINERS), then the automatic rank. Inside the starred
 * group and inside the rest: by average score (highest first; a trainer with no score yet comes
 * after every scored one), then by classes conducted (more first), then the order they were added.
 * Every trainer shows their score and classes conducted, whatever put them in their place.
 *
 * The default last trainer (user rule, 2026-12-20: "create a default last trainer role and it will
 * be the last backup trainer in the approved list"): a course may name one trainer
 * (course.last_trainer_id, else the tenant's training_provider.default_last_trainer_id) who is always
 * the LAST of the list, whatever their star or score, and is added at the end when the approved list
 * leaves them out. They are invited only after the default, starred and unstarred trainers, with the same
 * reminder and expiry as everyone. A trainer who is both
 * the default and the default last trainer of a course is ranked first, and asked again at the end.
 *
 * The Trainer Assignment Subflow invites this list in stages (invitationStageRule.ts): the default
 * trainer, the starred trainers, the unstarred trainers, then the default last trainer; backup
 * trainers never. Pure: no database (lib/trainers/approvedTrainerStats.ts loads the numbers).
 *
 * Limits (user rules, 2026-12-26 and 2026-12-29: "Default, Starred Trainers (sent at once), Unstarred
 * Trainer (sent at once), Default last trainer; don't send to backup trainers, those will be send
 * manually if needed"): the default and the default last trainer are not counted in the ranks. Ranks
 * 1 to 3 are the starred trainers, 4 to 6 the unstarred trainers, and everyone after that is a BACKUP
 * trainer: they stay on the approved list, no trigger invites them, and staff invite one by hand when
 * needed. A trainer starred by hand comes first and takes one of the 3 stars; the best ranked take the
 * others. A course with no default trainer set has its best ranked as the default (the first invited),
 * and the starred and unstarred trainers follow.
 *
 *   classesConducted  this course's classes that really ran (trainingHoursClassSql) with the trainer on them
 *   averageScore      the mean of the 1–5 ratings in the Course Feedback of those classes
 */
export interface ApprovedTrainerStats {
  name: string;
  /** The course's default trainer (course.default_trainer_id). */
  isDefault?: boolean;
  /** The course's default last trainer (course.last_trainer_id): always invited last. */
  isLast?: boolean;
  /** Going in: starred by hand (course.favorite_trainers). Ranked: one of the 3 star trainers. */
  starred: boolean;
  classesConducted: number;
  /** 1–5, two decimals; null while no learner has rated one of their classes. */
  averageScore: number | null;
  /** Course Feedback responses the score is taken from. */
  responses: number;
  /** Position in the course's approved list (the order trainers were added). */
  listIndex: number;
}

/** A course has at most this many starred trainers (the default trainer is not one of them). */
export const MAX_STARRED_TRAINERS = 3;

/** ... and at most this many unstarred trainers, ranked 4 to 6, invited after the stars. */
export const MAX_UNSTARRED_TRAINERS = 3;

export interface RankMarks {
  rank: number;
  /** Starred by hand, not only by rank. */
  handStarred: boolean;
  /** One of the 3 unstarred trainers, invited after the starred ones. */
  isUnstarred: boolean;
  /** Beyond those: stays on the approved list, invited only by hand, never by a trigger. */
  isBackup: boolean;
}

/** Whether one more trainer may be starred, given the names already starred. */
export function canStarAnother(starredNames: Iterable<string>): boolean {
  return new Set([...starredNames].map(trainerKey).filter(Boolean)).size < MAX_STARRED_TRAINERS;
}

/** A saved star list cut to the limit: the first MAX_STARRED_TRAINERS names, each once. */
export function capStarred(names: string[]): string[] {
  const seen = new Set<string>();
  return names.filter((n) => {
    const k = trainerKey(n);
    if (!k || seen.has(k) || seen.size >= MAX_STARRED_TRAINERS) return false;
    seen.add(k);
    return true;
  });
}

/** The default last trainer, unless the same trainer is the course's default trainer. */
const isFinal = (t: ApprovedTrainerStats) => !!t.isLast && !t.isDefault;

export function rankApprovedTrainers<T extends ApprovedTrainerStats>(trainers: T[]): Array<T & RankMarks> {
  const sorted = [...trainers]
    .sort((a, b) =>
      Number(!!b.isDefault) - Number(!!a.isDefault)
      || Number(isFinal(a)) - Number(isFinal(b))
      || Number(b.starred) - Number(a.starred)
      || (b.averageScore ?? -1) - (a.averageScore ?? -1)
      || b.classesConducted - a.classesConducted
      || a.listIndex - b.listIndex);
  // The default trainer (else the best ranked, who is invited first) and the default last trainer are not counted.
  const first = sorted.find((t) => t.isDefault) ?? sorted.find((t) => !isFinal(t));
  let place = 0;
  return sorted.map((t, i) => {
    const counted = t !== first && !isFinal(t);
    if (counted) place += 1;
    return {
      ...t,
      rank: i + 1,
      handStarred: t.starred,
      starred: counted && place <= MAX_STARRED_TRAINERS,
      isUnstarred: counted && place > MAX_STARRED_TRAINERS && place <= MAX_STARRED_TRAINERS + MAX_UNSTARRED_TRAINERS,
      isBackup: counted && place > MAX_STARRED_TRAINERS + MAX_UNSTARRED_TRAINERS,
    };
  });
}

/**
 * The names to rank: the course's approved list, with its default trainer added at the front when
 * the list leaves them out (user rule, 2026-12-18: "always send the trainer invitation for a new
 * class to the default trainer first, then starred trainers and ranked trainers"). The default
 * trainer is invited and must accept like every trainer; nothing puts them on a class unasked.
 */
export function namesWithDefaultTrainer(approved: string[], defaultName: string | null | undefined): string[] {
  const key = trainerKey(defaultName);
  if (!key || approved.some((n) => trainerKey(n) === key)) return approved;
  return [String(defaultName).trim(), ...approved];
}

/**
 * The names to rank, with the course's default last trainer added at the END when the approved list
 * leaves them out (user rule, 2026-12-20). They are invited and must accept like every trainer.
 */
export function namesWithLastTrainer(approved: string[], lastName: string | null | undefined): string[] {
  const key = trainerKey(lastName);
  if (!key || approved.some((n) => trainerKey(n) === key)) return approved;
  return [...approved, String(lastName).trim()];
}

/**
 * Whether an invitation to `trainerName` is the default last trainer's invitation: they are the
 * course's default last trainer and not its default trainer.
 */
export function isLastTrainerInvitation(trainerName: string | null | undefined, lastName: string | null | undefined, defaultName?: string | null): boolean {
  const key = trainerKey(trainerName);
  return !!key && key === trainerKey(lastName) && key !== trainerKey(defaultName);
}

/** The 1–5 answers of one Course Feedback response, for the rating questions of its form. */
export function responseRatings(answers: Record<string, unknown> | null | undefined, ratingFieldIds: string[]): number[] {
  return ratingFieldIds
    .map((id) => Number(answers?.[id]))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
}

/** The mean of every rating given, to two decimals; null when there is none. */
export function averageScore(ratings: number[]): number | null {
  if (!ratings.length) return null;
  return Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100;
}

/** A trainer name as the approved list and the class records match it. */
export const trainerKey = (name: string | null | undefined) => String(name || '')
  .replace(/\[[^\]]+\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The course's starred trainers, saved as a ' | ' list in course.favorite_trainers. */
export function starredSet(raw: string | null | undefined): Set<string> {
  const s = String(raw || '').trim();
  const parts = s.includes('|') ? s.split('|') : s.split(',');
  return new Set(parts.map(trainerKey).filter(Boolean));
}
