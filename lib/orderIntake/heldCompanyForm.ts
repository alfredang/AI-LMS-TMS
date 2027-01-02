import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import pool from '../db';
import { resolveCourseIdByCode } from '../courseCode';
import { withDaLock } from '../daAutomationLock';
import { isIbfCourseType, type IbfCompanyInfo } from '../forms/ibfFormRule';
import { getDriveClient } from '../google-drive/drive-helpers';
import { companyFormOpensBeforeClass, heldFormsToRun, supportingDocFolderName, type CompanySubmissionInput } from './orderIntakeRule';
import { submitCompanyForm, type PendingClass, type UploadedDoc } from './companySubmission';
import { loadIntake, type IntakeRow } from './orderIntake';
import { alertOrdersInReview } from './orderReviewAlert';

/**
 * A company form sent before its class is in the TMS (user request, 2027-01-02: "make sure there is
 * totally no issue using the form"; order 100043091, whose course waited for its SSG renewal).
 *
 * The form opens at once. submitCompanyForm, given the pending class, keeps the form on its submission
 * row (held_form), puts the documents in the company's own Drive folder and emails staff; nobody is
 * enrolled. When the order flow finds the class, processHeldCompanyForms runs the same form through the
 * same function, with nothing asked of the company again.
 */
const sgtToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

/** The course and dates a form can be taken for while the order has no class; null when it cannot. */
export async function pendingClassFor(intake: Pick<IntakeRow, 'course_code' | 'course_run_uuid' | 'sponsorship' | 'form_kind' | 'start_date' | 'end_date'>): Promise<PendingClass | null> {
  const courseId = await resolveCourseIdByCode(intake.course_code);
  if (!companyFormOpensBeforeClass({
    sponsorship: intake.sponsorship, formKind: intake.form_kind, hasClass: !!intake.course_run_uuid, courseKnown: !!courseId, startDate: intake.start_date, today: sgtToday(),
  })) return null;
  const course = (await pool.query<{ title: string; course_type: string | null }>(
    `SELECT title, course_type::text AS course_type FROM public.course WHERE id = $1`, [courseId])).rows[0];
  if (!course) return null;
  return { title: course.title, course_run_id: '', start_date: intake.start_date, end_date: intake.end_date, ibf: isIbfCourseType(course.course_type) };
}

interface HeldRow { id: string; drive_folder_id: string | null; held_form: { data: CompanySubmissionInput; ibf: IbfCompanyInfo | null } }

export async function hasHeldCompanyForm(intakeId: string): Promise<boolean> {
  return !!(await pool.query(`SELECT 1 FROM order_intake_company_submission WHERE order_intake_id = $1 AND held_form IS NOT NULL LIMIT 1`, [intakeId])).rows[0];
}

/** The documents sent with the form, from Drive to temporary files. Files added to the folder later are for staff to check. */
async function heldDocuments(submissionId: string, nrics: Set<string>, temp: string[]): Promise<UploadedDoc[]> {
  const { rows } = await pool.query<{ drive_file_id: string; file_name: string; mime_type: string | null; bytes: string | null; web_view_link: string | null; learner_nric: string | null }>(
    `SELECT drive_file_id, file_name, mime_type, bytes::text AS bytes, web_view_link, learner_nric FROM order_intake_document WHERE submission_id = $1 AND NOT from_folder ORDER BY id`, [submissionId]);
  if (!rows.length) return [];
  const drive = await getDriveClient();
  const docs: UploadedDoc[] = [];
  for (const r of rows) {
    const res = await drive.files.get({ fileId: r.drive_file_id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
    const file = path.join(os.tmpdir(), `held-${randomUUID()}${path.extname(r.file_name).replace(/[^.A-Za-z0-9]/g, '')}`);
    temp.push(file);
    await fs.promises.writeFile(file, Buffer.from(res.data as ArrayBuffer), { mode: 0o600 });
    docs.push({
      path: file, filename: r.file_name, mimeType: r.mime_type || 'application/octet-stream', size: Number(r.bytes || 0),
      learnerNric: r.learner_nric && nrics.has(r.learner_nric) ? r.learner_nric : undefined,
      drive: { fileId: r.drive_file_id, link: r.web_view_link },
    });
  }
  return docs;
}

/** "<course code>_<Company>" becomes "<Course Run ID>_<Company>" now that the class is known. Never fatal. */
async function renameFolder(intake: IntakeRow, folderId: string | null, companyName: string, courseRunId: string): Promise<void> {
  if (!folderId || !courseRunId) return;
  try {
    const drive = await getDriveClient();
    const was = supportingDocFolderName(null, companyName, intake.course_code);
    const now = (await drive.files.get({ fileId: folderId, fields: 'name', supportsAllDrives: true })).data.name || '';
    // " (2)" and the like stay: only the part before the company name changes.
    if (now.startsWith(was)) {
      await drive.files.update({ fileId: folderId, supportsAllDrives: true, requestBody: { name: supportingDocFolderName(courseRunId, companyName) + now.slice(was.length) } });
    }
  } catch (e: any) { console.error('[held company form] folder not renamed:', e?.message); }
}

/**
 * The order's class is there: its held forms run now, oldest first. Called after the order's own lock is
 * released (the enrolment that follows runs the order flow again). A form that fails stays held and the
 * order goes to Needs attention, so Retry runs it again.
 */
export async function processHeldCompanyForms(intakeId: string): Promise<string[]> {
  const steps = await withDaLock(pool, `held-company-form:${intakeId}`, async () => {
    const out: string[] = [];
    const temp: string[] = [];
    try {
      const { rows } = await pool.query<HeldRow>(
        `SELECT id::text AS id, drive_folder_id, held_form FROM order_intake_company_submission
          WHERE order_intake_id = $1 AND held_form IS NOT NULL ORDER BY submitted_at, id`, [intakeId]);
      for (const form of heldFormsToRun(rows.map((r) => ({ id: r.id, data: r.held_form.data })))) {
        const row = rows.find((r) => r.id === form.id)!;
        if (!form.data.learners.length) {
          // Every learner is on a later form of the same company: that one is the correction.
          await pool.query(`UPDATE order_intake_company_submission SET held_form = NULL WHERE id = $1`, [row.id]);
          continue;
        }
        const intake = await loadIntake({ id: intakeId });
        if (!intake?.course_run_uuid || intake.cancelled_at || ['cancelled', 'skipped'].includes(intake.state)) return out;
        if (form.data.learners.some((l) => l.nric.includes('*'))) throw new Error('its personal details were already masked; ask the company for the form again');
        const docs = await heldDocuments(row.id, new Set(form.data.learners.map((l) => l.nric)), temp);
        const run = (await pool.query<{ course_run_id: string | null }>(`SELECT course_run_id::text AS course_run_id FROM course_run WHERE id = $1`, [intake.course_run_uuid])).rows[0];
        await renameFolder(intake, row.drive_folder_id, form.data.companyName, run?.course_run_id || '');
        const result = await submitCompanyForm(intake, form.data, docs, row.held_form.ibf, { heldSubmissionId: row.id });
        out.push(`Company form sent before the class was ready: ${result.learners} learner(s) saved, ${result.autoEnrolled} being enrolled on TPGateway`);
      }
    } catch (e: any) {
      const why = `The company form sent before the class was ready could not be run: ${e?.message || e}. Press Retry to run it again.`;
      await pool.query(`UPDATE order_intake SET state = 'review', last_error = $2, updated_at = NOW() WHERE id = $1 AND state NOT IN ('cancelled', 'skipped')`, [intakeId, why]);
      void alertOrdersInReview({ dryRun: false }).catch(() => undefined);
      out.push(why);
    } finally {
      for (const file of temp) await fs.promises.unlink(file).catch(() => undefined);
    }
    return out;
  });
  return steps ?? ['The company form is already being run'];
}
