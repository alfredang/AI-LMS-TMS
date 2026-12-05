/**
 * One-off and repeatable fixes for the class folder rule (classFolderRule.ts):
 *
 * - `backfillSummaryRecordFolders`: give every class from `fromDate` onwards
 *   its Assessment Summary Records folder and move the class's signed ASRs and
 *   combined PDF into it (they keep their file ids, so emailed links still open).
 * - `mergeRenewedCourseFolder`: a renewed course whose Drive course folder
 *   exists under both its old code and its new code. By default only the old
 *   folder's Assessment Records move into the new one (class folders merged by
 *   name, learner folders too; the emptied old Assessment Records is renamed
 *   "Assessment Records (moved to <new code>)") and the courseware stays put;
 *   scope 'all' merges the whole folder. Nothing is ever trashed or deleted:
 *   files and folders only move (keeping their ids), emptied folders stay. With no new-code folder, the old folder is
 *   renamed to the new code instead.
 *
 * Both take `dryRun` and return what they did (or would do). Callers:
 * POST /api/external/class-summary-folders (x-api-key).
 */

import type { drive_v3 } from 'googleapis';
import pool from '../db';
import { getDriveClient, findCourseFolderByTgsRef, findSubfolder, findSessionFolderByStartDate, buildStartDatePrefix } from './drive-helpers';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { ensureClassSummaryRecordsFolder, ensureSummaryRecordsFolder, moveFileIntoFolder, ensureAnyoneWithLinkCanView } from './assessmentRecordFolder';
import { assessmentHomeProperties } from './assessmentFileHomeRule';
import { currentCourseCodeSql } from './classFolderRule';

const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface DriveItem { id: string; name: string; isFolder: boolean }

async function listChildren(drive: drive_v3.Drive, folderId: string): Promise<DriveItem[]> {
  const out: DriveItem[] = [];
  let pageToken: string | undefined;
  do {
    const r = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType)',
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    for (const f of r.data.files || []) out.push({ id: f.id!, name: f.name || '', isFolder: f.mimeType === FOLDER_MIME });
    pageToken = r.data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

const norm = (s: string) => s.trim().toLowerCase();

// ── Backfill ──────────────────────────────────────────────────────────────────

export interface BackfillResult {
  courseRunId: string;
  runCode: string | null;
  course: string | null;
  summaryFolderId?: string;
  moved: string[];
  errors: string[];
}

export async function backfillSummaryRecordFolders(opts: { fromDate?: string; courseRunIds?: string[]; dryRun?: boolean }): Promise<BackfillResult[]> {
  const ids = (opts.courseRunIds || []).filter(Boolean);
  const runs = await pool.query(
    `SELECT cr.id, cr.course_run_id, c.title,
            ${currentCourseCodeSql('c')} AS folder_course_code, c.course_code,
            to_char(cr.start_date, 'YYYY-MM-DD') AS start_date, to_char(cr.end_date, 'YYYY-MM-DD') AS end_date,
            COALESCE(tp.common_name, cr.assigned_trainer_name) AS trainer_name, tp.common_name AS trainer_common_name
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN trainer_profile tp ON tp.user_id = cr.assigned_trainer_id
      WHERE COALESCE(cr.is_deleted, false) = false
        AND COALESCE(cr.class_status::text, '') NOT ILIKE 'cancelled'
        AND cr.start_date IS NOT NULL AND cr.end_date IS NOT NULL
        AND (
          cr.id::text = ANY($1::text[]) OR cr.course_run_id = ANY($1::text[])
          OR ($2::date IS NOT NULL
              AND cr.end_date >= $2::date
              AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date
              AND COALESCE(cr.course_run_id, '') <> '')
        )
      ORDER BY cr.start_date, cr.course_run_id`,
    [ids, opts.fromDate || null],
  );

  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured');
  const drive = await getDriveClient();
  const results: BackfillResult[] = [];

  for (const run of runs.rows) {
    const res: BackfillResult = { courseRunId: run.id, runCode: run.course_run_id, course: `${run.folder_course_code} ${run.title}`, moved: [], errors: [] };
    results.push(res);
    const records = await pool.query(
      `SELECT a.file_id, a.file_name, au.full_name AS learner_name
         FROM assessment_summary_record a JOIN app_user au ON au.id = a.learner_user_id
        WHERE a.course_run_id = $1 AND a.file_id IS NOT NULL`,
      [run.id],
    );
    const bundle = await pool.query(
      `SELECT file_id, file_name FROM assessment_summary_record_bundle WHERE course_run_id = $1 AND file_id IS NOT NULL`,
      [run.id],
    ).catch(() => ({ rows: [] as { file_id: string; file_name: string }[] }));

    if (opts.dryRun) {
      res.moved = [...records.rows.map(r => r.file_name), ...bundle.rows.map(r => r.file_name)];
      continue;
    }
    if (records.rows.length === 0 && bundle.rows.length === 0) {
      // No record yet: add the folder to the class folder that exists (current code
      // first, then the original code); never create course or class folders here.
      try {
        const classFolderId = await findExistingClassFolder(drive, rootFolderId, run, run.folder_course_code)
          || (run.course_code !== run.folder_course_code ? await findExistingClassFolder(drive, rootFolderId, run, run.course_code) : null);
        if (classFolderId) {
          res.summaryFolderId = await ensureSummaryRecordsFolder(drive, classFolderId);
          await ensureAnyoneWithLinkCanView(drive, res.summaryFolderId);
        } else {
          res.errors.push('no class folder on Drive yet (made when the class starts)');
        }
      } catch (e) {
        res.errors.push((e as Error).message);
      }
      continue;
    }
    try {
      const { summaryFolderId } = await ensureClassSummaryRecordsFolder(drive, rootFolderId, {
        courseCode: run.folder_course_code,
        courseTitle: run.title,
        startDate: run.start_date,
        endDate: run.end_date,
        trainerName: run.trainer_name || 'Unknown Trainer',
        trainerCommonName: run.trainer_common_name,
      });
      res.summaryFolderId = summaryFolderId;
      await ensureAnyoneWithLinkCanView(drive, summaryFolderId);
      for (const r of records.rows) {
        try {
          await moveFileIntoFolder(drive, r.file_id, summaryFolderId);
          await drive.files.update({
            fileId: r.file_id,
            requestBody: { properties: assessmentHomeProperties({ folderId: summaryFolderId, courseRunId: run.id, learnerName: r.learner_name }) },
            supportsAllDrives: true,
          });
          res.moved.push(r.file_name);
        } catch (e) {
          res.errors.push(`${r.file_name}: ${(e as Error).message}`);
        }
      }
      for (const b of bundle.rows) {
        try {
          await moveFileIntoFolder(drive, b.file_id, summaryFolderId);
          await pool.query(`UPDATE assessment_summary_record_bundle SET folder_id = $2, updated_at = now() WHERE course_run_id = $1`, [run.id, summaryFolderId]);
          res.moved.push(b.file_name);
        } catch (e) {
          res.errors.push(`${b.file_name}: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      res.errors.push((e as Error).message);
    }
  }
  return results;
}

async function findExistingClassFolder(
  drive: drive_v3.Drive, rootFolderId: string,
  run: { title: string; start_date: string; trainer_common_name: string | null; trainer_name: string | null },
  code: string,
): Promise<string | null> {
  const courseFolderId = await findCourseFolderByTgsRef(drive, rootFolderId, code, code, run.title);
  if (!courseFolderId) return null;
  const arId = await findSubfolder(drive, courseFolderId, 'Assessment Records');
  if (!arId) return null;
  return findSessionFolderByStartDate(drive, arId, buildStartDatePrefix(new Date(run.start_date)), run.trainer_common_name || run.trainer_name || undefined);
}

// ── Renewed course: merge the old-code course folder into the new-code one ────

export interface MergeResult {
  courseCode: string;
  newCourseCode: string;
  oldFolderId: string | null;
  newFolderId: string | null;
  action: 'nothing_to_do' | 'renamed' | 'merged';
  steps: string[];
  errors: string[];
}

/**
 * Move everything in `fromId` into `toId`, merging a sub-folder into a
 * same-named one there (to `depth` levels: class folders, then learner
 * folders). Records the learner-folder id changes for the database.
 */
async function mergeInto(
  drive: drive_v3.Drive, fromId: string, toId: string, depth: number, path: string,
  dryRun: boolean, steps: string[], errors: string[], folderMoves: Map<string, string>,
): Promise<void> {
  const [from, to] = await Promise.all([listChildren(drive, fromId), listChildren(drive, toId)]);
  for (const item of from) {
    const twin = item.isFolder && depth > 0 ? to.find(t => t.isFolder && norm(t.name) === norm(item.name)) : undefined;
    if (twin) {
      steps.push(`merge ${path}/${item.name}/ into the existing folder`);
      folderMoves.set(item.id, twin.id);
      // The emptied folder stays where it is: nothing is ever trashed (user rule 2026-12-05).
      await mergeInto(drive, item.id, twin.id, depth - 1, `${path}/${item.name}`, dryRun, steps, errors, folderMoves);
      continue;
    }
    steps.push(`move ${path}/${item.name}${item.isFolder ? '/' : ''}`);
    if (!dryRun) {
      try { await moveFileIntoFolder(drive, item.id, toId); }
      catch (e) { errors.push(`move ${path}/${item.name}: ${(e as Error).message}`); }
    }
  }
}

/**
 * `scope: 'assessment-records'` (the default) moves only the old folder's
 * Assessment Records into the new-code course folder and leaves the
 * courseware (slides, LG, LP, FG/AP, …) where it is. `scope: 'all'` merges the
 * whole course folder (used for TGS-2024048312 on 2026-12-05). Nothing is
 * trashed or deleted. Either way, with no new-code folder the old
 * folder is renamed to the new code, and a renewal to a non-TGS code (a
 * non-WSQ C-code twin) is skipped. Folders that move keep their ids, so links
 * already sent still open.
 */
export async function mergeRenewedCourseFolder(
  courseCode: string,
  opts: { dryRun?: boolean; scope?: 'assessment-records' | 'all' } = {},
): Promise<MergeResult> {
  const dryRun = !!opts.dryRun;
  const scope = opts.scope || 'assessment-records';
  const c = await pool.query(
    `SELECT course_code, btrim(new_course_code) AS new_course_code, title FROM course
      WHERE course_code = $1 OR btrim(new_course_code) = $1 LIMIT 1`,
    [courseCode],
  );
  const course = c.rows[0];
  if (!course) throw new Error(`Course ${courseCode} not found`);
  const oldCode: string = course.course_code;
  const newCode: string = course.new_course_code || '';
  const result: MergeResult = { courseCode: oldCode, newCourseCode: newCode, oldFolderId: null, newFolderId: null, action: 'nothing_to_do', steps: [], errors: [] };
  if (!newCode || newCode === oldCode) return result;
  if (!/^TGS-/i.test(newCode)) {
    result.steps.push(`skipped: renewed code ${newCode} is not a TGS code`);
    return result;
  }

  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured');
  const drive = await getDriveClient();
  result.oldFolderId = await findCourseFolderByTgsRef(drive, rootFolderId, oldCode, oldCode, course.title);
  result.newFolderId = await findCourseFolderByTgsRef(drive, rootFolderId, newCode, newCode, course.title);
  if (!result.oldFolderId || result.oldFolderId === result.newFolderId) return result;

  if (!result.newFolderId) {
    const meta = await drive.files.get({ fileId: result.oldFolderId, fields: 'name', supportsAllDrives: true });
    const newName = (meta.data.name || '').replace(oldCode, newCode);
    result.action = 'renamed';
    result.steps.push(`rename "${meta.data.name}" to "${newName}"`);
    if (!dryRun) await drive.files.update({ fileId: result.oldFolderId, requestBody: { name: newName }, supportsAllDrives: true });
    return result;
  }

  const folderMoves = new Map<string, string>();
  if (scope === 'all') {
    result.action = 'merged';
    // Depth 3: Assessment Records → class folders → learner folders; files never merge.
    await mergeInto(drive, result.oldFolderId, result.newFolderId, 3, '', dryRun, result.steps, result.errors, folderMoves);
  } else {
    const oldAr = await findSubfolder(drive, result.oldFolderId, 'Assessment Records');
    if (!oldAr) return result;
    result.action = 'merged';
    const newAr = await findSubfolder(drive, result.newFolderId, 'Assessment Records');
    if (!newAr) {
      result.steps.push('move /Assessment Records/ (none under the new code yet)');
      if (!dryRun) {
        try { await moveFileIntoFolder(drive, oldAr, result.newFolderId); }
        catch (e) { result.errors.push(`move /Assessment Records: ${(e as Error).message}`); }
      }
    } else {
      // Depth 2: class folders → learner / Assessment Summary Records folders.
      await mergeInto(drive, oldAr, newAr, 2, '/Assessment Records', dryRun, result.steps, result.errors, folderMoves);
      const movedName = `Assessment Records (moved to ${newCode})`;
      result.steps.push(`rename the old Assessment Records to "${movedName}"`);
      if (!dryRun) {
        try { await drive.files.update({ fileId: oldAr, requestBody: { name: movedName }, supportsAllDrives: true }); }
        catch (e) { result.errors.push(`rename old Assessment Records: ${(e as Error).message}`); }
      }
    }
  }

  if (!dryRun) {
    // Rows that point at a folder that was merged now point at its twin.
    for (const [fromId, toId] of folderMoves) {
      await pool.query(`UPDATE link_assessment_submission SET drive_folder_id = $2 WHERE drive_folder_id = $1`, [fromId, toId]).catch(e => {
        result.errors.push(`submission folder ${fromId}: ${(e as Error).message}`);
      });
      await pool.query(`UPDATE assessment_summary_record_bundle SET folder_id = $2 WHERE folder_id = $1`, [fromId, toId]).catch(e => {
        result.errors.push(`summary bundle folder ${fromId}: ${(e as Error).message}`);
      });
    }
  }
  return result;
}

/** Renewed courses that still have a course folder under their old code (dry-run listing). */
export async function listSplitRenewedCourses(): Promise<Array<{ courseCode: string; newCourseCode: string; title: string }>> {
  const r = await pool.query(
    `SELECT course_code, btrim(new_course_code) AS new_course_code, title FROM course
      WHERE NULLIF(btrim(new_course_code), '') IS NOT NULL AND btrim(new_course_code) <> course_code
      ORDER BY course_code`,
  );
  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured');
  const drive = await getDriveClient();
  const out: Array<{ courseCode: string; newCourseCode: string; title: string }> = [];
  for (const row of r.rows) {
    const old = await findCourseFolderByTgsRef(drive, rootFolderId, row.course_code, row.course_code, row.title);
    if (old) out.push({ courseCode: row.course_code, newCourseCode: row.new_course_code, title: row.title });
  }
  return out;
}

