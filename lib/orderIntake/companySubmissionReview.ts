import pool from '../db';
import { ensureCompanyApplicationsTable } from '../companyApplicationsTable';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { getDriveClient } from '../google-drive/drive-helpers';
import { listFolderDocuments } from './companyDocsFolder';
import { releaseCompanyLearners } from './companySubmission';
import { ensureStaffTeamTable } from '../staffTeams/staffTeams';
import { escapeHtml, htmlFactTable, htmlRowTable, learnerEnrolState, type ReviewLearner } from './orderIntakeRule';

/**
 * Review of one submitted company enrolment form (user rule, 2026-12-16): the Finance team and
 * the Operations team can always open the completed form and download its supporting documents,
 * and an admin enrols every learner on it with one button. Rule: submissionReviewAccess in
 * ./orderIntakeRule.ts. Page: /supporting-documents/<submission id>.
 */
export interface SubmissionReview {
  id: string;
  companyName: string;
  uen: string;
  contactName: string | null;
  contactDesignation: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  submittedAt: string;
  driveFolderLink: string | null;
  orderNumber: string | null;
  courseCode: string | null;
  learners: ReviewLearner[];
  documents: Array<{ driveFileId: string; name: string; mimeType: string | null; bytes: number; forLearner: boolean }>;
  /** Files in the company's folder that are not an accepted type: shown to staff, never recorded or zipped. */
  otherFiles: string[];
}

/** True when the signed-in account's own login email is a Finance or Operations team member (added addresses do not count). */
export async function isStaffTeamMember(userId: string): Promise<boolean> {
  await ensureStaffTeamTable();
  const { rows } = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM staff_team_member m
       JOIN app_user u ON u.id::text = $1
      WHERE lower(trim(m.email)) = lower(trim(u.email))`,
    [userId]);
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * The company may add documents to its Drive folder after the form (user rule, 2027-01-02), and nothing tells
 * the TMS: the folder is read when staff open the review page or the ZIP. A file not on record yet is
 * recorded, and a waiting learner with no document gets the first one, for Check Supporting Document.
 * Two forms of the same company share a folder, so a file an earlier form recorded is listed on both.
 */
async function syncFolderDocuments(submissionId: string, folderId: string, applicationIds: string[]): Promise<string[]> {
  const { files, others } = await listFolderDocuments(await getDriveClient(), folderId);
  let added: { id: string; link: string | null } | null = null;
  for (const f of files) {
    const saved = await pool.query(
      `INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, mime_type, bytes, web_view_link)
       SELECT $1::uuid, $2::text, $3, $4, $5, $6
        WHERE NOT EXISTS (SELECT 1 FROM order_intake_document WHERE submission_id = $1::uuid AND drive_file_id = $2::text)`,
      [submissionId, f.id, f.name, f.mimeType, f.bytes, f.link]);
    if (saved.rowCount && !added) added = f;
  }
  if (added && applicationIds.length) {
    await pool.query(
      `UPDATE public.company_application
          SET supporting_doc_drive_file_id = $2, supporting_doc_drive_web_view_link = $3, supporting_doc_uploaded_at = now(), updated_at = now()
        WHERE id = ANY($1::uuid[]) AND NULLIF(supporting_doc_drive_file_id, '') IS NULL AND auto_enrol_status = 'awaiting_verification'`,
      [applicationIds, added.id, added.link]);
  }
  return others;
}

export async function loadSubmissionReview(id: string): Promise<SubmissionReview | null> {
  await ensureOrderIntakeSchema();
  const s = (await pool.query(
    `SELECT s.id, s.company_name, s.uen, s.contact_name, s.contact_designation, s.contact_phone, s.contact_email,
            s.submitted_at, s.drive_folder_id, s.drive_folder_link, s.application_ids, i.order_number, i.course_code
       FROM order_intake_company_submission s JOIN order_intake i ON i.id = s.order_intake_id
      WHERE s.id = $1`, [id])).rows[0];
  if (!s) return null;
  await ensureCompanyApplicationsTable();
  let otherFiles: string[] = [];
  if (s.drive_folder_id) {
    otherFiles = await syncFolderDocuments(id, s.drive_folder_id, s.application_ids || [])
      .catch((e): string[] => { console.error('[company form review] Drive folder not read:', e?.message); return []; });
  }
  const learners = (await pool.query(
    `SELECT id, trainee_full_name, trainee_nric, date_of_birth, trainee_email, trainee_phone, trainee_highest_qualification,
            supporting_doc_verification_status, auto_enrol_status, auto_enrol_error, enrolment_id, ca_cancelled_at
       FROM public.company_application WHERE id = ANY($1::uuid[]) ORDER BY created_at, trainee_full_name`,
    [s.application_ids || []])).rows;
  const documents = (await pool.query(
    `SELECT drive_file_id, file_name, mime_type, bytes, learner_nric FROM order_intake_document WHERE submission_id = $1 ORDER BY created_at, file_name`,
    [id])).rows;
  return {
    id: s.id, companyName: s.company_name, uen: s.uen, contactName: s.contact_name, contactDesignation: s.contact_designation,
    contactPhone: s.contact_phone, contactEmail: s.contact_email, submittedAt: new Date(s.submitted_at).toISOString(),
    driveFolderLink: s.drive_folder_link, orderNumber: s.order_number, courseCode: s.course_code,
    learners: learners.map((l: any) => ({
      id: l.id, fullName: l.trainee_full_name || '', nric: l.trainee_nric || '', dateOfBirth: l.date_of_birth || '',
      email: l.trainee_email || '', mobile: l.trainee_phone || '', qualification: l.trainee_highest_qualification || '',
      documentStatus: l.supporting_doc_verification_status || null, autoEnrolStatus: l.auto_enrol_status || null,
      autoEnrolError: l.auto_enrol_error || null, enrolmentId: String(l.enrolment_id || '').trim() || null, cancelled: !!l.ca_cancelled_at,
    })),
    documents: documents.map((d: any) => ({
      driveFileId: d.drive_file_id, name: d.file_name, mimeType: d.mime_type, bytes: Number(d.bytes || 0), forLearner: !!d.learner_nric,
    })),
    otherFiles,
  };
}

/** The completed form as one HTML file, put in the ZIP beside the documents. */
export function completedFormHtml(review: SubmissionReview): string {
  const when = new Date(review.submittedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Company enrolment form: ${escapeHtml(review.companyName)}</title></head>`
    + `<body style="font-family:Arial,sans-serif;font-size:14px;"><h1 style="font-size:18px;">Company enrolment form</h1>`
    + htmlFactTable([
      ['Company', review.companyName], ['UEN', review.uen], ['Contact person', review.contactName || ''], ['Designation', review.contactDesignation || ''],
      ['Contact number', review.contactPhone || ''], ['Contact email', review.contactEmail || ''],
      ['Order number', review.orderNumber || ''], ['Course code', review.courseCode || ''], ['Submitted', when],
    ])
    + htmlRowTable(['#', 'Full name', 'NRIC / FIN', 'Date of birth', 'Email', 'Mobile', 'Highest qualification'],
      review.learners.map((l, i) => [i + 1, l.fullName, l.nric, l.dateOfBirth, l.email, l.mobile, l.qualification]))
    + `</body></html>`;
}

export interface EnrolAllResult { started: number; alreadyEnrolled: number; inProgress: number; cancelled: number }

/**
 * The admin's one button: every learner on the form who still waits is marked verified and
 * released to the usual company application enrolment (TPGateway, grant, invoice), which runs
 * in the background. A learner already enrolled, already released or cancelled is left alone,
 * so pressing the button twice enrols nobody twice.
 */
export async function enrolAllLearners(review: SubmissionReview, verifiedBy: string | null): Promise<EnrolAllResult> {
  const result: EnrolAllResult = { started: 0, alreadyEnrolled: 0, inProgress: 0, cancelled: 0 };
  const waiting = review.learners.filter((l) => {
    const state = learnerEnrolState(l);
    if (state === 'enrolled') result.alreadyEnrolled++;
    else if (state === 'cancelled') result.cancelled++;
    else if (state === 'in_progress') result.inProgress++;
    return state === 'waiting';
  }).map((l) => l.id);
  if (!waiting.length) return result;
  // One statement claims the rows, so two admins pressing at once start each learner once; the
  // enrolment result then goes to the Finance team to check (releaseCompanyLearners).
  const released = await releaseCompanyLearners(waiting, verifiedBy);
  result.started = released.length;
  result.inProgress += waiting.length - released.length;
  return result;
}
