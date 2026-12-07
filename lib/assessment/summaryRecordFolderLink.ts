/**
 * The link to a class's Assessment Summary Records folder on Google Drive
 * (<course> / Assessment Records / <class> / Assessment Summary Records,
 * rule: lib/google-drive/classFolderRule.ts), for the "ASR Folder Link" button
 * on the class's Assessment Summary Record card.
 *
 * The folder id is not stored, so it is found:
 *   1. from a signed record or the combined PDF already filed in it (one Drive call);
 *   2. else by walking course folder → Assessment Records → class folder, and
 *      adding the Assessment Summary Records folder to that class folder when it
 *      is missing (classes made before 2026-12-05). Course and class folders are
 *      never created here: they are made when the class starts.
 * The folder is viewable by anyone with the link, like the records in it.
 */

import pool from '../db';
import { getDriveClient, findCourseFolderByTgsRef, findSubfolder, findSessionFolderByStartDate, buildStartDatePrefix } from '../google-drive/drive-helpers';
import { ensureSummaryRecordsFolder, ensureAnyoneWithLinkCanView } from '../google-drive/assessmentRecordFolder';
import { SUMMARY_RECORDS_FOLDER } from '../google-drive/classFolderRule';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { getSummaryRunInfo } from './summaryRecord';

export interface SummaryFolderLink {
  url: string | null;
  /** Why there is no link yet */
  reason?: string;
}

const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;

export async function getClassSummaryRecordsFolderLink(courseRunId: string): Promise<SummaryFolderLink> {
  const drive = await getDriveClient();

  // 1. A file already filed in the folder
  const files = await pool.query(
    `SELECT file_id FROM assessment_summary_record WHERE course_run_id::text = $1 AND file_id IS NOT NULL
     UNION ALL
     SELECT file_id FROM assessment_summary_record_bundle WHERE course_run_id::text = $1 AND file_id IS NOT NULL
     LIMIT 5`,
    [courseRunId],
  ).catch(() => ({ rows: [] as { file_id: string }[] }));
  for (const { file_id } of files.rows) {
    try {
      const f = await drive.files.get({ fileId: file_id, fields: 'parents, trashed', supportsAllDrives: true });
      const parent = f.data.parents?.[0];
      if (!parent || f.data.trashed) continue;
      const p = await drive.files.get({ fileId: parent, fields: 'id, name', supportsAllDrives: true });
      if (p.data.name === SUMMARY_RECORDS_FOLDER) return { url: folderUrl(p.data.id!) };
    } catch { /* try the next file, then the folder walk */ }
  }

  // 2. Walk to the class folder (current course code first, then the original code)
  const run = await getSummaryRunInfo(courseRunId);
  if (!run) return { url: null, reason: 'Class not found' };
  if (!run.startDate) return { url: null, reason: 'The class has no start date yet' };
  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) return { url: null, reason: 'Google Drive Root Folder ID is not configured' };

  const codes = Array.from(new Set([run.folderCourseCode, run.courseCode].filter((c): c is string => !!c)));
  for (const code of codes) {
    const courseFolderId = await findCourseFolderByTgsRef(drive, rootFolderId, code, code, run.courseTitle || '');
    if (!courseFolderId) continue;
    const recordsId = await findSubfolder(drive, courseFolderId, 'Assessment Records');
    if (!recordsId) continue;
    const classFolderId = await findSessionFolderByStartDate(
      drive, recordsId, buildStartDatePrefix(new Date(run.startDate)), run.trainerCommonName || run.trainerName || undefined,
    );
    if (!classFolderId) continue;
    const summaryId = await ensureSummaryRecordsFolder(drive, classFolderId);
    await ensureAnyoneWithLinkCanView(drive, summaryId);
    return { url: folderUrl(summaryId) };
  }
  return { url: null, reason: 'The class folder is not on Google Drive yet (it is made when the class starts)' };
}
