import fs from 'node:fs';
import pool from '../db';
import { getDriveClient, findSubfolder, createSubfolder } from '../google-drive/drive-helpers';
import { getEnrolmentRunContext } from '../learner/enrolmentDetailRequest';
import type { GmailAttachment } from '../gmailOauthSend';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { checkSupportingDocuments, docCheckHtml, type DocCheckResult } from './supportingDocCheckRule';
import { supportingDocText } from './supportingDocText';
import { loadOrderIntakeSettings } from './orderIntakeSettings';
import { sendStaffFormEmail, siteUrl, type OrderEmailResult } from './orderIntakeEmail';
import type { IntakeRow } from './orderIntake';
import {
  SUPPORTING_DOCS_FOLDER_NAME, htmlFactTable, htmlRowTable, safeFileName, supportingDocFolderName, supportingDocsDownloadPath, toDmy,
  type CompanySubmissionInput,
} from './orderIntakeRule';

/**
 * The company-sponsored enrolment form (replaces the Excel template, user rule 2026-12-15).
 *
 * One submit: the supporting documents go to Google Drive in
 *   <Tertiary WSQ Projects> / WSQ Supporting Document / <YYYY-MM-DD> - <company name>
 * (the parent folder is a setting, never code; the files keep the folder's own sharing: no
 * public link), each learner becomes a company application row that WAITS
 * (auto_enrol_status = 'awaiting_verification') and staff, with the Finance and Operations teams,
 * get the completed form by email with the documents attached and a link that downloads all of
 * them as one ZIP (/supporting-documents/<submission>, staff sign-in). Nothing is sent to TPGateway here: staff verify the documents
 * (Check Supporting Document), and that verdict releases the row to the usual company
 * application enrolment (pages/api/admin/ca-verify-and-send.ts).
 */
export const AWAITING_VERIFICATION = 'awaiting_verification';

export interface UploadedDoc {
  /** Temporary file on disk (formidable). */
  path: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Set when the company attached the file to one learner. */
  learnerNric?: string;
}

export interface CompanySubmissionResult {
  submissionId: string;
  learners: number;
  created: number;
  updated: number;
  alreadyEnrolled: number;
  documents: number;
  driveFolderLink: string | null;
  documentCheck: DocCheckResult;
  email: OrderEmailResult;
}

export class CompanyFormError extends Error {}


async function supportingFolder(parentId: string, companyName: string): Promise<{ id: string; link: string }> {
  const drive = await getDriveClient();
  const root = (await findSubfolder(drive, parentId, SUPPORTING_DOCS_FOLDER_NAME))
    ?? (await createSubfolder(drive, parentId, SUPPORTING_DOCS_FOLDER_NAME));
  const name = supportingDocFolderName(new Date(), companyName);
  // A second submit from the same company on the same day lands in the same folder.
  const id = (await findSubfolder(drive, root, name)) ?? (await createSubfolder(drive, root, name));
  return { id, link: `https://drive.google.com/drive/folders/${id}` };
}

export async function submitCompanyForm(intake: IntakeRow, data: CompanySubmissionInput, docs: UploadedDoc[]): Promise<CompanySubmissionResult> {
  await ensureOrderIntakeSchema();
  const settings = await loadOrderIntakeSettings();
  const run = intake.course_run_uuid ? await getEnrolmentRunContext(intake.course_run_uuid) : null;
  if (!run) throw new CompanyFormError('The class for this order is not ready yet. Please try again later.');
  if (docs.length && !settings.driveParentFolderId) {
    throw new CompanyFormError('Documents cannot be received at the moment. Please contact us.');
  }

  // 1. Documents → Google Drive.
  let folder: { id: string; link: string } | null = null;
  const stored: Array<UploadedDoc & { fileId: string; link: string | null; name: string }> = [];
  if (docs.length) {
    folder = await supportingFolder(settings.driveParentFolderId!, data.companyName);
    const drive = await getDriveClient();
    for (const doc of docs) {
      const name = `${doc.learnerNric ? `${doc.learnerNric}_` : ''}${safeFileName(doc.filename)}`;
      const created = await drive.files.create({
        requestBody: { name, parents: [folder.id] },
        media: { mimeType: doc.mimeType || 'application/octet-stream', body: fs.createReadStream(doc.path) },
        fields: 'id, webViewLink',
      });
      stored.push({ ...doc, fileId: created.data.id!, link: created.data.webViewLink ?? null, name });
    }
  }

  // The automatic document check (lib/orderIntake/supportingDocCheckRule.ts): advisory, for Finance.
  const texts = await Promise.all(docs.map((d) => supportingDocText(d.path, d.filename, d.mimeType)));
  const docCheck = checkSupportingDocuments({
    learners: data.learners.map((l) => ({ fullName: l.fullName, nric: l.nric })),
    docs: stored.length
      ? stored.map((d) => ({ name: d.name, learnerNric: d.learnerNric ?? null, text: texts[docs.findIndex((x) => x.path === d.path)] ?? null }))
      : docs.map((d, i) => ({ name: d.filename, learnerNric: d.learnerNric ?? null, text: texts[i] ?? null })),
    declarationTrue: data.declarationTrue, declarationDocuments: data.declarationDocuments,
  });

  // 2. The submission, its documents and one company application per learner.
  const submission = (await pool.query<{ id: string }>(
    `INSERT INTO order_intake_company_submission
       (order_intake_id, company_name, uen, contact_name, contact_designation, contact_phone, contact_email,
        consent_marketing, learner_count, drive_folder_id, drive_folder_link, document_check)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb) RETURNING id`,
    [intake.id, data.companyName, data.uen, data.contactName, data.contactDesignation, data.contactPhone, data.contactEmail,
      data.consentMarketing, data.learners.length, folder?.id ?? null, folder?.link ?? null, JSON.stringify(docCheck)],
  )).rows[0];
  for (const doc of stored) {
    await pool.query(
      `INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, mime_type, bytes, web_view_link, learner_nric)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [submission.id, doc.fileId, doc.name, doc.mimeType, doc.size, doc.link, doc.learnerNric ?? null]);
  }

  const startDmy = toDmy(run.start_date);
  const general = stored.find((d) => !d.learnerNric) ?? null;
  const applicationIds: string[] = [];
  let created = 0, updated = 0, alreadyEnrolled = 0;
  for (const learner of data.learners) {
    // The document staff check this learner against: their own, else the company's first one.
    const doc = stored.find((d) => d.learnerNric === learner.nric) ?? general;
    const fields: Record<string, unknown> = {
      course_title: run.title,
      course_start_date: startDmy,
      trainee_identity_type: learner.identityType,
      trainee_full_name: learner.fullName,
      trainee_id_type: learner.idType,
      trainee_nric: learner.nric,
      date_of_birth: toDmy(learner.dateOfBirth),
      trainee_email: learner.email,
      trainee_phone: learner.mobile,
      trainee_highest_qualification: learner.qualification,
      employer_org_name: data.companyName,
      employer_uen: data.uen,
      employer_contact_name: data.contactName,
      employer_contact_designation: data.contactDesignation,
      employer_contact_phone: data.contactPhone,
      employer_contact_email: data.contactEmail,
      ssg_funding_before: learner.fundedBefore,
      consent_ssg_terms: 'Yes',
      declaration_truthful: 'Yes',
      consent_marketing: data.consentMarketing ? 'Yes' : 'No',
      course_reference_number: intake.course_code,
      course_run_id: run.course_run_id,
      order_intake_id: intake.id,
    };
    if (doc) {
      Object.assign(fields, {
        supporting_doc_drive_file_id: doc.fileId, supporting_doc_drive_web_view_link: doc.link,
        supporting_doc_uploaded_at: new Date(), supporting_doc_verification_status: null,
        supporting_doc_verified_at: null, supporting_doc_verified_by: null,
      });
    }
    const columns = Object.keys(fields);
    const values = Object.values(fields);
    const find = () => pool.query<{ id: string; enrolment_id: string | null }>(
      `SELECT id, enrolment_id FROM public.company_application
        WHERE LOWER(TRIM(COALESCE(trainee_nric, ''))) = LOWER($1) AND LOWER(TRIM(COALESCE(employer_uen, ''))) = LOWER($2)
          AND LOWER(TRIM(COALESCE(course_title, ''))) = LOWER(TRIM($3))
          AND LOWER(TRIM(COALESCE(course_start_date, ''))) = ANY($4::text[]) AND ca_cancelled_at IS NULL
        ORDER BY created_at LIMIT 1`,
      [learner.nric, data.uen, run.title, [startDmy, String(run.start_date || '').slice(0, 10), startDmy.replace(/-/g, '/')]]);
    const update = async (id: string) => {
      await pool.query(
        `UPDATE public.company_application SET ${columns.map((c, i) => `${c} = $${i + 2}`).join(', ')},
                auto_enrol_status = '${AWAITING_VERIFICATION}', auto_enrol_error = NULL, updated_at = now()
          WHERE id = $1`, [id, ...values]);
      updated++;
      applicationIds.push(id);
    };
    const existing = (await find()).rows[0];
    if (existing && String(existing.enrolment_id || '').trim()) { alreadyEnrolled++; applicationIds.push(existing.id); continue; }
    if (existing) { await update(existing.id); continue; }
    try {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO public.company_application (${columns.join(', ')}, auto_enrol_status)
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}, '${AWAITING_VERIFICATION}') RETURNING id`, values);
      created++;
      applicationIds.push(inserted.rows[0].id);
    } catch (e: any) {
      // Two submits at once: the unique index kept one row; fill that one.
      const raced = e?.code === '23505' ? (await find()).rows[0] : null;
      if (!raced) throw e;
      await update(raced.id);
    }
  }
  await pool.query(`UPDATE order_intake_company_submission SET application_ids = $2::uuid[] WHERE id = $1`, [submission.id, applicationIds]);
  await pool.query(
    `UPDATE order_intake
        SET state = 'form_submitted', form_kind = 'company', form_submitted_at = COALESCE(form_submitted_at, NOW()), last_error = NULL,
            company = $2::jsonb, updated_at = NOW()
      WHERE id = $1 AND state NOT IN ('cancelled', 'skipped')`,
    [intake.id, JSON.stringify({ name: data.companyName, uen: data.uen, contactName: data.contactName, contactEmail: data.contactEmail, contactPhone: data.contactPhone })]);

  // 3. The form data to staff, documents attached.
  const attachments: GmailAttachment[] = stored.map((d) => ({ filename: d.name, contentType: d.mimeType, content: fs.readFileSync(d.path) }));
  const formDataHtml =
    htmlFactTable([
      ['Company', data.companyName], ['UEN', data.uen], ['Contact person', data.contactName], ['Designation', data.contactDesignation],
      ['Contact number', data.contactPhone], ['Contact email', data.contactEmail],
      ['Consent to SSG terms', 'Yes'], ['Declaration', 'Yes'], ['Documents cover every learner (declared)', data.declarationDocuments ? 'Yes' : 'No'],
      ['Marketing consent', data.consentMarketing ? 'Yes' : 'No'],
    ]) +
    htmlRowTable(
      ['#', 'Full name', 'Identity', 'ID type', 'NRIC / FIN', 'Date of birth', 'Email', 'Mobile', 'Highest qualification', 'SSG funding before'],
      data.learners.map((l, i) => [i + 1, l.fullName, l.identityType, l.idType, l.nric, toDmy(l.dateOfBirth), l.email, l.mobile, l.qualification, l.fundedBefore]),
    ) +
    docCheckHtml(docCheck);
  let email: OrderEmailResult;
  try {
    email = await sendStaffFormEmail(
      { orderNumber: intake.order_number || '', courseTitle: run.title, courseCode: intake.course_code, startDate: run.start_date, endDate: run.end_date, courseRunId: run.course_run_id },
      {
        sponsorship: 'Company-sponsored', formDataHtml, driveFolderLink: folder?.link, attachments,
        downloadAllLink: stored.length && siteUrl() ? `${siteUrl()}${supportingDocsDownloadPath(submission.id)}` : null,
        enrolmentResult: `Not enrolled yet: ${data.learners.length} learner(s) wait for document verification. `
          + 'Open Company Applications → Check Supporting Document, verify each learner, and the TMS enrols them on TPGateway.'
          + (alreadyEnrolled ? ` ${alreadyEnrolled} learner(s) were already enrolled.` : ''),
      }, { dryRun: false });
  } catch (e: any) {
    email = { status: 'failed', to: [], cc: [], subject: '', detail: e?.message || String(e) };
  }
  await pool.query(
    `UPDATE order_intake_company_submission SET staff_email_status = $2, staff_email_sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE NULL END WHERE id = $1`,
    [submission.id, email.status]);

  return {
    submissionId: submission.id, learners: data.learners.length, created, updated, alreadyEnrolled,
    documents: stored.length, driveFolderLink: folder?.link ?? null, documentCheck: docCheck, email,
  };
}

/**
 * Staff verified a learner's supporting document. A row that came from the company form and
 * still waits is released: 'pending', and the caller starts the usual enrolment for it.
 */
export async function releaseVerifiedApplication(companyApplicationId: string): Promise<boolean> {
  const released = await pool.query(
    `UPDATE public.company_application SET auto_enrol_status = 'pending', auto_enrol_error = NULL, updated_at = now()
      WHERE id = $1 AND auto_enrol_status = '${AWAITING_VERIFICATION}' AND ca_cancelled_at IS NULL
        AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NULL
      RETURNING id`, [companyApplicationId]);
  return (released.rowCount ?? 0) > 0;
}
