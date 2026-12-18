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
 * The Trainer Assignment Subflow invites the first trainer in this order not yet invited for the
 * class. Pure: no database (lib/trainers/approvedTrainerStats.ts loads the numbers).
 *
 *   classesConducted  this course's classes that really ran (trainingHoursClassSql) with the trainer on them
 *   averageScore      the mean of the 1–5 ratings in the Course Feedback of those classes
 */
export interface ApprovedTrainerStats {
  name: string;
  /** The course's default trainer (course.default_trainer_id). */
  isDefault?: boolean;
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

export function rankApprovedTrainers<T extends ApprovedTrainerStats>(trainers: T[]): Array<T & { rank: number }> {
  return [...trainers]
    .sort((a, b) =>
      Number(!!b.isDefault) - Number(!!a.isDefault)
      || Number(b.starred) - Number(a.starred)
      || (b.averageScore ?? -1) - (a.averageScore ?? -1)
      || b.classesConducted - a.classesConducted
      || a.listIndex - b.listIndex)
    .map((t, i) => ({ ...t, rank: i + 1 }));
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
