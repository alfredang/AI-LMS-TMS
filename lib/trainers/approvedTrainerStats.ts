import pool from '../db';
import { trainingHoursClassSql } from '../trainer/trainingHoursRule';
import { DEFAULT_FEEDBACK_FORM_SECTIONS } from '../feedbackFormDefaults';
import { splitTrainerList } from '../trainerInvitations';
import {
  averageScore, HAND_GROUP_LIMIT, namesWithDefaultTrainer, namesWithLastTrainer, rankApprovedTrainers, responseRatings, starredSet, trainerKey, type ApprovedTrainerStats, type HandGroup, type RankMarks,
} from './approvedTrainerRankRule';
import { courseBackupTrainers, ensureCourseLastTrainerSchema } from './courseLastTrainer';
import type { StageTrainer } from './invitationStageRule';

/** The course's approved list and the groups staff placed its trainers in (a database not migrated yet has none). */
async function courseGroupRow(courseId: string) {
  return (await pool.query(
    `SELECT c.trainers_list, to_jsonb(c) ->> 'favorite_trainers' AS favorite_trainers,
            to_jsonb(c) ->> 'unstarred_trainers' AS unstarred_trainers, to_jsonb(c) ->> 'reserved_trainers' AS reserved_trainers
       FROM course c WHERE c.id::text = $1`, [courseId])).rows[0];
}

/**
 * A course's approved trainers with their numbers, ranked (rule: ./approvedTrainerRankRule.ts):
 * classes of this course that really ran with the trainer on them (course_run_trainer, else the
 * class's assigned trainer), and the mean of the 1–5 ratings in those classes' Course Feedback.
 */
export async function loadApprovedTrainerRanking(courseId: string): Promise<Array<ApprovedTrainerStats & RankMarks>> {
  const course = await courseGroupRow(courseId);
  if (!course) return [];
  // The default trainer's name, when the course has one (the column is optional per tenant).
  const defaultName: string | undefined = (await pool.query(
    `SELECT u.full_name FROM course c JOIN app_user u ON u.id = c.default_trainer_id WHERE c.id::text = $1`, [courseId])
    .catch(() => ({ rows: [] as any[] }))).rows[0]?.full_name;
  const defaultKey = trainerKey(defaultName);
  // The default trainer always leads, even when the approved list leaves them out.
  // The default last trainer always closes the list, even when the approved list leaves them out.
  const last = (await courseBackupTrainers(courseId)).last;
  const lastKey = trainerKey(last?.name);
  const lastName = lastKey ? last!.name : undefined;
  const names = namesWithLastTrainer(namesWithDefaultTrainer(splitTrainerList(course.trainers_list), defaultName), lastName);
  if (!names.length) return [];
  const stars = starredSet(course.favorite_trainers);
  const unstarred = starredSet(course.unstarred_trainers);
  const reserved = starredSet(course.reserved_trainers);

  // Who taught each class of this course that really ran.
  const runs = (await pool.query(
    `SELECT cr.id::text AS run_id,
            ARRAY_REMOVE(ARRAY(
              SELECT crt.trainer_name FROM course_run_trainer crt WHERE crt.course_run_id = cr.id
            ) || ARRAY[NULLIF(cr.assigned_trainer_name, '')], NULL) AS trainers
       FROM course_run cr
      WHERE cr.course_id::text = $1 AND ${trainingHoursClassSql('cr')}`,
    [courseId])).rows as Array<{ run_id: string; trainers: string[] }>;
  const runsOf = new Map<string, Set<string>>();
  for (const r of runs) {
    for (const t of r.trainers || []) {
      const k = trainerKey(t);
      if (!k) continue;
      if (!runsOf.has(k)) runsOf.set(k, new Set());
      runsOf.get(k)!.add(r.run_id);
    }
  }

  // Each class's Course Feedback ratings, read against the form each response was given on.
  const ratingsOfRun = new Map<string, number[]>();
  const responsesOfRun = new Map<string, number>();
  if (runs.length) {
    const rows = (await pool.query(
      `SELECT course_run_id::text AS run_id, template_id::text AS template_id, answers
         FROM feedback_form_response WHERE course_run_id::text = ANY($1::text[])`,
      [runs.map((r) => r.run_id)])).rows;
    const templates = (await pool.query(`SELECT id::text AS id, sections, is_active FROM feedback_form_template`)
      .catch(() => ({ rows: [] as any[] }))).rows;
    const ratingIds = (sections: any[]) => (sections || []).flatMap((s: any) => s.fields || [])
      .filter((f: any) => f.type === 'rating1to5').map((f: any) => String(f.id));
    const byId = new Map<string, string[]>(templates.map((t: any) => [t.id, ratingIds(t.sections)]));
    const active = templates.find((t: any) => t.is_active);
    const fallback = active ? ratingIds(active.sections) : ratingIds(DEFAULT_FEEDBACK_FORM_SECTIONS as any[]);
    for (const r of rows) {
      const ids = (r.template_id && byId.get(r.template_id)?.length ? byId.get(r.template_id)! : fallback);
      const got = responseRatings(r.answers, ids);
      if (!got.length) continue;
      ratingsOfRun.set(r.run_id, [...(ratingsOfRun.get(r.run_id) || []), ...got]);
      responsesOfRun.set(r.run_id, (responsesOfRun.get(r.run_id) || 0) + 1);
    }
  }

  return rankApprovedTrainers(names.map((name, listIndex) => {
    const taught = [...(runsOf.get(trainerKey(name)) || [])];
    return {
      name,
      isDefault: !!defaultKey && trainerKey(name) === defaultKey,
      isLast: !!lastName && trainerKey(name) === lastKey,
      starred: stars.has(trainerKey(name)),
      placed: stars.has(trainerKey(name)) ? null : reserved.has(trainerKey(name)) ? 'reserved' as const : unstarred.has(trainerKey(name)) ? 'unstarred' as const : null,
      classesConducted: taught.length,
      averageScore: averageScore(taught.flatMap((id) => ratingsOfRun.get(id) || [])),
      responses: taught.reduce((n, id) => n + (responsesOfRun.get(id) || 0), 0),
      listIndex,
    };
  }));
}

/**
 * The approved trainers in ranked order with their default / star / last marks: what the Trainer
 * Assignment Subflow stages its invitations from (./invitationStageRule.ts).
 */
export async function rankedTrainersToInvite(courseId: string, fallbackList?: string | null): Promise<StageTrainer[]> {
  try {
    const ranked = await loadApprovedTrainerRanking(courseId);
    if (ranked.length) return ranked;
  } catch (e) {
    console.warn('[approvedTrainerStats] ranking failed, using the list order:', e instanceof Error ? e.message : e);
  }
  // The limits hold here too: without the marks every trainer of the list would be invited at once.
  return rankApprovedTrainers(splitTrainerList(fallbackList).map((name, listIndex) =>
    ({ name, starred: false, classesConducted: 0, averageScore: null, responses: 0, listIndex })));
}

/** The approved trainers' names in ranked order. */
export async function rankedApprovedTrainerNames(courseId: string, fallbackList?: string | null): Promise<string[]> {
  return (await rankedTrainersToInvite(courseId, fallbackList)).map((t) => t.name);
}

const GROUP_COLUMN: Record<HandGroup, string> = { star: 'favorite_trainers', unstarred: 'unstarred_trainers', reserved: 'reserved_trainers' };
const GROUP_NAME: Record<HandGroup, string> = { star: 'starred', unstarred: 'unstarred', reserved: 'reserved' };

/**
 * Place one approved trainer in a group of this course, or (null) leave them to the ranking; returns the
 * new ranking. The default and the default last trainer are set by their own routes.
 */
export async function setTrainerGroup(courseId: string, trainerName: string, group: HandGroup | null) {
  await ensureCourseLastTrainerSchema();
  const row = await courseGroupRow(courseId);
  if (!row) throw new Error('Course not found');
  const approved = splitTrainerList(row.trainers_list);
  const key = trainerKey(trainerName);
  // The default and the default last trainer are asked in their own stages: they take no place in a group.
  const { last, defaultName } = await courseBackupTrainers(courseId);
  const apart = new Set([trainerKey(defaultName), trainerKey(last?.name)]);
  if (!approved.some((n) => trainerKey(n) === key)) throw new Error(`${trainerName} is not an approved trainer of this course`);
  const values = (Object.keys(GROUP_COLUMN) as HandGroup[]).map((g) => {
    const keys = starredSet(row[GROUP_COLUMN[g]]);
    if (g === group) keys.add(key); else keys.delete(key);
    // Saved as the approved list's own spelling, in list order.
    const names = approved.filter((n) => keys.has(trainerKey(n)));
    if (g === group && names.filter((n) => !apart.has(trainerKey(n))).length > HAND_GROUP_LIMIT[g]) {
      throw new Error(`A course has at most ${HAND_GROUP_LIMIT[g]} ${GROUP_NAME[g]} trainers: move one to another group first`);
    }
    return names.join(' | ') || null;
  });
  await pool.query(`UPDATE course SET favorite_trainers = $2, unstarred_trainers = $3, reserved_trainers = $4 WHERE id::text = $1`, [courseId, ...values]);
  return loadApprovedTrainerRanking(courseId);
}
