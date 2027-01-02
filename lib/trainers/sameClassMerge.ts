import pool from '../db';
import { triggerClassCalendarSync } from '../calendar/triggerClassCalendarSync';
import { mergedClassType } from './sameClassMergeRule';
import { sameClassRunIds } from './trainerClashRule';

/**
 * When the trainer of `runUuid` also teaches the same class as another run, both are set to
 * Hybrid (rule: ./sameClassMergeRule.ts). TPGateway's venue is not changed. Returns the run
 * uuids changed.
 */
export async function mergeSameClassModes(runUuid: string): Promise<string[]> {
  const twins = Array.from(await sameClassRunIds(runUuid));
  if (!twins.length) return [];
  const r = await pool.query(
    `SELECT cr.id::text AS id, cr.class_type
       FROM course_run cr
      WHERE cr.id = $1::uuid
         OR (cr.id = ANY($2::uuid[]) AND EXISTS (
              SELECT 1 FROM course_run_trainer a
                JOIN course_run_trainer b
                  ON b.trainer_id = a.trainer_id OR LOWER(b.trainer_email) = LOWER(a.trainer_email)
               WHERE a.course_run_id = $1::uuid AND b.course_run_id = cr.id))`,
    [runUuid, twins]
  );
  const type = r.rows.length > 1 ? mergedClassType(r.rows.map((row: any) => row.class_type)) : null;
  if (!type) return [];
  const changed = await pool.query(
    `UPDATE course_run SET class_type = $1, updated_at = NOW()
      WHERE id = ANY($2::uuid[]) AND COALESCE(class_type, 'Physical') <> $1 RETURNING id::text AS id`,
    [type, r.rows.map((row: any) => row.id)]
  );
  const ids: string[] = changed.rows.map((row: any) => row.id);
  ids.forEach((id) => triggerClassCalendarSync(id));
  if (ids.length) console.log(`[sameClassMerge] ${ids.length} run(s) of one class set to ${type}`);
  return ids;
}
