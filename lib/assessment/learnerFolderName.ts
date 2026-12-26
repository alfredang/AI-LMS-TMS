import pool from '../db';
import type { AuthedUser } from '../auth/requireRole';
import { isAssignedTrainer, isStaff } from '../auth/courseRunAccess';
import { namesMatch } from '../feedback/feedbackMatch';

/**
 * Name of the learner folder an assessment upload goes to. Staff and the class's
 * trainers name the learner; a learner's own upload always goes to their own
 * folder, whatever name the page sent.
 */
export async function learnerFolderName(user: AuthedUser, asked: unknown, courseRunId: string): Promise<string> {
  const name = typeof asked === 'string' ? asked.trim() : '';
  if (name && isStaff(user)) return name;
  const own = String((await pool.query(`SELECT full_name FROM app_user WHERE id::text = $1`, [user.id])).rows[0]?.full_name || '').trim();
  if (name && (!own || namesMatch(own, name))) return name;
  if (name && user.roles.has('trainer') && courseRunId) {
    const run = (await pool.query(`SELECT id::text AS id FROM course_run WHERE id::text = $1 OR course_run_id = $1 LIMIT 1`, [courseRunId])).rows[0];
    if (run && await isAssignedTrainer(user.id, run.id)) return name;
  }
  return own || name || 'Unknown Student';
}
