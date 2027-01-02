import fs from 'node:fs';
import pool from '../db';
import { getDriveClient } from '../google-drive/drive-helpers';
import { getEnrolmentRunContext } from '../learner/enrolmentDetailRequest';
import type { GmailAttachment } from '../gmailOauthSend';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { loadOrderIntakeSettings } from './orderIntakeSettings';
import { loadIntake, type IntakeRow } from './orderIntake';
import { sendSfecClaimStaffEmail, type OrderEmailResult } from './orderIntakeEmail';
import { escapeHtml, safeFileName } from './orderIntakeRule';
import { companyDocsFolder } from './companyDocsFolder';
import { ensureSfecClaimTables, getSfecClaim, saveSfecClaim } from '../finance/sfecClaims';
import { normaliseSfecClaim } from '../finance/sfecClaimRule';
import { isStopped } from '../sop/workflowStop';
import { validateSfecClaimForm, type SfecFormLearner } from '../finance/sfecClaimFormRule';

/**
 * The Enhanced SFEC Claim form (/sfec-claim/<order token>, user rule 2026-12-19). Rule:
 * lib/finance/sfecClaimFormRule.ts.
 *
 * The company sends its Enhanced SFEC claim ID, the amount per enrolled learner and, optionally, a photo
 * or screenshot of the claim. One submit:
 *   1. the picture goes to the company's supporting documents folder on Google Drive (no public link);
 *   2. the claim is recorded as Finance records one (Finance → Claim Management → Enhanced SFEC Claim,
 *      status Processing), which fills each learner's company application SFC fields;
 *   3. the claim goes To the Finance team, Cc the Operations team (template ca_sfec_claim_staff), the
 *      picture attached;
 *   4. in the background: the invoice step. When the company's invoice is in QuickBooks, the
 *      Enhanced SFEC invoice is made and the same amount comes off the company's invoice, which is then
 *      emailed to the company contact, Cc Finance and Operations (createSfecClaimInvoice); otherwise the
 *      company invoice pipeline does it when it makes the invoice (processSfecInvoicesForGroup). The learners
 *      are on the class already: the class never waits for the claim (user rule, 2026-12-19).
 */
export class SfecClaimFormError extends Error {}

export interface SfecClaimContext {
  intake: IntakeRow;
  submission: { id: string; company_name: string; uen: string; contact_name: string | null; contact_email: string | null; drive_folder_id: string | null; sfec_claim_id: string | null; sfec_claim_at: string | null };
  run: { title: string; courseRunId: string; startDate: string | null; endDate: string | null; ibf: boolean };
  learners: SfecFormLearner[];
}

const TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;

/** The order, its company form and its enrolled learners; null for a link that opens nothing. */
export async function sfecClaimContext(token: string): Promise<SfecClaimContext | null> {
  if (!TOKEN_RE.test(token)) return null;
  await ensureOrderIntakeSchema();
  const intake = await loadIntake({ token });
  if (!intake || intake.cancelled_at || ['cancelled', 'skipped'].includes(intake.state) || intake.form_kind !== 'company' || !intake.course_run_uuid) return null;
  const submission = (await pool.query(
    `SELECT id::text, company_name, uen, contact_name, contact_email, drive_folder_id, sfec_claim_id, sfec_claim_at
       FROM order_intake_company_submission WHERE order_intake_id = $1 ORDER BY submitted_at DESC LIMIT 1`, [intake.id])).rows[0];
  if (!submission) return null;
  const run = await getEnrolmentRunContext(intake.course_run_uuid);
  if (!run) return null;
  const learners = (await pool.query(
    `SELECT trainee_full_name, trainee_nric, enrolment_id FROM public.company_application
      WHERE order_intake_id = $1 AND ca_cancelled_at IS NULL AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NOT NULL
      ORDER BY created_at`, [intake.id])).rows.map((r: any): SfecFormLearner => ({
    enrolmentId: String(r.enrolment_id).trim().toUpperCase(), name: r.trainee_full_name || '', nric: r.trainee_nric || '',
  }));
  return {
    intake, submission,
    run: { title: run.title, courseRunId: run.course_run_id, startDate: run.start_date, endDate: run.end_date, ibf: !!run.ibf },
    learners,
  };
}

/** What the page may show: the course, the company and the learners (NRIC masked), never more. */
export function publicSfecClaimView(c: SfecClaimContext) {
  const mask = (n: string) => (n.length > 4 ? `${'*'.repeat(n.length - 4)}${n.slice(-4)}` : n);
  return {
    course: { title: c.run.title, code: c.intake.course_code, courseRunId: c.run.courseRunId, startDate: c.run.startDate, endDate: c.run.endDate },
    company: { name: c.submission.company_name, uen: c.submission.uen },
    learners: c.learners.map((l) => ({ enrolmentId: l.enrolmentId, name: l.name, nric: mask(l.nric) })),
    submitted: c.submission.sfec_claim_id ? { claimId: c.submission.sfec_claim_id, at: c.submission.sfec_claim_at } : null,
  };
}

export interface SfecScreenshot { path: string; filename: string; mimeType: string; size: number }

export interface SfecClaimSubmitResult {
  claimId: string;
  total: number;
  learners: number;
  email: OrderEmailResult;
  /** The invoice step: run now, or left to the company invoice pipeline. */
  invoice: 'started' | 'after_company_invoice';
}

const money = (n: number) => `$${n.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function submitSfecClaim(token: string, input: any, screenshot: SfecScreenshot | null): Promise<SfecClaimSubmitResult> {
  const ctx = await sfecClaimContext(token);
  if (!ctx) throw new SfecClaimFormError('This form link is not valid. Please use the link in our email, or contact us.');
  const checked = validateSfecClaimForm(input, ctx.learners);
  if (!checked.ok) throw new SfecClaimFormError(checked.error);
  await ensureSfecClaimTables();

  // The same claim ID from another company is refused; this company may send its claim again (a correction).
  const existing = await getSfecClaim(checked.claimId);
  if (existing && existing.employerUen && existing.employerUen.toUpperCase() !== String(ctx.submission.uen || '').toUpperCase()) {
    throw new SfecClaimFormError(`${checked.claimId} is already recorded for another company. Check the claim ID, or contact us.`);
  }

  // 1. The picture → the company's supporting documents folder.
  let screenshotLink: string | null = null;
  let attachment: GmailAttachment | null = null;
  if (screenshot) {
    const name = `SFEC_${checked.claimId}_${safeFileName(screenshot.filename || 'screenshot')}`;
    attachment = { filename: name, contentType: screenshot.mimeType || 'application/octet-stream', content: fs.readFileSync(screenshot.path) };
    try {
      let folderId = ctx.submission.drive_folder_id;
      if (!folderId) {
        const settings = await loadOrderIntakeSettings();
        if (settings.driveParentFolderId) {
          folderId = (await companyDocsFolder(await getDriveClient(), {
            parentId: settings.driveParentFolderId, companyName: ctx.submission.company_name, courseRunId: ctx.run.courseRunId, courseCode: ctx.intake.course_code, ibf: ctx.run.ibf,
          })).id;
        }
      }
      if (folderId) {
        const drive = await getDriveClient();
        const created = await drive.files.create({
          requestBody: { name, parents: [folderId] },
          media: { mimeType: attachment.contentType, body: fs.createReadStream(screenshot.path) },
          fields: 'id, webViewLink',
        });
        screenshotLink = created.data.webViewLink ?? null;
        await pool.query(
          // The claim's own email below carries the picture, so the folder job must not send it again.
          `INSERT INTO order_intake_document (submission_id, drive_file_id, file_name, mime_type, bytes, web_view_link, learner_nric, emailed_at)
           VALUES ($1, $2, $3, $4, $5, $6, NULL, now())`,
          [ctx.submission.id, created.data.id, name, attachment.contentType, screenshot.size, screenshotLink]);
      }
    } catch (e: any) {
      // The picture still goes to Finance attached to the email.
      console.warn('[sfec-claim] screenshot to Drive failed (attached to the email only):', e?.message);
    }
  }

  // 2. The claim, as Finance would record it.
  const normalised = normaliseSfecClaim({
    claimId: checked.claimId, claimStatus: 'Processing', courseRunId: ctx.run.courseRunId, courseCode: ctx.intake.course_code,
    courseTitle: ctx.run.title, courseStartDate: ctx.run.startDate, courseEndDate: ctx.run.endDate,
    employerName: ctx.submission.company_name, employerUen: ctx.submission.uen, offsetAmount: checked.total,
    notes: [`Sent by ${ctx.submission.contact_name || 'the company'} on the Enhanced SFEC Claim form, order ${ctx.intake.order_number || ctx.intake.id}.`,
      screenshotLink ? `Screenshot: ${screenshotLink}` : 'No screenshot sent.'].join(' '),
    trainees: checked.trainees.map((t) => ({ enrolmentId: t.enrolmentId, traineeName: t.name, traineeNric: t.nric, claimAmount: t.amount, claimStatus: 'Pending' })),
  });
  if (!normalised.ok) throw new SfecClaimFormError(normalised.error);
  const saved = await saveSfecClaim(normalised.claim, 'company-form', existing ? 'update' : 'create');
  if ('error' in saved) throw new SfecClaimFormError(saved.error);
  await pool.query(
    `UPDATE order_intake_company_submission SET sfec_claim_id = $2, sfec_claim_at = NOW(), sfec_screenshot_link = COALESCE($3, sfec_screenshot_link) WHERE id = $1`,
    [ctx.submission.id, checked.claimId, screenshotLink]);

  // 3. The claim to Finance and Operations.
  const invoiced = (await pool.query(
    `SELECT COUNT(*)::int AS n FROM public.company_application
      WHERE upper(trim(COALESCE(enrolment_id, ''))) = ANY($1::text[]) AND ca_cancelled_at IS NULL
        AND NULLIF(TRIM(COALESCE(invoice_doc_number, billed_manually_invoice_ref, '')), '') IS NOT NULL`,
    [checked.trainees.map((t) => t.enrolmentId)])).rows[0].n as number;
  const invoiceNow = invoiced === checked.trainees.length;
  const rows = checked.trainees.map((t) => `<tr><td style="padding:4px 10px;border:1px solid #e5e7eb;">${escapeHtml(t.name)}</td><td style="padding:4px 10px;border:1px solid #e5e7eb;">${escapeHtml(t.enrolmentId)}</td><td style="padding:4px 10px;border:1px solid #e5e7eb;text-align:right;">${money(t.amount)}</td></tr>`).join('');
  const itemsHtml = `<table style="border-collapse:collapse;font-size:13px;margin:8px 0;"><tr><th style="padding:4px 10px;border:1px solid #e5e7eb;text-align:left;">Learner</th><th style="padding:4px 10px;border:1px solid #e5e7eb;text-align:left;">Enrolment ID</th><th style="padding:4px 10px;border:1px solid #e5e7eb;text-align:right;">SFEC claimed</th></tr>${rows}</table>`;
  const email = await sendSfecClaimStaffEmail(
    { orderNumber: ctx.intake.order_number || '', courseTitle: ctx.run.title, courseCode: ctx.intake.course_code, startDate: ctx.run.startDate, endDate: ctx.run.endDate, courseRunId: ctx.run.courseRunId },
    {
      employerName: ctx.submission.company_name, uen: ctx.submission.uen, contactName: ctx.submission.contact_name || '', contactEmail: ctx.submission.contact_email || '',
      claimId: checked.claimId, total: checked.total, itemsHtml, screenshotLink: screenshot ? (screenshotLink || 'attached') : null, screenshot: attachment,
      nextStep: invoiceNow
        ? 'The Enhanced SFEC invoice is being made and the same amount taken off the company\'s invoice, which then goes to the company contact at the net fee (Cc Finance and Operations).'
        : 'The company\'s invoice is not in QuickBooks yet: the Enhanced SFEC invoice and the deduction follow when the invoice is made.',
    },
    { dryRun: false }).catch((e: any): OrderEmailResult => ({ status: 'failed', to: [], cc: [], subject: '', detail: e?.message || String(e) }));
  await pool.query(`UPDATE order_intake_company_submission SET sfec_claim_email_status = $2 WHERE id = $1`, [ctx.submission.id, email.status]).catch(() => undefined);

  // 4. The invoice, then the class: in the background, so the company sees Submit Successful at once.
  const intakeId = ctx.intake.id;
  setImmediate(async () => {
    // Stopped on the Execution tab: the claim is kept and Finance has it; the invoice waits for Resume.
    if (await isStopped(`order:${intakeId}`)) return;
    if (invoiceNow) {
      try {
        const { createSfecClaimInvoice } = await import('../quickbooks/createCompanyApplicationSfecInvoice');
        const made = await createSfecClaimInvoice(checked.claimId, { dryRun: false });
        console.log(`[sfec-claim] ${checked.claimId}: invoice ${made.docNumber} (${made.reusedExisting ? 'reused' : 'created'}), company invoices ${made.mainInvoices.map((m) => `${m.docNumber} ${m.action}`).join(', ') || 'none'}`);
      } catch (e: any) {
        console.error(`[sfec-claim] ${checked.claimId}: invoice step failed:`, e?.message);
      }
    }
    try {
      const { processOrderIntake } = await import('./orderIntake');
      await processOrderIntake(intakeId, { dryRun: false });
    } catch (e: any) {
      console.error('[sfec-claim] order flow after the claim failed:', e?.message);
    }
  });

  return { claimId: checked.claimId, total: checked.total, learners: checked.trainees.length, email, invoice: invoiceNow ? 'started' : 'after_company_invoice' };
}
