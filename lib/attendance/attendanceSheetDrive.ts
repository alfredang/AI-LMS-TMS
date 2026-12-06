/**
 * Manual Attendance sheets on Google Drive (user request 2026-12-06): every class's signed
 * attendance sheets live in its Assessment Summary Records folder,
 *   <course> / Assessment Records / <class> / Assessment Summary Records
 * (created with the class folder when missing; rule: lib/google-drive/classFolderRule.ts):
 *   - Attendance-Sheet-<run>-<session>.pdf   one per session that has started
 *   - Attendance-Sheet-<run>.pdf             every session (one page per class day)
 *   - Attendance_<run>_all-sessions.xlsx     Summary + one sheet per session
 *
 * Each file is updated in place (same Drive file, so its link stays the same) and only when what
 * it prints has changed (fingerprint), viewable by anyone with the link, and stamped with its
 * home folder so the stray-file sweep can put it back. Nothing is ever deleted or trashed.
 * Runs from the "Save to Drive" button (pages/api/trainer/attendance-sheet.ts) and the hourly
 * job sync_attendance_sheets (pages/api/external/sync-attendance-sheets.ts).
 */

import { Readable } from 'stream';
import pool from '../db';
import { getDriveClient } from '../google-drive/drive-helpers';
import { ensureClassSummaryRecordsFolder, moveFileIntoFolder, ensureAnyoneWithLinkCanView } from '../google-drive/assessmentRecordFolder';
import { assessmentHomeProperties } from '../google-drive/assessmentFileHomeRule';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { getClassRunDetails } from '../assessment/summaryRecordBundle';
import {
  buildAttendanceWorkbook, buildSignedSheetPdf, loadSheetData, pdfFileName, sheetFingerprint, xlsxFileName, type SheetData,
} from './attendanceSheet';

const PDF_MIME = 'application/pdf';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS course_attendance_sheet_file (
        course_run_id uuid NOT NULL,
        file_key      text NOT NULL,
        file_id       text NOT NULL,
        file_name     text,
        file_url      text,
        fingerprint   text,
        saved_at      timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (course_run_id, file_key)
      );
    `).then(() => undefined).catch((err) => { ready = null; throw err; });
  }
  return ready;
}

export interface SheetSyncResult {
  folderUrl: string;
  uploaded: string[];
  unchanged: string[];
  errors: string[];
}

interface Planned { key: string; name: string; mime: string; fingerprint: string; build: () => Promise<Buffer> }

function plan(d: SheetData): Planned[] {
  const started = d.sessions.filter(s => !s.isoDate || s.isoDate <= d.today);
  const out: Planned[] = started.map(s => ({
    key: `pdf:${s.id}`,
    name: pdfFileName(d, s),
    mime: PDF_MIME,
    fingerprint: sheetFingerprint(d, [s.id]),
    build: () => buildSignedSheetPdf(d, [s.id]),
  }));
  if (d.sessions.length > 0) {
    const all = sheetFingerprint(d);
    out.push({ key: 'pdf:all', name: pdfFileName(d), mime: PDF_MIME, fingerprint: all, build: () => buildSignedSheetPdf(d) });
    out.push({ key: 'xlsx:all', name: xlsxFileName(d), mime: XLSX_MIME, fingerprint: `x${all}`, build: () => buildAttendanceWorkbook(d) });
  }
  return out;
}

/** Save the class's attendance sheets to its Assessment Summary Records folder. `force` re-uploads unchanged files. */
export async function saveAttendanceSheetsToDrive(courseRunId: string, opts: { force?: boolean } = {}): Promise<SheetSyncResult> {
  await ensureTable();
  const d = await loadSheetData(courseRunId);
  if (!d) throw new Error('Class not found');
  const details = await getClassRunDetails(courseRunId);
  if (!details) throw new Error('Class not found');
  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured (Company Setting → Integration → Google)');

  const drive = await getDriveClient();
  const { summaryFolderId } = await ensureClassSummaryRecordsFolder(drive, rootFolderId, {
    courseCode: details.folderCourseCode,
    courseTitle: details.courseTitle,
    startDate: details.startDate,
    endDate: details.endDate,
    trainerName: details.trainerName || 'Unknown Trainer',
    trainerCommonName: details.trainerCommonName,
  });
  const result: SheetSyncResult = {
    folderUrl: `https://drive.google.com/drive/folders/${summaryFolderId}`, uploaded: [], unchanged: [], errors: [],
  };

  const saved = new Map<string, { file_id: string; fingerprint: string | null }>(
    (await pool.query(`SELECT file_key, file_id, fingerprint FROM course_attendance_sheet_file WHERE course_run_id = $1`, [courseRunId]))
      .rows.map((r: any) => [r.file_key, r]),
  );
  const properties = assessmentHomeProperties({ folderId: summaryFolderId, courseRunId });

  for (const f of plan(d)) {
    const prev = saved.get(f.key);
    if (prev && prev.fingerprint === f.fingerprint && !opts.force) { result.unchanged.push(f.name); continue; }
    try {
      const bytes = await f.build();
      let fileId: string | null = prev?.file_id || null;
      let fileUrl: string | null = null;
      if (fileId) {
        try {
          const upd = await drive.files.update({
            fileId,
            supportsAllDrives: true,
            requestBody: { name: f.name, properties },
            media: { mimeType: f.mime, body: Readable.from(bytes) },
            fields: 'id, webViewLink, trashed',
          });
          if (upd.data.trashed) fileId = null;
          else {
            fileUrl = upd.data.webViewLink || null;
            await moveFileIntoFolder(drive, fileId, summaryFolderId);
          }
        } catch (e) {
          console.warn(`[attendance sheet drive] could not update ${fileId}, creating a new copy:`, (e as Error).message);
          fileId = null;
        }
      }
      if (!fileId) {
        const created = await drive.files.create({
          supportsAllDrives: true,
          requestBody: { name: f.name, parents: [summaryFolderId], properties },
          media: { mimeType: f.mime, body: Readable.from(bytes) },
          fields: 'id, webViewLink',
        });
        fileId = created.data.id!;
        fileUrl = created.data.webViewLink || null;
      }
      await ensureAnyoneWithLinkCanView(drive, fileId);
      await pool.query(
        `INSERT INTO course_attendance_sheet_file (course_run_id, file_key, file_id, file_name, file_url, fingerprint, saved_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (course_run_id, file_key) DO UPDATE SET
           file_id = EXCLUDED.file_id, file_name = EXCLUDED.file_name, file_url = EXCLUDED.file_url,
           fingerprint = EXCLUDED.fingerprint, saved_at = now()`,
        [courseRunId, f.key, fileId, f.name, fileUrl || `https://drive.google.com/file/d/${fileId}/view`, f.fingerprint],
      );
      result.uploaded.push(f.name);
    } catch (e) {
      result.errors.push(`${f.name}: ${(e as Error).message}`);
    }
  }
  return result;
}

/**
 * Classes whose sheets may have changed: attendance marked on a session today or yesterday
 * (Singapore), or a check-in, mark or signature in the last `hours` hours. A class nobody has
 * marked yet gets no sheet.
 */
export async function classesNeedingSheetSync(hours = 3): Promise<string[]> {
  await ensureTable();
  const r = await pool.query(
    `WITH d AS (
       SELECT to_char((now() AT TIME ZONE 'Asia/Singapore')::date, 'YYYYMMDD') AS today,
              to_char((now() AT TIME ZONE 'Asia/Singapore')::date - 1, 'YYYYMMDD') AS yday
     )
     SELECT DISTINCT s.course_run_id::text AS id
       FROM course_session s, d
      WHERE COALESCE(s.deleted, false) = false
        AND replace(left(s.start_date, 10), '-', '') IN (d.today, d.yday)
        AND EXISTS (SELECT 1 FROM course_attendance ca WHERE ca.session_id = s.id)
     UNION
     SELECT DISTINCT s.course_run_id::text
       FROM course_attendance ca JOIN course_session s ON s.id = ca.session_id
      WHERE ca.updated_at > now() - make_interval(hours => $1)`,
    [hours],
  );
  const ids = new Set<string>(r.rows.map((x: any) => x.id));
  const sig = await pool.query(
    `SELECT DISTINCT course_run_id::text AS id FROM course_attendance_signature WHERE signed_at > now() - make_interval(hours => $1)`,
    [hours],
  ).catch(() => ({ rows: [] as any[] }));
  for (const x of sig.rows) ids.add(x.id);
  // Only live classes.
  if (ids.size === 0) return [];
  const live = await pool.query(
    `SELECT id::text FROM course_run WHERE id = ANY($1::uuid[]) AND COALESCE(is_deleted, false) = false AND class_status IS DISTINCT FROM 'Cancelled'`,
    [[...ids]],
  );
  return live.rows.map((x: any) => x.id);
}
