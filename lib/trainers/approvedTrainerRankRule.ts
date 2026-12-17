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
 * The admin's stars overwrite the automatic rank: starred trainers lead. Then the course's default
 * trainer (pre-agreed: assigned to a new class with no invitation), then the automatic rank: by
 * average score (highest first; a trainer with no score yet comes after every scored one), then by
 * classes conducted (more first), then the order they were added.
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

export function rankApprovedTrainers<T extends ApprovedTrainerStats>(trainers: T[]): Array<T & { rank: number }> {
  return [...trainers]
    .sort((a, b) =>
      Number(b.starred) - Number(a.starred)
      || Number(!!b.isDefault) - Number(!!a.isDefault)
      || (b.averageScore ?? -1) - (a.averageScore ?? -1)
      || b.classesConducted - a.classesConducted
      || a.listIndex - b.listIndex)
    .map((t, i) => ({ ...t, rank: i + 1 }));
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
