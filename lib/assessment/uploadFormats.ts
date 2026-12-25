import pool from '../db';
import { ensureColumns } from '../dbSchemaGuard';
import { courseFormats, formatError, isAllowedUpload } from './uploadFormatRule';

// Store of the course's allowed assessment upload formats (rule: uploadFormatRule.ts).

let ensured: Promise<void> | null = null;
/** Migrations don't run on deploy: add course.assessment_upload_formats on first use. */
function ensureFormatsColumn(): Promise<void> {
  if (!ensured) {
    ensured = ensureColumns(pool, 'course', { assessment_upload_formats: 'jsonb' })
      .then(() => undefined)
      .catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

/** The formats in force for a course, or null when there is no such course. */
export async function getUploadFormats(courseId: string): Promise<string[] | null> {
  await ensureFormatsColumn();
  const r = await pool.query('SELECT title, assessment_upload_formats AS saved FROM course WHERE id = $1', [courseId]);
  return r.rowCount ? courseFormats(r.rows[0].saved, r.rows[0].title) : null;
}

/** Saves the checked list. False when there is no such course. */
export async function setUploadFormats(courseId: string, formats: string[]): Promise<boolean> {
  await ensureFormatsColumn();
  const r = await pool.query(
    'UPDATE course SET assessment_upload_formats = $2::jsonb, updated_at = NOW() WHERE id = $1',
    [courseId, JSON.stringify(formats)]
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Why this file may not be uploaded for the class, or null when it may. The class is its uuid or
 * its course run ID. A class the TMS does not know has no list, so nothing is refused.
 */
export async function uploadFormatProblem(courseRunId: string, fileName: string): Promise<string | null> {
  if (!courseRunId) return null;
  await ensureFormatsColumn();
  const r = await pool.query(
    `SELECT c.title, c.assessment_upload_formats AS saved
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id::text = $1 OR cr.course_run_id = $1 LIMIT 1`,
    [courseRunId]
  );
  if (!r.rowCount) return null;
  const formats = courseFormats(r.rows[0].saved, r.rows[0].title);
  return isAllowedUpload(fileName, formats) ? null : formatError([fileName], formats);
}
