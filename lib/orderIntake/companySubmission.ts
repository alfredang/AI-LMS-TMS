import fs from 'node:fs';
import pool from '../db';
import { getDriveClient } from '../google-drive/drive-helpers';
import { getEnrolmentRunContext } from '../learner/enrolmentDetailRequest';
import type { GmailAttachment } from '../gmailOauthSend';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { claimCompanySeats, companySeatRuns } from './companySeatRuns';
import { AUTO_DOC_CHECK_VERIFIER, checkSupportingDocuments, docCheckHtml, documentsCoverEveryLearner, type DocCheckResult } from './supportingDocCheckRule';
import { bulkProcessCompanyApplications } from '../autoEnrolCompanyApplications';
import { enrolmentFormName, ibfCompanyRows, type IbfCompanyInfo } from '../forms/ibfFormRule';
import {
  formDataFileName, formDataWorkbook, formLearnerCounts, formSummaryHtml, XLSX_MIME, type FormLearner, type FormLearnerCounts, type FormSubmissionSummary,
} from './formDataWorkbookRule';
import { supportingDocText } from './supportingDocText';
import { loadOrderIntakeSettings } from './orderIntakeSettings';
import { companyDocsFolder, type CompanyDocsFolder } from './companyDocsFolder';
import { contentMd5, markDocumentsEmailed } from './companyFolderDocuments';
import { sendCompanyDocsFolderEmail, sendStaffFormEmail, siteUrl, type OrderEmailResult } from './orderIntakeEmail';
import type { IntakeRow } from './orderIntake';
import {
  checkoutChoiceRows, courseDatesLabel, safeFileName, supportingDocsDownloadPath, toDmy,
  type CompanySubmissionInput,
  supportingDocTypeLabels,
} from './orderIntakeRule';
import { companyStopKeySql, isStopped, notStoppedSql } from '../sop/workflowStop';

/**
 * The company-sponsored enrolment form (replaces the Excel template, user rule 2026-12-15).
 *
 * One submit: the supporting documents go to Google Drive in
 *   <Tertiary WSQ Projects> / WSQ Supporting Document / <Course Run ID>_<Company Name>
 *   (an IBF class: <Tertiary WSQ Projects> / IBF Supporting Document / <Course Run ID>_<Company Name>)
 * (the parent folder is a setting, never code, and is never shared). Every form gets that folder, with or
 * without a file, and anyone with its link can edit it (user rule, 2027-01-02: companyDocsFolder.ts), so a
 * company whose network blocks the form's upload adds its documents there; the contact is emailed the link
 * when documents are still missing. Each learner becomes a company application row that WAITS
 * (auto_enrol_status = 'awaiting_verification') and staff, with the Finance and Operations teams,
 * get the completed form at once (user flow 2026-12-19: form and documents to Finance and
 * Operations BEFORE the enrolment), the data as an Excel file, the documents attached and a link that
 * downloads all of them as one ZIP (/supporting-documents/<submission>, staff sign-in). When all the
 * supporting documents are in (documentsCoverEveryLearner, user rule 2026-12-17) and the order flow's
 * auto-enrol switch is on, the learners are released at once to the usual company application
 * enrolment (TPGateway, grant, invoice); once the grants are in, the order flow emails the enrolment
 * result (enrolment ID, SSG grant, as Excel) To Finance, Cc Operations, then the Enhanced SFEC guide
 * when the company uses it. Otherwise they wait: staff verify the documents (Check Supporting
 * Document, or Enrol all learners on the review page), and that releases them the same way.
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
  /** Already in the company's Drive folder (a held form, heldCompanyForm.ts): read, not uploaded again. */
  drive?: { fileId: string; link: string | null };
}

export interface CompanySubmissionResult {
  submissionId: string;
  learners: number;
  created: number;
  updated: number;
  alreadyEnrolled: number;
  documents: number;
  driveFolderLink: string | null;
  /** The company's own upload folder; null when it could not be made or shared. `url` only when this form made it. */
  uploadFolder: { name: string; url: string | null; emailed: boolean } | null;
  documentCheck: DocCheckResult;
  /** Learners released to enrolment at once because every one is covered by the documents. */
  autoEnrolled: number;
  /** The staff email; null while it waits for the TPGateway enrolment (emailQueued). */
  email: OrderEmailResult | null;
  /** Learners are being enrolled: the staff email follows with their result. */
  emailQueued: boolean;
}

export class CompanyFormError extends Error {}

/** The class of an order that is not in the TMS yet: the course, and the dates the order gave. */
export interface PendingClass { title: string; course_run_id: ''; start_date: string | null; end_date: string | null; ibf: boolean }

export interface CompanyFormOptions {
  /** No class yet: keep the form and its documents, tell staff, enrol nobody (heldCompanyForm.ts). */
  pending?: PendingClass | null;
  /** The saved row of a form kept that way: completed here instead of adding a second one. */
  heldSubmissionId?: string | null;
}

/** The Drive folder of an earlier form of the same order, company (UEN) and contact email, if any. */
export async function earlierFolderId(intakeId: string, uen: string, contactEmail: string): Promise<string | null> {
  const row = (await pool.query<{ drive_folder_id: string }>(
    `SELECT drive_folder_id FROM order_intake_company_submission
      WHERE order_intake_id = $1 AND UPPER(TRIM(uen)) = UPPER(TRIM($2)) AND LOWER(TRIM(contact_email)) = LOWER(TRIM($3))
        AND NULLIF(drive_folder_id, '') IS NOT NULL
      ORDER BY submitted_at DESC LIMIT 1`, [intakeId, uen, contactEmail])).rows[0];
  return row?.drive_folder_id ?? null;
}

export async function submitCompanyForm(
  intake: IntakeRow, data: CompanySubmissionInput, docs: UploadedDoc[], ibfInfo: IbfCompanyInfo | null = null,
  options: CompanyFormOptions = {},
): Promise<CompanySubmissionResult> {
  await ensureOrderIntakeSchema();
  const settings = await loadOrderIntakeSettings();
  const heldSubmissionId = options.heldSubmissionId ?? null;
  const classRun = intake.course_run_uuid ? await getEnrolmentRunContext(intake.course_run_uuid) : null;
  const run = classRun ?? options.pending ?? null;
  if (!run) throw new CompanyFormError('The class for this order is not ready yet. Please try again later.');
  const seatRuns: Awaited<ReturnType<typeof companySeatRuns>> = classRun ? await companySeatRuns(pool, intake.order_item_id, classRun.id) : new Map();
  for (const [number, target] of seatRuns) {
    if (number <= data.learners.length && !target.available)
      throw new CompanyFormError(`The class for learner ${number} is no longer available. Please contact the training provider.`);
  }
  if (docs.length && !settings.driveParentFolderId) {
    throw new CompanyFormError('Documents cannot be received at the moment. Please contact us.');
  }

  // 1. Documents → Google Drive.
  let folder: CompanyDocsFolder | null = null;
  const stored: Array<UploadedDoc & { fileId: string; link: string | null; name: string }> = [];
  if (settings.driveParentFolderId) {
    try {
      folder = await companyDocsFolder(await getDriveClient(), {
        parentId: settings.driveParentFolderId, companyName: data.companyName, courseRunId: run.course_run_id || null, courseCode: intake.course_code,
        ibf: run.ibf, reuseId: await earlierFolderId(intake.id, data.uen, data.contactEmail),
      });
    } catch (e: any) {
      // With no file to keep, the form still goes through: the company emails its documents.
      if (docs.length) throw e;
      console.error('[company form] documents folder not made:', e?.message);
    }
  }
  if (folder && docs.length) {
    const drive = await getDriveClient();
    for (const doc of docs) {
      if (doc.drive) { stored.push({ ...doc, fileId: doc.drive.fileId, link: doc.drive.link, name: doc.filename }); continue; }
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
    company: { name: data.companyName, uen: data.uen },
    docs: stored.length
      ? stored.map((d) => ({ name: d.name, learnerNric: d.learnerNric ?? null, text: texts[docs.findIndex((x) => x.path === d.path)] ?? null }))
      : docs.map((d, i) => ({ name: d.filename, learnerNric: d.learnerNric ?? null, text: texts[i] ?? null })),
    declarationTrue: data.declarationTrue, declarationDocuments: data.declarationDocuments,
  });

  // 2. The submission, its documents and one company application per learner.
  const submission = heldSubmissionId ? (await pool.query<{ id: string }>(
    `UPDATE order_intake_company_submission SET drive_folder_id = $2, drive_folder_link = $3, document_check = $4::jsonb WHERE id = $1 RETURNING id`,
    [heldSubmissionId, folder?.id ?? null, folder?.link ?? null, JSON.stringify(docCheck)])).rows[0]
  : (await pool.query<{ id: string }>(
    `INSERT INTO order_intake_company_submission
       (order_intake_id, company_name, uen, contact_name, contact_designation, contact_phone, contact_email,
        consent_marketing, learner_count, drive_folder_id, drive_folder_link, document_check, ibf_info, plans_sfec, document_types, declaration_visible, held_form)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15::jsonb, $16, $17::jsonb) RETURNING id`,
    [intake.id, data.companyName, data.uen, data.contactName, data.contactDesignation, data.contactPhone, data.contactEmail,
      data.consentMarketing, data.learners.length, folder?.id ?? null, folder?.link ?? null, JSON.stringify(docCheck),
      ibfInfo ? JSON.stringify(ibfInfo) : null, data.plansSfec, JSON.stringify(data.documentTypes), data.declarationVisible,
      classRun ? null : JSON.stringify({ data, ibf: ibfInfo })],
  )).rows[0];
  for (const doc of stored) {
    if (doc.drive) continue; // on record since the form was sent
    await pool.query(
      `INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, mime_type, bytes, web_view_link, learner_nric)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [submission.id, doc.fileId, doc.name, doc.mimeType, doc.size, doc.link, doc.learnerNric ?? null]);
  }

  const general = stored.find((d) => !d.learnerNric) ?? null;
  const applicationIds: string[] = [];
  // Per learner (same order as data.learners): their application and, when already enrolled, the enrolment ID.
  const learnerApps: Array<{ id: string | null; enrolmentId: string | null }> = [];
  let created = 0, updated = 0, alreadyEnrolled = 0;
  // No class yet: no application is made, so nothing can be enrolled or invoiced.
  for (const [index, learner] of classRun ? data.learners.entries() : []) {
    const placement = seatRuns.get(index + 1) ?? run;
    const startDmy = toDmy(placement.start_date);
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
      course_run_id: placement.course_run_id,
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
      [learner.nric, data.uen, run.title, [startDmy, String(placement.start_date || '').slice(0, 10), startDmy.replace(/-/g, '/')]]);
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
  if (classRun && seatRuns.size) await claimCompanySeats(pool, intake.order_item_id, classRun.id, applicationIds);
  await pool.query(`UPDATE order_intake_company_submission SET application_ids = $2::uuid[]${classRun ? ', held_form = NULL' : ''} WHERE id = $1`, [submission.id, applicationIds]);
  const companyFacts = JSON.stringify({ name: data.companyName, uen: data.uen, contactName: data.contactName, contactEmail: data.contactEmail, contactPhone: data.contactPhone });
  if (!classRun) {
    // The order keeps its state: the order flow goes on looking for the class.
    await pool.query(`UPDATE order_intake SET company = $2::jsonb, historical_calendar_only = false, updated_at = NOW() WHERE id = $1`, [intake.id, companyFacts]);
  } else await pool.query(
    `UPDATE order_intake
        SET state = 'form_submitted', form_kind = 'company', form_submitted_at = COALESCE(form_submitted_at, NOW()), last_error = NULL,
            company = $2::jsonb, historical_calendar_only = false, updated_at = NOW()
      WHERE id = $1 AND state NOT IN ('cancelled', 'skipped')`,
    [intake.id, companyFacts]);

  // The order of the Website Registration - Company flow (user rule, 2026-12-19): the completed form and
  // its supporting documents go to the Finance and Operations teams first, then, when the documents
  // cover every learner, the learners are enrolled on TPGateway, with or without the Enhanced SFEC. The
  // enrolment data (enrolment ID, SSG grant) follows in its own email from the order flow
  // (order_enrolment_result), then the Enhanced SFEC guide, the invoice and the class.
  const coverAll = documentsCoverEveryLearner(docCheck);
  const ctx = { orderNumber: intake.order_number || '', courseTitle: run.title, courseCode: intake.course_code, startDate: run.start_date, endDate: run.end_date, courseRunId: run.course_run_id };
  const stopped = await isStopped(`order:${intake.id}`);
  const docsToCome = !docs.length && data.documentsByEmail;
  const notReleasedReason = !classRun ? 'the class is not in the LMS yet: the form is kept and runs by itself when the class is there' : stopped ? 'staff stopped this order on the Execution tab (press Resume there first)' : docsToCome ? 'the company is sending the supporting documents after the form, into its Google Drive folder or by email: check them first'
    : !coverAll ? 'the documents do not cover every learner, or a declaration is missing'
    : !settings.autoEnrol ? 'auto-enrol is off in Order Enrolment Emails' : '';
  const willEnrol = !!classRun && coverAll && settings.autoEnrol && !stopped;

  // 3. The form data and documents to staff (summary in the body, every learner in the attached Excel file).
  let email: OrderEmailResult | null = null;
  // Read now: the uploads are temporary files the request removes when it ends.
  const attachments: GmailAttachment[] = stored.map((d) => ({ filename: d.name, contentType: d.mimeType, content: fs.readFileSync(d.path) }));
  try {
    const apps = await applicationStates(learnerApps.map((a) => a.id).filter((v): v is string => !!v));
    const summary: FormSubmissionSummary = {
      form: enrolmentFormName('company', !!run.ibf || !!ibfInfo), sponsorship: 'Company-sponsored',
      courseTitle: run.title, courseCode: intake.course_code, courseDates: courseDatesLabel(run.start_date, run.end_date),
      courseRunId: run.course_run_id || 'Not in the LMS yet', orderNumber: intake.order_number || '',
      company: [
        ['Company', data.companyName], ['UEN', data.uen], ['Contact person', data.contactName], ['Designation', data.contactDesignation],
        ['Contact number', data.contactPhone], ['Contact email', data.contactEmail],
        ['Consent to SSG terms', 'Yes'], ['Declaration', 'Yes'], ['Documents cover every learner (declared)', data.declarationDocuments ? 'Yes' : 'No'],
        ['Supporting documents', stored.length ? `${stored.length} file(s)` : docsToCome ? 'To come: the company adds them to its Google Drive folder or emails them' : 'None uploaded'],
        ['Google Drive folder', folder ? `${folder.name}${folder.shared ? ' (anyone with the link can edit)' : ' (not open to the company yet: Google refused the link sharing. The LMS tries again every hour; then send the company the folder link)'}` : 'Not made'],
        ['Kind of supporting document (ticked)', supportingDocTypeLabels(data.documentTypes)],
        ['Company name, trainee name and last 4 of NRIC visible (declared)', data.declarationVisible ? 'Yes' : 'No'],
        ['Marketing consent', data.consentMarketing ? 'Yes' : 'No'],
        ['Will use the $10K Enhanced SFEC', data.plansSfec
          ? 'Yes: after the enrolment the contact is emailed how to claim it, with the Enhanced SFEC Claim form; the invoice waits for the claim ID'
          : 'No'],
        ...checkoutChoiceRows(intake),
        ...(ibfInfo ? ibfCompanyRows(ibfInfo) : []),
      ],
      learners: data.learners.map((l, i): FormLearner => {
        const app = apps.find((a) => a.id === learnerApps[i]?.id);
        const state = app?.enrolmentId ? 'enrolled' : willEnrol ? 'enrolling' : 'waiting';
        return {
          fullName: l.fullName, nric: l.nric, identityType: l.identityType, idType: l.idType, dateOfBirth: toDmy(l.dateOfBirth),
          email: l.email, mobile: l.mobile, qualification: l.qualification, fundedBefore: l.fundedBefore,
          state, enrolmentId: app?.enrolmentId ?? null,
          note: state === 'enrolled' ? 'Already enrolled before this form'
            : state === 'enrolling' ? 'Being enrolled on TPGateway now: the enrolment result follows in its own email'
            : !classRun ? 'Waiting for the class: enrolled when it is in the LMS' : `Waiting for staff to enrol${notReleasedReason ? `: ${notReleasedReason}` : ''} (review page: Enrol all learners)`,
          extra: [...docCheckCoverage(docCheck, l.nric),
            ...(seatRuns.size ? [['Assigned course run', seatRuns.get(i + 1)?.course_run_id ?? run.course_run_id] as [string, string]] : [])],
        };
      }),
    };
    const counts = formLearnerCounts(summary.learners);
    const dataFileName = formDataFileName(run.course_run_id || intake.course_code, data.companyName);
    email = await sendStaffFormEmail(ctx, {
      sponsorship: 'Company-sponsored', formDataHtml: docCheckHtml(docCheck) + formSummaryHtml(summary, dataFileName),
      driveFolderLink: folder?.link,
      attachments,
      dataFile: { filename: dataFileName, contentType: XLSX_MIME, content: formDataWorkbook(summary) },
      downloadAllLink: stored.length && siteUrl() ? `${siteUrl()}${supportingDocsDownloadPath(submission.id)}` : null,
      enrolmentResult: classRun ? companyEnrolmentPlanText(counts, notReleasedReason)
        : `Nobody is enrolled yet: ${notReleasedReason}.${intake.last_error ? ` ${intake.last_error}` : ''} Nothing needs to be asked of the company again.`,
    }, { dryRun: false });
  } catch (e: any) {
    email = { status: 'failed', to: [], cc: [], subject: '', detail: e?.message || String(e) };
  }
  await pool.query(
    `UPDATE order_intake_company_submission SET staff_email_status = $2, staff_email_sent_at = CASE WHEN $2 = 'sent' THEN NOW() ELSE NULL END WHERE id = $1`,
    [submission.id, email?.status ?? 'skipped']).catch(() => undefined);

  // A document staff did not get (the email failed, or Gmail refused the file) stays unmarked: the folder job
  // (companyFolderDocuments.ts) emails it.
  if (email?.status === 'sent') {
    const missed = new Set(email.notAttached ?? []);
    await markDocumentsEmailed(stored.map((d, i) => ({ id: d.fileId, md5: contentMd5(attachments[i].content) })).filter((_, i) => !missed.has(i)))
      .catch((e: any) => console.error('[company form] documents not marked as emailed:', e?.message));
  }

  // 4. Documents still missing: the contact gets the link of the company's own folder. Never fatal.
  let folderEmailed = false;
  if (folder?.shared && !coverAll && !heldSubmissionId) { // a held form's contact was told when it was sent
    const mail = await sendCompanyDocsFolderEmail(ctx, {
      contactName: data.contactName, contactEmail: data.contactEmail, employerName: data.companyName,
      learnerNames: data.learners.map((l) => l.fullName), folderLink: folder.link, folderName: folder.name,
    }, { dryRun: false }).catch((e: any): OrderEmailResult => ({ status: 'failed', to: [], cc: [], subject: '', detail: e?.message || String(e) }));
    folderEmailed = mail.status === 'sent';
    if (!folderEmailed) console.error('[company form] folder link not emailed to the company:', mail.detail);
  }

  // 5. The documents cover every learner: enrol now (TPGateway, grants, invoice). The order flow then
  //    emails the enrolment data, the Enhanced SFEC guide, and settles the class after the invoice.
  const released = willEnrol ? await releaseCompanyLearners(applicationIds, AUTO_DOC_CHECK_VERIFIER) : [];

  return {
    submissionId: submission.id, learners: data.learners.length, created, updated, alreadyEnrolled,
    documents: stored.length, driveFolderLink: folder?.link ?? null,
    // The form is public: a folder an earlier form made is never shown on the page, only emailed to its contact.
    uploadFolder: folder?.shared ? { name: folder.name, url: folder.created ? folder.link : null, emailed: folderEmailed } : null,
    documentCheck: docCheck, autoEnrolled: released.length,
    email, emailQueued: false,
  };
}

/** Each application's TPGateway state, read again after the enrolment. */
async function applicationStates(ids: string[]): Promise<Array<{ id: string; nric: string; enrolmentId: string | null; status: string | null; error: string | null }>> {
  if (!ids.length) return [];
  const rows = (await pool.query(
    `SELECT id::text, trainee_nric, enrolment_id, auto_enrol_status, auto_enrol_error FROM public.company_application WHERE id = ANY($1::uuid[])`, [ids])).rows;
  return rows.map((r: any) => ({
    id: r.id, nric: r.trainee_nric || '', enrolmentId: String(r.enrolment_id || '').trim() || null,
    status: r.auto_enrol_status ?? null, error: r.auto_enrol_error ?? null,
  }));
}

/** The Enrolment line of the staff email: what happens next, since the email goes before the enrolment. */
function companyEnrolmentPlanText(c: FormLearnerCounts, notReleasedReason: string): string {
  const parts: string[] = [];
  if (c.enrolled) parts.push(`${c.enrolled} of ${c.learners} learner(s) already enrolled on TPGateway`);
  if (c.enrolling) parts.push(`${c.enrolling} of ${c.learners} learner(s) being enrolled on TPGateway now (all the supporting documents are in): the enrolment result, with each learner's enrolment ID and SSG grant, follows to the Finance team in its own email`);
  if (c.waiting) parts.push(`${c.waiting} waiting for staff to enrol${notReleasedReason ? ` (${notReleasedReason})` : ''}: open the review page and press Enrol all learners, or Company Applications → Check Supporting Document`);
  return parts.join('. ') + '.';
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
 * twice. The enrolment runs in the background (bulkProcessCompanyApplications): with the grants in, the
 * website order's flow emails the enrolment data To the Finance team, Cc the Operations team (template
 * order_enrolment_result, once per result), puts the learners on the class, then sends the Enhanced
 * SFEC guide; the invoice step comes after (user rule 2026-12-19: COMPANY_ORDER_STEPS). Returns the
 * released ids.
 */
export async function releaseCompanyLearners(
  applicationIds: string[], verifiedBy: string | null,
): Promise<string[]> {
  if (!applicationIds.length) return [];
  const released = (await pool.query<{ id: string; order_intake_id: string | null }>(
    `UPDATE public.company_application
        SET supporting_doc_verification_status = 'verified', supporting_doc_verified_at = now(), supporting_doc_verified_by = $2,
            auto_enrol_status = 'pending', auto_enrol_error = NULL, updated_at = now()
      WHERE id = ANY($1::uuid[]) AND auto_enrol_status = '${AWAITING_VERIFICATION}' AND ca_cancelled_at IS NULL
        AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NULL
        AND ${await notStoppedSql(companyStopKeySql('company_application'))}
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
