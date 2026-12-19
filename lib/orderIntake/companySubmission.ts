import fs from 'node:fs';
import pool from '../db';
import { getDriveClient, findSubfolder, createSubfolder } from '../google-drive/drive-helpers';
import { getEnrolmentRunContext } from '../learner/enrolmentDetailRequest';
import type { GmailAttachment } from '../gmailOauthSend';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { AUTO_DOC_CHECK_VERIFIER, checkSupportingDocuments, docCheckHtml, documentsCoverEveryLearner, type DocCheckResult } from './supportingDocCheckRule';
import { bulkProcessCompanyApplications } from '../autoEnrolCompanyApplications';
import { enrolmentFormName, ibfCompanyRows, type IbfCompanyInfo } from '../forms/ibfFormRule';
import {
  formDataFileName, formDataWorkbook, formSummaryHtml, XLSX_MIME, type FormLearner, type FormSubmissionSummary,
} from './formDataWorkbookRule';
import { supportingDocText } from './supportingDocText';
import { loadOrderIntakeSettings } from './orderIntakeSettings';
import { sendSfecApplyGuideEmail, sendStaffFormEmail, siteUrl, type OrderEmailResult } from './orderIntakeEmail';
import type { IntakeRow } from './orderIntake';
import {
  courseDatesLabel, supportingDocsFolderNameFor, safeFileName, supportingDocFolderName, supportingDocsDownloadPath, toDmy,
  type CompanySubmissionInput,
} from './orderIntakeRule';

/**
 * The company-sponsored enrolment form (replaces the Excel template, user rule 2026-12-15).
 *
 * One submit: the supporting documents go to Google Drive in
 *   <Tertiary WSQ Projects> / WSQ Supporting Document / <YYYY-MM-DD> - <company name>
 *   (an IBF class: <Tertiary WSQ Projects> / IBF Supporting Document / <YYYY-MM-DD> - <company name>)
 * (the parent folder is a setting, never code; the files keep the folder's own sharing: no
 * public link), each learner becomes a company application row that WAITS
 * (auto_enrol_status = 'awaiting_verification') and staff, with the Finance and Operations teams,
 * get the completed form by email with the documents attached and a link that downloads all of
 * them as one ZIP (/supporting-documents/<submission>, staff sign-in). When all the supporting
 * documents are in (documentsCoverEveryLearner, user rule 2026-12-17) and the order flow's auto-enrol
 * switch is on, the learners are released at once to the usual company application enrolment
 * (TPGateway, grant, invoice) and the enrolment result goes to the Finance team to check, Cc the
 * Operations team. Otherwise they wait: staff verify the documents (Check Supporting Document, or
 * Enrol all learners on the review page), and that releases them the same way.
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
  /** Learners released to enrolment at once because every one is covered by the documents. */
  autoEnrolled: number;
  email: OrderEmailResult;
}

export class CompanyFormError extends Error {}


async function supportingFolder(parentId: string, companyName: string, ibf: boolean): Promise<{ id: string; link: string }> {
  const drive = await getDriveClient();
  // WSQ Supporting Document, or IBF Supporting Document for an IBF class (user request, 2026-12-17).
  const rootName = supportingDocsFolderNameFor(ibf);
  const root = (await findSubfolder(drive, parentId, rootName))
    ?? (await createSubfolder(drive, parentId, rootName));
  const name = supportingDocFolderName(new Date(), companyName);
  // A second submit from the same company on the same day lands in the same folder.
  const id = (await findSubfolder(drive, root, name)) ?? (await createSubfolder(drive, root, name));
  return { id, link: `https://drive.google.com/drive/folders/${id}` };
}

export async function submitCompanyForm(
  intake: IntakeRow, data: CompanySubmissionInput, docs: UploadedDoc[], ibfInfo: IbfCompanyInfo | null = null,
): Promise<CompanySubmissionResult> {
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
    folder = await supportingFolder(settings.driveParentFolderId!, data.companyName, run.ibf);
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
        consent_marketing, learner_count, drive_folder_id, drive_folder_link, document_check, ibf_info, plans_sfec)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14) RETURNING id`,
    [intake.id, data.companyName, data.uen, data.contactName, data.contactDesignation, data.contactPhone, data.contactEmail,
      data.consentMarketing, data.learners.length, folder?.id ?? null, folder?.link ?? null, JSON.stringify(docCheck),
      ibfInfo ? JSON.stringify(ibfInfo) : null, data.plansSfec],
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
  // Per learner (same order as data.learners): their application and, when already enrolled, the enrolment ID.
  const learnerApps: Array<{ id: string | null; enrolmentId: string | null }> = [];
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
      learnerApps.push({ id, enrolmentId: null });
    };
    const existing = (await find()).rows[0];
    if (existing && String(existing.enrolment_id || '').trim()) {
      alreadyEnrolled++; applicationIds.push(existing.id);
      learnerApps.push({ id: existing.id, enrolmentId: String(existing.enrolment_id).trim() });
      continue;
    }
    if (existing) { await update(existing.id); continue; }
    try {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO public.company_application (${columns.join(', ')}, auto_enrol_status)
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}, '${AWAITING_VERIFICATION}') RETURNING id`, values);
      created++;
      applicationIds.push(inserted.rows[0].id);
      learnerApps.push({ id: inserted.rows[0].id, enrolmentId: null });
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

  // All the supporting documents are in: enrol now, the result goes to Finance to check.
  const coverAll = documentsCoverEveryLearner(docCheck);
  const released = settings.autoEnrol && coverAll
    ? await releaseCompanyLearners(applicationIds, AUTO_DOC_CHECK_VERIFIER) : [];
  const waiting = data.learners.length - alreadyEnrolled - released.length;

  // 3. The form data to staff: a summary in the body, every learner in the attached Excel file
  //    (lib/orderIntake/formDataWorkbookRule.ts, user rule 2026-12-19), documents attached.
  const attachments: GmailAttachment[] = stored.map((d) => ({ filename: d.name, contentType: d.mimeType, content: fs.readFileSync(d.path) }));
  const releasedSet = new Set(released);
  const summary: FormSubmissionSummary = {
    form: enrolmentFormName('company', !!run.ibf || !!ibfInfo), sponsorship: 'Company-sponsored',
    courseTitle: run.title, courseCode: intake.course_code, courseDates: courseDatesLabel(run.start_date, run.end_date),
    courseRunId: run.course_run_id, orderNumber: intake.order_number || '',
    company: [
      ['Company', data.companyName], ['UEN', data.uen], ['Contact person', data.contactName], ['Designation', data.contactDesignation],
      ['Contact number', data.contactPhone], ['Contact email', data.contactEmail],
      ['Consent to SSG terms', 'Yes'], ['Declaration', 'Yes'], ['Documents cover every learner (declared)', data.declarationDocuments ? 'Yes' : 'No'],
      ['Supporting documents', stored.length ? `${stored.length} file(s)` : 'None uploaded'],
      ['Marketing consent', data.consentMarketing ? 'Yes' : 'No'],
      ['Will use the Enhanced SFEC', data.plansSfec ? 'Yes: the how-to-claim email is sent to the contact; the invoice email waits for the SFEC claim ID (Finance → Claim Management → Enhanced SFEC Claim)' : 'No'],
      ...(ibfInfo ? ibfCompanyRows(ibfInfo) : []),
    ],
    learners: data.learners.map((l, i): FormLearner => {
      const app = learnerApps[i];
      const state = app?.enrolmentId ? 'enrolled' : app?.id && releasedSet.has(app.id) ? 'enrolling' : 'waiting';
      return {
        fullName: l.fullName, nric: l.nric, identityType: l.identityType, idType: l.idType, dateOfBirth: toDmy(l.dateOfBirth),
        email: l.email, mobile: l.mobile, qualification: l.qualification, fundedBefore: l.fundedBefore,
        state, enrolmentId: app?.enrolmentId ?? null,
        note: state === 'enrolled' ? 'Already enrolled before this form'
          : state === 'enrolling' ? 'Supporting documents in: enrolment result follows to Finance'
          : 'Waiting for document verification (review page: Enrol all learners)',
        extra: docCheckCoverage(docCheck, l.nric),
      };
    }),
  };
  const dataFileName = formDataFileName(run.course_run_id, data.companyName);
  const formDataHtml = formSummaryHtml(summary, dataFileName) + docCheckHtml(docCheck);
  const dataFile: GmailAttachment = { filename: dataFileName, contentType: XLSX_MIME, content: formDataWorkbook(summary) };
  let email: OrderEmailResult;
  try {
    email = await sendStaffFormEmail(
      { orderNumber: intake.order_number || '', courseTitle: run.title, courseCode: intake.course_code, startDate: run.start_date, endDate: run.end_date, courseRunId: run.course_run_id },
      {
        sponsorship: 'Company-sponsored', formDataHtml, driveFolderLink: folder?.link, attachments, dataFile,
        downloadAllLink: stored.length && siteUrl() ? `${siteUrl()}${supportingDocsDownloadPath(submission.id)}` : null,
        enrolmentResult: (released.length
          ? `Enrolling now: all the supporting documents are in, so ${released.length} learner(s) are being enrolled on TPGateway. `
            + 'The enrolment result follows to the Finance team to check against the documents.'
          : `Not enrolled yet: ${waiting} learner(s) wait for document verification`
            + (!coverAll ? ' (the documents do not cover every learner, or a declaration is missing)'
              : !settings.autoEnrol ? ' (auto-enrol is off in Order Enrolment Emails)' : '')
            + '. Open the review page and press Enrol all learners, or Company Applications → Check Supporting Document; the TMS then enrols them on TPGateway.')
          + (alreadyEnrolled ? ` ${alreadyEnrolled} learner(s) were already enrolled.` : ''),
      }, { dryRun: false });
  } catch (e: any) {
    email = { status: 'failed', to: [], cc: [], subject: '', detail: e?.message || String(e) };
  }
  await pool.query(
    `UPDATE order_intake_company_submission SET staff_email_status = $2, staff_email_sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE NULL END WHERE id = $1`,
    [submission.id, email.status]);

  // 4. Enhanced SFEC: a company that will use it is shown how to claim it (lib/finance/sfecApplyGuideRule.ts).
  if (data.plansSfec) {
    try {
      const guide = await sendSfecApplyGuideEmail(
        { orderNumber: intake.order_number || '', courseTitle: run.title, courseCode: intake.course_code, startDate: run.start_date, endDate: run.end_date, courseRunId: run.course_run_id },
        { contactName: data.contactName, contactEmail: data.contactEmail, employerName: data.companyName, learnerNames: data.learners.map((l) => l.fullName) },
        { dryRun: false });
      if (guide.status === 'sent') await pool.query(`UPDATE order_intake_company_submission SET sfec_guide_sent_at = NOW() WHERE id = $1`, [submission.id]);
      else console.warn(`[company-form] Enhanced SFEC guide ${guide.status}: ${guide.detail || ''}`);
    } catch (e: any) {
      console.error('[company-form] Enhanced SFEC guide failed:', e?.message);
    }
  }

  return {
    submissionId: submission.id, learners: data.learners.length, created, updated, alreadyEnrolled,
    documents: stored.length, driveFolderLink: folder?.link ?? null, documentCheck: docCheck, autoEnrolled: released.length, email,
  };
}

/** The automatic document check for one learner, as Excel columns. */
function docCheckCoverage(check: DocCheckResult, nric: string): Array<[string, string]> {
  const r = check.learners.find((l) => l.nric === nric);
  if (!r) return [];
  const label = r.status === 'named' ? 'Named in a document' : r.status === 'unreadable' ? 'Scanned file: check by eye' : 'Not named in any document';
  return [['Document check', label], ['Found in', r.foundIn.join(', ')]];
}

/**
 * Releases waiting company applications to the usual enrolment (TPGateway, grant, invoice), in one
 * claiming UPDATE, so a second caller (a double submit, two staff pressing Enrol all) starts nobody
 * twice. The enrolment runs in the background; once it has finished, the website order's flow runs
 * again, which emails the enrolment result To the Finance team, Cc the Operations team (template
 * order_enrolment_result, sent once per result). Returns the released ids.
 */
export async function releaseCompanyLearners(applicationIds: string[], verifiedBy: string | null): Promise<string[]> {
  if (!applicationIds.length) return [];
  const released = (await pool.query<{ id: string; order_intake_id: string | null }>(
    `UPDATE public.company_application
        SET supporting_doc_verification_status = 'verified', supporting_doc_verified_at = now(), supporting_doc_verified_by = $2,
            auto_enrol_status = 'pending', auto_enrol_error = NULL, updated_at = now()
      WHERE id = ANY($1::uuid[]) AND auto_enrol_status = '${AWAITING_VERIFICATION}' AND ca_cancelled_at IS NULL
        AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NULL
      RETURNING id, order_intake_id::text`, [applicationIds, verifiedBy])).rows;
  if (released.length) {
    const ids = released.map((r) => r.id);
    const intakes = Array.from(new Set(released.map((r) => r.order_intake_id).filter((v): v is string => !!v)));
    setImmediate(() => {
      bulkProcessCompanyApplications(ids)
        .then(async () => {
          const { processOrderIntake } = await import('./orderIntake');
          for (const id of intakes) await processOrderIntake(id, { dryRun: false }).catch((e) => console.error('[company form] enrolment result:', e?.message));
        })
        .catch((e) => console.error('[company form] enrolment failed:', e?.message));
    });
  }
  return released.map((r) => r.id);
}
