/**
 * Keep every assessment record in its class folder on Google Drive.
 *
 * The rule is in `assessmentFileHomeRule.ts`. This module finds recorded
 * assessment files (learner submissions, their signed copies and the signed
 * Assessment Summary Record) that are no longer inside an Assessment Records
 * folder and moves them back to the learner's folder:
 *
 *   <course folder> / Assessment Records / <class folder> / <learner folder>
 *
 * Two ways to pick the files to check:
 *   - 'root' (the hourly job): the files sitting loose in the app account's My
 *     Drive, which is where Drive drops a file an Editor removed from a folder.
 *   - 'recent': every file recorded in the last N days, wherever it is now.
 *
 * Only files the app recorded are touched, and only when they are outside
 * every Assessment Records folder. "Recorded" means a database row points at
 * the file, or (root sweep) the file carries the home the app stamped on it at
 * upload (`assessmentHomeProperties`), which still works after the learner
 * deleted the upload's row and a trainer then removed the file. A file a
 * trainer moved within the tree (for example up into the class folder) is left
 * where it is.
 */

import type { drive_v3 } from 'googleapis';
import pool from '../db';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { getDriveClient, extractGoogleFileId } from './drive-helpers';
import { ensureLearnerAssessmentFolder } from './assessmentRecordFolder';
import { isInsideAssessmentRecords, isValidAssessmentHome, homeFromProperties } from './assessmentFileHomeRule';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_ANCESTORS = 12;
const DEFAULT_RECENT_DAYS = 30;

export type RestoreMode = 'root' | 'recent';

export interface RestoreOptions {
  mode?: RestoreMode;
  /** 'recent' mode: how many days of records to check. */
  days?: number;
  /** Report what would move without moving anything. */
  dryRun?: boolean;
}

export interface RestoreDetail {
  fileId: string;
  fileName: string;
  learner: string;
  courseRunId: string;
  from: string;
  to: string;
  result: 'restored' | 'would_restore' | 'no_home' | 'error';
  error?: string;
}

export interface RestoreSummary {
  mode: RestoreMode;
  dryRun: boolean;
  skipped?: string;
  checked: number;
  inPlace: number;
  restored: number;
  failed: number;
  details: RestoreDetail[];
}

/** One recorded file and the class and learner it belongs to. */
interface RecordedFile {
  fileId: string;
  courseRunId: string;
  learnerUserId: string;
  learnerName: string;
  /** Folder recorded at upload (link_assessment_submission.drive_folder_id). */
  recordedFolderId: string | null;
  /** Submission row to update when the file gets a new home folder. */
  submissionId: string | null;
}

const SUBMISSION_FILES_SQL = `
  SELECT s.id::text AS submission_id, s.course_run_id::text AS course_run_id, s.user_id::text AS learner_user_id,
         COALESCE(u.full_name, '') AS learner_name, s.drive_folder_id, s.file_url, s.original_file_url
    FROM link_assessment_submission s
    LEFT JOIN app_user u ON u.id = s.user_id`;

const SUMMARY_FILES_SQL = `
  SELECT a.course_run_id::text AS course_run_id, a.learner_user_id::text AS learner_user_id,
         COALESCE(u.full_name, '') AS learner_name, a.file_id
    FROM assessment_summary_record a
    LEFT JOIN app_user u ON u.id = a.learner_user_id
   WHERE a.file_id IS NOT NULL`;

function submissionRowFiles(row: any): RecordedFile[] {
  const out: RecordedFile[] = [];
  for (const url of [row.file_url, row.original_file_url]) {
    const fileId = extractGoogleFileId(url || '');
    if (!fileId) continue;
    out.push({
      fileId,
      courseRunId: row.course_run_id,
      learnerUserId: row.learner_user_id,
      learnerName: row.learner_name,
      recordedFolderId: row.drive_folder_id || null,
      submissionId: row.submission_id,
    });
  }
  return out;
}

function summaryRowFile(row: any): RecordedFile {
  return {
    fileId: row.file_id,
    courseRunId: row.course_run_id,
    learnerUserId: row.learner_user_id,
    learnerName: row.learner_name,
    recordedFolderId: null,
    submissionId: null,
  };
}

/** Recorded files from the last `days` days. */
async function listRecentFiles(days: number): Promise<RecordedFile[]> {
  const subs = await pool.query(`${SUBMISSION_FILES_SQL} WHERE s.submitted_at > now() - ($1 || ' days')::interval`, [String(days)]);
  const asr = await pool.query(`${SUMMARY_FILES_SQL} AND a.updated_at > now() - ($1 || ' days')::interval`, [String(days)]);
  return [...subs.rows.flatMap(submissionRowFiles), ...asr.rows.map(summaryRowFile)];
}

/** Recorded files among the given Drive file ids. */
async function listFilesById(fileIds: string[]): Promise<RecordedFile[]> {
  if (fileIds.length === 0) return [];
  const idOf = (col: string) => `substring(${col} from '/d/([A-Za-z0-9_-]+)')`;
  const subs = await pool.query(
    `${SUBMISSION_FILES_SQL} WHERE ${idOf('s.file_url')} = ANY($1) OR ${idOf('s.original_file_url')} = ANY($1)`,
    [fileIds],
  );
  const asr = await pool.query(`${SUMMARY_FILES_SQL} AND a.file_id = ANY($1)`, [fileIds]);
  const wanted = new Set(fileIds);
  return [...subs.rows.flatMap(submissionRowFiles), ...asr.rows.map(summaryRowFile)].filter(f => wanted.has(f.fileId));
}

/** The files sitting loose in the app account's My Drive, with their Drive properties. */
async function listRootFiles(drive: drive_v3.Drive): Promise<Array<{ id: string; properties: Record<string, string> | null }>> {
  const files: Array<{ id: string; properties: Record<string, string> | null }> = [];
  let pageToken: string | undefined;
  do {
    const r = await drive.files.list({
      q: `'root' in parents and mimeType != '${FOLDER_MIME}' and trashed = false`,
      fields: 'nextPageToken, files(id, properties)',
      spaces: 'drive',
      pageSize: 1000,
      pageToken,
    });
    for (const f of r.data.files || []) if (f.id) files.push({ id: f.id, properties: (f.properties as Record<string, string>) || null });
    pageToken = r.data.nextPageToken || undefined;
  } while (pageToken);
  return files;
}

/**
 * Root files with no database row that the app stamped as assessment records
 * (for example an upload the learner deleted and replaced, which a trainer
 * then removed from the learner folder).
 */
function stampedFiles(rootFiles: Array<{ id: string; properties: Record<string, string> | null }>, recorded: Set<string>): RecordedFile[] {
  const out: RecordedFile[] = [];
  for (const f of rootFiles) {
    if (recorded.has(f.id)) continue;
    const home = homeFromProperties(f.properties);
    if (!home) continue;
    out.push({
      fileId: f.id,
      courseRunId: home.courseRunId || '',
      learnerUserId: '',
      learnerName: home.learnerName || '',
      recordedFolderId: home.folderId,
      submissionId: null,
    });
  }
  return out;
}

/** Folder names from a folder upward, cached for the length of one run. */
class FolderTree {
  private cache = new Map<string, { name: string; parent: string | null; trashed: boolean; isFolder: boolean } | null>();
  constructor(private drive: drive_v3.Drive) {}

  async get(folderId: string) {
    if (!this.cache.has(folderId)) {
      try {
        const m = await this.drive.files.get({ fileId: folderId, fields: 'name, parents, trashed, mimeType' });
        this.cache.set(folderId, {
          name: m.data.name || '',
          parent: m.data.parents?.[0] || null,
          trashed: !!m.data.trashed,
          isFolder: m.data.mimeType === FOLDER_MIME,
        });
      } catch {
        this.cache.set(folderId, null);
      }
    }
    return this.cache.get(folderId) || null;
  }

  /** Names from `folderId` itself upward: [folder, its parent, ...]. */
  async namesFrom(folderId: string | null): Promise<string[]> {
    const names: string[] = [];
    let cur = folderId;
    for (let i = 0; i < MAX_ANCESTORS && cur; i++) {
      const f = await this.get(cur);
      if (!f) break;
      names.push(f.name);
      cur = f.parent;
    }
    return names;
  }

  async pathOf(folderId: string | null): Promise<string> {
    const names = await this.namesFrom(folderId);
    return names.length ? names.reverse().join(' / ') : '(no folder)';
  }
}

/** The learner's folder for this class: the one recorded at upload, else the one the upload flow would use. */
async function resolveHomeFolder(
  drive: drive_v3.Drive,
  tree: FolderTree,
  file: RecordedFile,
  dryRun: boolean,
): Promise<string | null> {
  if (file.recordedFolderId) {
    const folder = await tree.get(file.recordedFolderId);
    if (folder && folder.isFolder && !folder.trashed && isValidAssessmentHome(await tree.namesFrom(file.recordedFolderId))) {
      return file.recordedFolderId;
    }
  }
  if (!file.courseRunId) return null;
  // Another upload of the same learner in this class may have a good folder.
  const sibling = file.learnerUserId ? await pool.query(
    `SELECT DISTINCT drive_folder_id FROM link_assessment_submission
      WHERE course_run_id::text = $1 AND user_id::text = $2 AND drive_folder_id IS NOT NULL`,
    [file.courseRunId, file.learnerUserId],
  ) : { rows: [] as Array<{ drive_folder_id: string }> };
  for (const row of sibling.rows) {
    const folder = await tree.get(row.drive_folder_id);
    if (folder && folder.isFolder && !folder.trashed && isValidAssessmentHome(await tree.namesFrom(row.drive_folder_id))) {
      return row.drive_folder_id;
    }
  }
  if (dryRun || !file.learnerName) return null; // creating folders is not a dry-run action

  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) return null;
  const run = await pool.query(
    `SELECT to_char(cr.start_date, 'YYYY-MM-DD') AS start_date, to_char(cr.end_date, 'YYYY-MM-DD') AS end_date,
            cr.assigned_trainer_name, COALESCE(NULLIF(btrim(c.new_course_code), ''), c.course_code) AS course_code, c.title, tp.common_name AS trainer_common_name
       FROM course_run cr
       JOIN course c ON c.id = cr.course_id
       LEFT JOIN trainer_profile tp ON tp.user_id = cr.assigned_trainer_id
      WHERE cr.id::text = $1`,
    [file.courseRunId],
  );
  const r = run.rows[0];
  if (!r) return null;
  return ensureLearnerAssessmentFolder(drive, rootFolderId, {
    courseCode: r.course_code,
    courseTitle: r.title,
    startDate: r.start_date,
    endDate: r.end_date,
    trainerName: r.trainer_common_name || r.assigned_trainer_name || 'Unknown Trainer',
    trainerCommonName: r.trainer_common_name,
  }, file.learnerName);
}

/**
 * Move recorded assessment files that are outside every Assessment Records
 * folder back to the learner's class folder.
 */
export async function restoreStrayAssessmentFiles(options: RestoreOptions = {}): Promise<RestoreSummary> {
  const mode: RestoreMode = options.mode === 'recent' ? 'recent' : 'root';
  const dryRun = !!options.dryRun;
  const summary: RestoreSummary = { mode, dryRun, checked: 0, inPlace: 0, restored: 0, failed: 0, details: [] };

  let drive: drive_v3.Drive;
  try {
    drive = await getDriveClient();
  } catch (err: any) {
    // A tenant without Google Drive has nothing to restore.
    return { ...summary, skipped: `Google Drive is not configured: ${err?.message || err}` };
  }

  let files: RecordedFile[];
  if (mode === 'root') {
    const rootFiles = await listRootFiles(drive);
    const recorded = await listFilesById(rootFiles.map(f => f.id));
    files = [...recorded, ...stampedFiles(rootFiles, new Set(recorded.map(f => f.fileId)))];
  } else {
    files = await listRecentFiles(Math.max(1, Math.min(options.days || DEFAULT_RECENT_DAYS, 3650)));
  }

  // One file can back several rows (file_url and original_file_url); check it once.
  const byId = new Map<string, RecordedFile>();
  for (const f of files) if (!byId.has(f.fileId) || (!byId.get(f.fileId)!.recordedFolderId && f.recordedFolderId)) byId.set(f.fileId, f);

  const tree = new FolderTree(drive);
  const queue = [...byId.values()];

  const checkOne = async (file: RecordedFile) => {
    let meta: drive_v3.Schema$File;
    try {
      meta = (await drive.files.get({ fileId: file.fileId, fields: 'id, name, parents, trashed' })).data;
    } catch {
      return; // deleted, or not ours to read: nothing to restore
    }
    if (meta.trashed) return;
    summary.checked++;

    const parents = meta.parents || [];
    if (isInsideAssessmentRecords(await tree.namesFrom(parents[0] || null))) {
      summary.inPlace++;
      return;
    }

    const detail: RestoreDetail = {
      fileId: file.fileId,
      fileName: meta.name || '',
      learner: file.learnerName,
      courseRunId: file.courseRunId,
      from: await tree.pathOf(parents[0] || null),
      to: '',
      result: 'error',
    };
    try {
      const home = await resolveHomeFolder(drive, tree, file, dryRun);
      if (!home) {
        detail.result = 'no_home';
        detail.error = 'No learner folder found for this class';
        summary.failed++;
      } else {
        detail.to = await tree.pathOf(home);
        if (dryRun) {
          detail.result = 'would_restore';
        } else {
          await drive.files.update({
            fileId: file.fileId,
            addParents: home,
            removeParents: parents.join(',') || undefined,
            fields: 'id, parents',
          });
          if (file.submissionId && home !== file.recordedFolderId) {
            await pool.query(`UPDATE link_assessment_submission SET drive_folder_id = $1 WHERE id::text = $2`, [home, file.submissionId]);
          }
          detail.result = 'restored';
          summary.restored++;
          console.log(`📁 Assessment file "${detail.fileName}" restored: ${detail.from} → ${detail.to}`);
        }
      }
    } catch (err: any) {
      detail.result = 'error';
      detail.error = err?.message || String(err);
      summary.failed++;
      console.warn(`⚠️ Could not restore assessment file ${file.fileId}:`, detail.error);
    }
    summary.details.push(detail);
  };

  const workers = Array.from({ length: 6 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) await checkOne(f);
  });
  await Promise.all(workers);

  return summary;
}
