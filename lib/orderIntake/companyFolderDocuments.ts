import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { drive_v3 } from 'googleapis';
import pool from '../db';
import { withDaLock } from '../daAutomationLock';
import type { GmailAttachment } from '../gmailOauthSend';
import { getDriveClient } from '../google-drive/drive-helpers';
import { runStopRequested } from '../sop/workflowStop';
import { FOLDERS_OPEN_SINCE } from './companyDocsFolderCheck';
import { folderLink, listFolderDocuments, type FolderFile } from './companyDocsFolder';
import { sendAddedDocumentsEmail } from './orderIntakeEmail';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { STAFF_EMAIL_MAX_ATTACHMENT_BYTES } from './orderIntakeRule';
import { checkSupportingDocuments, type DocCheckResult, type DocForCheck } from './supportingDocCheckRule';
import { supportingDocText } from './supportingDocText';

/**
 * Every supporting document reaches the Finance team as an attachment, with the document check on top (user
 * rule, 2027-01-02: "all the supporting document must be sent to finance as ATTACHMENT, with the validation
 * summary"). The form's own email does that for the files sent with the form. This job does it for the files
 * a company adds to its Google Drive folder afterwards, and for any file the form's email could not carry.
 *
 * Job email_company_folder_documents, every 10 minutes. order_intake_document.emailed_at says a file has
 * gone to staff, and emailed_md5 which content, so a file replaced under the same name goes again. A file is
 * marked only after Gmail took it: a failed email is tried again on the next run and fails this one (the
 * workflow's Stopped alert). Nobody is enrolled here: staff press Enrol all learners.
 */
export const COMPANY_FOLDER_DOCUMENTS_JOB = 'email_company_folder_documents';
/** A folder is left alone until nothing was added for this long: one email per batch, and never a form still being saved. */
export const FOLDER_QUIET_MINUTES = 10;

export interface FolderDocumentsSummary { folders: number; emailed: Array<{ company: string; files: number }>; waiting: number; errors: string[] }

export const contentMd5 = (content: Buffer): string => createHash('md5').update(content).digest('hex');

/** Marks files as sent to staff, on every form that lists them. */
export async function markDocumentsEmailed(files: Array<{ id: string; md5: string | null }>): Promise<void> {
  for (const f of files) {
    await pool.query(`UPDATE order_intake_document SET emailed_at = now(), emailed_md5 = $2 WHERE drive_file_id = $1`, [f.id, f.md5]);
  }
}

/**
 * Puts the folder's files on the form's record. A waiting learner with no document gets the first one, for
 * Check Supporting Document. Two forms of the same company share a folder, so a file is listed on both.
 */
export async function recordFolderDocuments(submissionId: string, files: FolderFile[], applicationIds: string[]): Promise<void> {
  for (const f of files) {
    await pool.query(
      `INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, mime_type, bytes, web_view_link, from_folder, emailed_at, emailed_md5)
       SELECT $1::uuid, $2::text, $3, $4, $5, $6, true, e.emailed_at, e.emailed_md5
         FROM (SELECT MAX(emailed_at) AS emailed_at, MAX(emailed_md5) AS emailed_md5 FROM order_intake_document WHERE drive_file_id = $2::text) e
        WHERE NOT EXISTS (SELECT 1 FROM order_intake_document WHERE submission_id = $1::uuid AND drive_file_id = $2::text)`,
      [submissionId, f.id, f.name, f.mimeType, f.bytes, f.link]);
  }
  if (files.length && applicationIds.length) {
    await pool.query(
      `UPDATE public.company_application
          SET supporting_doc_drive_file_id = $2, supporting_doc_drive_web_view_link = $3, supporting_doc_uploaded_at = now(), updated_at = now()
        WHERE id = ANY($1::uuid[]) AND NULLIF(supporting_doc_drive_file_id, '') IS NULL AND auto_enrol_status = 'awaiting_verification'`,
      [applicationIds, files[0].id, files[0].link]);
  }
}

interface FormRow {
  id: string; drive_folder_id: string; company_name: string; uen: string; application_ids: string[] | null; held: boolean;
  document_check: DocCheckResult | null; folder_others_told: string[]; order_number: string | null; course_code: string | null;
  course_title: string | null; course_run_id: string | null; start_date: string | null; end_date: string | null; recent: boolean;
}

/** The learners of every form that shares the folder, the newest form's first. */
async function folderLearners(folderId: string): Promise<Array<{ fullName: string; nric: string }>> {
  const { rows } = await pool.query<{ document_check: DocCheckResult | null }>(
    `SELECT document_check FROM order_intake_company_submission WHERE drive_folder_id = $1 ORDER BY submitted_at DESC`, [folderId]);
  const byNric = new Map<string, { fullName: string; nric: string }>();
  for (const r of rows) for (const l of r.document_check?.learners ?? []) if (!byNric.has(l.nric)) byNric.set(l.nric, { fullName: l.fullName, nric: l.nric });
  return [...byNric.values()];
}

async function download(drive: drive_v3.Drive, file: FolderFile): Promise<{ content: Buffer; text: string | null }> {
  const res = await drive.files.get({ fileId: file.id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
  const content = Buffer.from(res.data as ArrayBuffer);
  const temp = path.join(os.tmpdir(), `folder-doc-${randomUUID()}`);
  try {
    await fs.promises.writeFile(temp, content, { mode: 0o600 });
    return { content, text: await supportingDocText(temp, file.name, file.mimeType) };
  } finally { await fs.promises.unlink(temp).catch(() => undefined); }
}

/** One folder: what is new in it goes to staff. Returns the number of files sent, or null while files are still arriving. */
async function emailFolder(drive: drive_v3.Drive, form: FormRow, now: number): Promise<number | null> {
  const { files, others } = await listFolderDocuments(drive, form.drive_folder_id);
  const sent = new Map((await pool.query<{ id: string; md5: string | null }>(
    `SELECT drive_file_id AS id, MAX(emailed_md5) AS md5 FROM order_intake_document WHERE drive_file_id = ANY($1::text[]) AND emailed_at IS NOT NULL GROUP BY drive_file_id`,
    [files.map((f) => f.id)])).rows.map((r) => [r.id, r.md5]));
  const pending = files.filter((f) => !sent.has(f.id) || (!!f.md5 && !!sent.get(f.id) && sent.get(f.id) !== f.md5));
  const newOthers = others.filter((name) => !form.folder_others_told.includes(name));
  if (!pending.length && !newOthers.length) return 0;
  if (pending.some((f) => f.created && now - Date.parse(f.created) < FOLDER_QUIET_MINUTES * 60_000)) return null;
  await recordFolderDocuments(form.id, files, form.application_ids || []);

  // The check covers the whole folder, so its summary is the state of the company's documents now.
  const isPending = new Set(pending.map((f) => f.id));
  const owners = new Map((await pool.query<{ id: string; nric: string }>(
    `SELECT drive_file_id AS id, MAX(learner_nric) AS nric FROM order_intake_document WHERE drive_file_id = ANY($1::text[]) AND learner_nric IS NOT NULL GROUP BY drive_file_id`,
    [files.map((f) => f.id)])).rows.map((r) => [r.id, r.nric]));
  const checked: DocForCheck[] = [];
  const attachments: GmailAttachment[] = [];
  const attachedFiles: Array<{ id: string; md5: string | null }> = [];
  const tooLarge: FolderFile[] = [];
  for (const f of files) {
    let text: string | null = null;
    if (f.bytes > STAFF_EMAIL_MAX_ATTACHMENT_BYTES) { if (isPending.has(f.id)) tooLarge.push(f); }
    else {
      const got = await download(drive, f);
      text = got.text;
      if (isPending.has(f.id)) {
        attachments.push({ filename: f.name, contentType: f.mimeType, content: got.content });
        attachedFiles.push({ id: f.id, md5: f.md5 ?? contentMd5(got.content) });
      }
    }
    checked.push({ name: f.name, learnerNric: owners.get(f.id) ?? null, text });
  }
  const declared = !!form.document_check?.declarations;
  const check = checkSupportingDocuments({
    learners: await folderLearners(form.drive_folder_id), company: { name: form.company_name, uen: form.uen },
    docs: checked, declarationTrue: declared, declarationDocuments: declared,
  });
  const waiting = (await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM public.company_application
      WHERE id = ANY($1::uuid[]) AND auto_enrol_status = 'awaiting_verification' AND ca_cancelled_at IS NULL AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NULL`,
    [form.application_ids || []])).rows[0].n;

  const mail = await sendAddedDocumentsEmail({
    orderNumber: form.order_number || '', courseTitle: form.course_title || form.course_code || '', courseCode: form.course_code || '',
    startDate: form.start_date, endDate: form.end_date, courseRunId: form.course_run_id || '',
  }, {
    companyName: form.company_name, uen: form.uen, submissionId: form.id, check, attachments, folderLink: folderLink(form.drive_folder_id),
    tooLarge: tooLarge.map((f) => ({ name: f.name, link: f.link })), otherFiles: newOthers, learnersWaiting: waiting, classPending: form.held,
  });
  if (mail.status !== 'sent') throw new Error(`the documents were not emailed to staff: ${mail.detail || mail.status}`);
  const missed = new Set(mail.notAttached ?? []);
  await markDocumentsEmailed([...attachedFiles.filter((_, i) => !missed.has(i)), ...tooLarge.map((f) => ({ id: f.id, md5: f.md5 ?? null }))]);
  await pool.query(
    `UPDATE order_intake_company_submission SET document_check = $2::jsonb, folder_others_told = $3::text[] WHERE id = $1`,
    [form.id, JSON.stringify(check), [...form.folder_others_told, ...newOthers]]);
  if (missed.size) throw new Error(`${missed.size} document(s) were not emailed to staff: ${mail.detail || ''}`);
  return pending.length;
}

export async function emailCompanyFolderDocuments(options: { drive?: drive_v3.Drive; now?: number } = {}): Promise<FolderDocumentsSummary> {
  await ensureOrderIntakeSchema();
  const now = options.now ?? Date.now();
  // The newest form of each folder, until 90 days after it was sent or the class has ended, whichever is later.
  const { rows } = await pool.query<FormRow>(
    `SELECT DISTINCT ON (s.drive_folder_id) s.id::text AS id, s.drive_folder_id, s.company_name, s.uen, s.application_ids::text[] AS application_ids,
            s.held_form IS NOT NULL AS held, s.document_check, s.folder_others_told, i.order_number, i.course_code,
            COALESCE(c.title, i.course_title) AS course_title, COALESCE(r.course_run_id::text, i.external_run_id) AS course_run_id,
            i.start_date::text AS start_date, i.end_date::text AS end_date,
            s.submitted_at > to_timestamp($2::double precision / 1000) - interval '${FOLDER_QUIET_MINUTES} minutes' AS recent
       FROM order_intake_company_submission s
       JOIN order_intake i ON i.id = s.order_intake_id
       LEFT JOIN public.course_run r ON r.id = i.course_run_uuid
       LEFT JOIN public.course c ON c.id = r.course_id
      WHERE s.submitted_at >= $1::timestamptz AND NULLIF(s.drive_folder_id, '') IS NOT NULL
        AND (s.submitted_at > now() - interval '90 days' OR COALESCE(i.end_date, i.start_date) >= CURRENT_DATE)
      ORDER BY s.drive_folder_id, s.submitted_at DESC`, [FOLDERS_OPEN_SINCE, now]);
  const out: FolderDocumentsSummary = { folders: 0, emailed: [], waiting: 0, errors: [] };
  if (!rows.length) return out;
  const drive = options.drive ?? await getDriveClient();
  for (const form of rows) {
    if (await runStopRequested()) break;
    if (form.recent) { out.waiting++; continue; }
    out.folders++;
    try {
      const sent = await withDaLock(pool, `company-folder-documents:${form.drive_folder_id}`, () => emailFolder(drive, form, now));
      if (sent === null) out.waiting++;
      else if (sent) out.emailed.push({ company: form.company_name, files: sent });
    } catch (e: any) {
      // Staff deleted the folder for good: nothing to send. (A folder in the bin lists no files.)
      if (Number(e?.code ?? e?.response?.status) === 404) continue;
      out.errors.push(`${form.company_name}: ${e?.message || e}`);
    }
  }
  return out;
}
