/**
 * Every Assessment Summary Record of a class, together (rule: summaryRecordEmailRule.ts).
 *
 * - `listSummarySignatures`: the signature images for the trainer's roster.
 * - `buildCombinedSummaryPdf`: every learner's signed PDF (refreshed first when
 *   out of date) merged into one PDF, in learner-name order: the "Download All"
 *   file and the 7 PM email attachment (which rebuilds every record first).
 * - `saveCombinedToClassFolder`: that PDF in the class's Assessment Summary
 *   Records folder, <course> / Assessment Records / <class> / Assessment
 *   Summary Records, beside every learner's own signed copy (summaryRecord.ts;
 *   rule: lib/google-drive/classFolderRule.ts), replacing the previous copy,
 *   viewable by anyone with the link.
 */

import { Readable } from 'stream';
import { PDFDocument } from 'pdf-lib';
import pool from '../db';
import { getDriveClient } from '../google-drive/drive-helpers';
import { ensureClassSummaryRecordsFolder, moveFileIntoFolder } from '../google-drive/assessmentRecordFolder';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { getSummaryRunInfo, listSummaryRecords, regenerateStaleSummaryRecordPdfs, type LearnerSummaryStatus } from './summaryRecord';
import { combinedFileName } from './summaryRecordEmailRule';
import { ensureAnyoneCanView } from './summaryRecordSharing';

const PDF_MIME = 'application/pdf';

let bundleTableReady: Promise<void> | null = null;
export function ensureSummaryBundleTable(): Promise<void> {
  if (!bundleTableReady) {
    bundleTableReady = pool.query(`
      CREATE TABLE IF NOT EXISTS assessment_summary_record_bundle (
        course_run_id  uuid PRIMARY KEY REFERENCES course_run(id) ON DELETE CASCADE,
        folder_id      text,
        file_id        text,
        file_url       text,
        file_name      text,
        generated_at   timestamptz,
        emailed_at     timestamptz,
        emailed_to     text,
        email_error    text,
        updated_at     timestamptz NOT NULL DEFAULT now()
      );
    `).then(() => undefined).catch(err => { bundleTableReady = null; throw err; });
  }
  return bundleTableReady;
}

/** Signature images (PNG data URLs) of every record in the class, by learner. */
export async function listSummarySignatures(courseRunId: string): Promise<Record<string, { learner: string | null; trainer: string | null }>> {
  const r = await pool.query(
    `SELECT learner_user_id,
            CASE WHEN learner_signed_at IS NOT NULL THEN learner_signature_png END AS learner_png,
            CASE WHEN trainer_signed_at IS NOT NULL THEN trainer_signature_png END AS trainer_png
       FROM assessment_summary_record
      WHERE course_run_id::text = $1`,
    [courseRunId],
  );
  const out: Record<string, { learner: string | null; trainer: string | null }> = {};
  for (const row of r.rows) out[row.learner_user_id] = { learner: row.learner_png || null, trainer: row.trainer_png || null };
  return out;
}

export interface ClassRunDetails {
  courseRunId: string;
  runCode: string | null;
  courseTitle: string | null;
  courseCode: string | null;
  /** The course's current code: names the course folder on Drive. */
  folderCourseCode: string | null;
  startDate: string | null;
  endDate: string | null;
  trainerName: string | null;
  trainerCommonName: string | null;
}

export async function getClassRunDetails(courseRunId: string): Promise<ClassRunDetails | null> {
  const run = await getSummaryRunInfo(courseRunId);
  if (!run) return null;
  const r = await pool.query(`SELECT course_run_id FROM course_run WHERE id::text = $1`, [courseRunId]);
  return {
    courseRunId,
    runCode: r.rows[0]?.course_run_id ? String(r.rows[0].course_run_id) : null,
    courseTitle: run.courseTitle,
    courseCode: run.courseCode,
    folderCourseCode: run.folderCourseCode,
    startDate: run.startDate,
    endDate: run.endDate,
    trainerName: run.trainerName,
    trainerCommonName: run.trainerCommonName,
  };
}

export interface CombinedPdf {
  buffer: Buffer;
  fileName: string;
  /** Learners whose signed PDF is in the file, in file order. */
  included: LearnerSummaryStatus[];
  /** Every learner in the class, with their signing state. */
  learners: LearnerSummaryStatus[];
  /** Records signed but whose PDF could not be built or read. */
  errors: string[];
}

/**
 * Every signed record of the class in one PDF. Out-of-date PDFs are rebuilt
 * first; `rebuildAll` rebuilds every signed record from the template, so the
 * emailed copy always carries the current layout (e.g. the COMPETENT tick).
 * Null when no learner has a signed PDF yet.
 */
export async function buildCombinedSummaryPdf(courseRunId: string, opts: { rebuildAll?: boolean } = {}): Promise<CombinedPdf | null> {
  const regen = await regenerateStaleSummaryRecordPdfs(courseRunId, { all: opts.rebuildAll === true });
  const learners = await listSummaryRecords(courseRunId);
  const withFile = learners.filter(l => l.record?.file?.id);
  if (withFile.length === 0) return null;

  const details = await getClassRunDetails(courseRunId);
  const drive = await getDriveClient();
  const merged = await PDFDocument.create();
  const included: LearnerSummaryStatus[] = [];
  const errors = [...regen.errors];

  for (const l of withFile) {
    try {
      const res = await drive.files.get({ fileId: l.record!.file!.id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
      const doc = await PDFDocument.load(Buffer.from(res.data as ArrayBuffer), { ignoreEncryption: true });
      const pages = await merged.copyPages(doc, doc.getPageIndices());
      pages.forEach(p => merged.addPage(p));
      included.push(l);
    } catch (e) {
      errors.push(`${l.learnerName}: the signed PDF could not be read (${(e as Error).message})`);
    }
  }
  if (included.length === 0) return null;

  merged.setTitle(`Assessment Summary Records${details?.courseCode ? ` - ${details.courseCode}` : ''}${details?.runCode ? ` - ${details.runCode}` : ''}`);
  const bytes = await merged.save();
  return {
    buffer: Buffer.from(bytes),
    fileName: combinedFileName(details?.courseCode || null, details?.runCode || null),
    included,
    learners,
    errors,
  };
}

/**
 * Put the combined PDF in the class's Assessment Summary Records folder,
 * replacing the copy saved before so the link stays the same (a copy saved
 * before 2026-12-05 in the class folder itself is moved there).
 * `folderId` is the Assessment Summary Records folder, `classFolderId` the
 * class folder above it.
 */
export async function saveCombinedToClassFolder(courseRunId: string, pdf: Pick<CombinedPdf, 'buffer' | 'fileName'>): Promise<{ fileId: string; fileUrl: string; folderId: string; classFolderId: string }> {
  await ensureSummaryBundleTable();
  const details = await getClassRunDetails(courseRunId);
  if (!details) throw new Error('Course run not found');
  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured (Company Setting → Integration → Google)');

  const drive = await getDriveClient();
  const { summaryFolderId: folderId, classFolderId } = await ensureClassSummaryRecordsFolder(drive, rootFolderId, {
    courseCode: details.folderCourseCode,
    courseTitle: details.courseTitle,
    startDate: details.startDate,
    endDate: details.endDate,
    trainerName: details.trainerName || 'Unknown Trainer',
    trainerCommonName: details.trainerCommonName,
  });

  const prev = await pool.query(`SELECT file_id, folder_id FROM assessment_summary_record_bundle WHERE course_run_id::text = $1`, [courseRunId]);
  let fileId: string | null = prev.rows[0]?.file_id || null;
  let fileUrl: string | null = null;
  if (fileId) {
    try {
      const upd = await drive.files.update({
        fileId,
        requestBody: { name: pdf.fileName },
        media: { mimeType: PDF_MIME, body: Readable.from(pdf.buffer) },
        fields: 'id, webViewLink, trashed',
      });
      fileUrl = upd.data.webViewLink || null;
      if (upd.data.trashed) fileId = null;
      else await moveFileIntoFolder(drive, fileId, folderId);
    } catch (e) {
      console.warn(`ASR bundle: could not update ${fileId}, creating a new copy:`, (e as Error).message);
      fileId = null;
    }
  }
  if (!fileId) {
    const created = await drive.files.create({
      requestBody: { name: pdf.fileName, parents: [folderId] },
      media: { mimeType: PDF_MIME, body: Readable.from(pdf.buffer) },
      fields: 'id, webViewLink',
    });
    fileId = created.data.id!;
    fileUrl = created.data.webViewLink || null;
  }
  fileUrl = fileUrl || `https://drive.google.com/file/d/${fileId}/view`;
  await ensureAnyoneCanView(drive, fileId);

  await pool.query(
    `INSERT INTO assessment_summary_record_bundle (course_run_id, folder_id, file_id, file_url, file_name, generated_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, $5, now(), now())
     ON CONFLICT (course_run_id) DO UPDATE
        SET folder_id = EXCLUDED.folder_id, file_id = EXCLUDED.file_id, file_url = EXCLUDED.file_url,
            file_name = EXCLUDED.file_name, generated_at = now(), updated_at = now()`,
    [courseRunId, folderId, fileId, fileUrl, pdf.fileName],
  );
  return { fileId, fileUrl, folderId, classFolderId };
}
