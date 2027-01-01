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
 * leaves them out. They are invited only after the default, starred and unstarred trainers, and are
 * reminded every 3 days until they answer or the day before the class. A trainer who is both
 * the default and the default last trainer of a course is ranked first, and asked again at the end.
 *
 * The Trainer Assignment Subflow invites this list in stages (invitationStageRule.ts): the default
 * trainer, the starred trainers, the unstarred trainers, then the default last trainer; reserved
 * trainers never. Pure: no database (lib/trainers/approvedTrainerStats.ts loads the numbers).
 *
 * Limits (user rules, 2026-12-26, 2026-12-29 and 2027-01-01; "backup" in the quote is now RESERVED: "Default, Starred Trainers (sent at once), Unstarred
 * Trainer (sent at once), Default last trainer; don't send to backup trainers, those will be send
 * manually if needed"): the default and the default last trainer are not counted in the ranks. Ranks
 * 1 to 3 are the starred trainers, 4 to 8 the unstarred (backup) trainers, and everyone after that is a RESERVED
 * trainer: they stay on the approved list, no trigger invites them, and staff invite one by hand when
 * needed. A trainer starred by hand comes first and takes one of the 3 stars; the best ranked take the
 * others. Staff may place any trainer of a course in a group by hand (user rule, 2027-01-01: "the
 * grouping must be course level as every course has different Default, Star, Unstar, Default last and
 * reserved trainers"): course.favorite_trainers, unstarred_trainers, reserved_trainers. A trainer placed
 * by hand stays there whatever their score; the ranking places everyone else. A course with no default trainer set has its best ranked as the default (the first invited),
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
  /** Placed by staff in the unstarred or the reserved group of this course. */
  placed?: 'unstarred' | 'reserved' | null;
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

/** ... and at most this many unstarred (backup) trainers, ranked 4 to 8, invited after the stars. */
export const MAX_UNSTARRED_TRAINERS = 5;

export interface RankMarks {
  rank: number;
  /** Starred by hand, not only by rank. */
  handStarred: boolean;
  /** One of the 5 unstarred trainers, invited after the starred ones. */
  isUnstarred: boolean;
  /** Beyond those: stays on the approved list, invited only by hand, never by a trigger. */
  isReserved: boolean;
  /** The trainer's group on this course. A default trainer who is also the last one is 'default'. */
  group: TrainerGroup;
  /** Placed in the group by staff, not by the ranking. */
  byHand: boolean;
}

/** The five groups of a course's approved trainers, in the order they are invited; reserved never is. */
export type TrainerGroup = 'default' | 'star' | 'unstarred' | 'last' | 'reserved';
export const TRAINER_GROUPS: ReadonlyArray<{ id: TrainerGroup; label: string; short: string; when: string }> = [
  { id: 'default', label: 'Default trainer', short: 'Default', when: '1. Invited first' },
  { id: 'star', label: 'Star trainers', short: 'Star', when: '2. Invited at the same time' },
  { id: 'unstarred', label: 'Unstarred (backup) trainers', short: 'Unstarred (backup)', when: '3. Invited at the same time' },
  { id: 'last', label: 'Default last trainer', short: 'Default last', when: '4. Invited last, reminded every 3 days' },
  { id: 'reserved', label: 'Reserved trainers', short: 'Reserved', when: 'Never invited automatically: by hand, as a last resort' },
];
/** The groups staff place a trainer in with one choice; the default and the default last trainer are one each. */
export type HandGroup = 'star' | 'unstarred' | 'reserved';
export const HAND_GROUP_LIMIT: Record<HandGroup, number> = { star: MAX_STARRED_TRAINERS, unstarred: MAX_UNSTARRED_TRAINERS, reserved: Infinity };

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
  const first = sorted.find((t) => t.isDefault) ?? sorted.find((t) => !isFinal(t) && !t.placed)
    ?? sorted.find((t) => !isFinal(t) && t.placed !== 'reserved');
  const counted = sorted.filter((t) => t !== first && !isFinal(t));
  const groupOf = new Map<T, TrainerGroup>();
  // Staff's choices first, then the ranking fills the free places.
  const free = { star: MAX_STARRED_TRAINERS, unstarred: MAX_UNSTARRED_TRAINERS };
  const put = (t: T, group: 'star' | 'unstarred') => {
    if (free[group] === 0) return false;
    free[group] -= 1;
    groupOf.set(t, group);
    return true;
  };
  for (const t of counted) {
    if (t.placed === 'reserved') groupOf.set(t, 'reserved');
    else if (t.placed === 'unstarred') put(t, 'unstarred');
    else if (t.starred) put(t, 'star');
  }
  for (const t of counted) {
    if (!groupOf.has(t) && !(t.placed !== 'unstarred' && put(t, 'star')) && !put(t, 'unstarred')) groupOf.set(t, 'reserved');
  }
  for (const t of sorted) if (!groupOf.has(t)) groupOf.set(t, isFinal(t) ? 'last' : 'default');
  const of = (group: TrainerGroup) => sorted.filter((t) => groupOf.get(t) === group);
  // The default last trainer stays the last of the list; the reserved trainers stand before them.
  return [...of('default'), ...of('star'), ...of('unstarred'), ...of('reserved'), ...of('last')].map((t, i) => {
    const group = groupOf.get(t)!;
    return {
      ...t,
      rank: i + 1,
      handStarred: t.starred,
      starred: group === 'star',
      isUnstarred: group === 'unstarred',
      isReserved: group === 'reserved',
      group,
      byHand: group === 'star' ? t.starred : group === 'unstarred' || group === 'reserved' ? t.placed === group : true,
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
