import { isServiceRequest } from '@lib/auth/serviceKey';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { sendViaGmailOAuth } from '../../../lib/gmailOauthSend';
import {
  buildCombinedSummaryPdf,
  ensureSummaryBundleTable,
  getClassRunDetails,
  saveCombinedToClassFolder,
} from '../../../lib/assessment/summaryRecordBundle';
import { getDriveClient } from '../../../lib/google-drive/drive-helpers';
import { shareFolderWithRecipients } from '../../../lib/assessment/summaryRecordSharing';
import {
  asrFolderViewers,
  assessorEmailHtml,
  assessorEmailSubject,
  assessorEmailText,
  resolveAssessorRecipients,
  splitEmails,
} from '../../../lib/assessment/summaryRecordEmailRule';
import { asrEmailClassSql, heldAsrReason, HELD_ASR_PREFIX, lateSignedAsrSql } from '../../../lib/assessment/summaryRecordTemplateRule';
import { rebuildMissingSummaryRecords, regenerateStaleSummaryRecordPdfs } from '../../../lib/assessment/summaryRecord';
import { checkSummaryRecordTemplates, type TemplateCheckResult } from '../../../lib/assessment/summaryRecordTemplateCheck';
import { asrJobSteps } from '../../../lib/assessment/asrExecutionRule';
import { UUID_RE } from '../../../lib/assessment/signOnPhoneRule';
import { buildSignedSheetPdf, loadSheetData, pdfFileName } from '../../../lib/attendance/attendanceSheet';
import { saveAttendanceSheetsToDrive } from '../../../lib/attendance/attendanceSheetDrive';
import { ccWithTeams } from '../../../lib/staffTeams/staffTeamRule';
import { loadStaffTeams } from '../../../lib/staffTeams/staffTeams';
import { runStopRequested } from '../../../lib/sop/workflowStop';

// Fail closed: accept server-side secrets only (same as the other scheduler routes).
const SCHEDULER_SECRET =
  process.env.SCHEDULER_SECRET ||
  process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT ||
  globalThis.crypto.randomUUID();

export const config = { maxDuration: 600 };

const g = globalThis as unknown as { __asrAssessorEmailRunning?: boolean };
if (g.__asrAssessorEmailRunning === undefined) g.__asrAssessorEmailRunning = false;

const TASK_ID = 'auto_send_asr_to_assessor';
/** Gmail's limit is 25 MB per message; above this the email links the Drive copy instead. */
const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

/**
 * External API: Email the Assessment Summary Records to the assessor
 * (rule: lib/assessment/summaryRecordEmailRule.ts, user rule 2026-12-02).
 *
 * SCHEDULE: daily at 7 PM SGT (user rule, 2026-12-02).
 *
 * For every class whose LAST DAY is today (SGT), not cancelled, with at least
 * one signed Assessment Summary Record, and not emailed before:
 *   1. rebuilds every signed PDF from the template (so each carries the
 *      COMPETENT tick and the latest signatures) and merges them into one PDF;
 *   2. saves that PDF in the class's Assessment Summary Records folder on
 *      Drive, beside each learner's own signed copy (classFolderRule.ts);
 *   3. shares the class folder read-only with every recipient (the PDFs are
 *      already viewable by link), so each link in the email opens for them;
 *   4. emails it to the assessor: the class trainer(s) plus whoever signed the
 *      Assessor block, Cc the task's CC list (Task Scheduler) or, when blank,
 *      the company mailbox (training_provider.email_user), plus the Finance and
 *      Operations teams of Company Setting → Teams (user rule, 2026-12-17). The
 *      signed attendance sheet of the whole class is attached beside the combined
 *      ASR PDF, and the class's attendance sheets on Drive are refreshed first. The email names the
 *      course title, course code, course run ID and assessment date and lists
 *      every learner's signing state.
 * Each class is emailed once (assessment_summary_record_bundle.emailed_at), and again
 * only when somebody signs after that: a signature given after the class's email, or
 * after 7 PM on its last day, is emailed at the next 7 PM run, for 14 days after it was
 * given (lateSignedAsrSql, user request 2026-12-30; a second email says "Updated:").
 *
 * A class whose signed records could not be made (no usable template link on the
 * course, or Drive failed) is an error with its reason, so the run shows as Failed,
 * and is held: tried again every evening for 14 days, and emailed once the records
 * exist (summaryRecordTemplateRule.ts, 2026-12-30). After the emails, the job also
 * makes any record still missing in the classes of the last 90 days, then tests the
 * template of every course with a class in the next 14 days and emails staff the ones
 * that cannot make a record (summaryRecordTemplateCheck.ts; dryRun lists them, no email).
 *
 * POST body: { authKey } from the scheduler, or an x-api-key service call with
 * optional { courseRunId, force, dryRun }: one class regardless of its date,
 * resend even if emailed, or report what would be sent without sending.
 */

interface RunOptions { courseRunId?: string; force?: boolean; dryRun?: boolean }

export async function runAutomation(options: RunOptions = {}) {
  if (g.__asrAssessorEmailRunning) {
    console.warn('[auto-send-asr-to-assessor] Another run is in progress — skipping this invocation.');
    return { success: false, message: 'Skipped — another run is already in progress' };
  }
  g.__asrAssessorEmailRunning = true;
  try {
    return await runInner(options);
  } finally {
    g.__asrAssessorEmailRunning = false;
  }
}

async function classTrainers(courseRunId: string): Promise<{ name: string; email: string }[]> {
  const out = new Map<string, { name: string; email: string }>();
  const add = (name: string | null, email: string | null) => {
    const e = (email || '').trim();
    if (e && e.includes('@') && !out.has(e.toLowerCase())) out.set(e.toLowerCase(), { name: (name || 'Trainer').trim(), email: e });
  };
  const junction = await pool.query(
    `SELECT trainer_name, trainer_email FROM course_run_trainer
      WHERE course_run_id = $1 AND COALESCE(trainer_email, '') <> '' ORDER BY trainer_name`,
    [courseRunId],
  );
  junction.rows.forEach(r => add(r.trainer_name, r.trainer_email));
  if (out.size === 0) {
    const legacy = await pool.query(
      `SELECT COALESCE(tpg_assigned_trainer_name, assigned_trainer_name) AS name,
              COALESCE(NULLIF(tpg_assigned_trainer_email, ''), assigned_trainer_email) AS email
         FROM course_run WHERE id = $1`,
      [courseRunId],
    );
    legacy.rows.forEach(r => add(r.name, r.email));
  }
  // Whoever signed the Assessor block is the assessor too.
  const signers = await pool.query(
    `SELECT DISTINCT au.full_name, au.email
       FROM assessment_summary_record a JOIN app_user au ON au.id = a.trainer_user_id
      WHERE a.course_run_id = $1 AND a.trainer_signed_at IS NOT NULL`,
    [courseRunId],
  );
  signers.rows.forEach(r => add(r.full_name, r.email));
  return [...out.values()];
}

async function runInner(options: RunOptions) {
  const startedAt = new Date().toISOString();
  console.log(`[auto-send-asr-to-assessor] Starting run at ${startedAt}${options.dryRun ? ' (dry run)' : ''}`);
  try {
    await ensureSummaryBundleTable();
    const tp = (await pool.query(
      `SELECT company_name, company_shortname, email_user FROM training_provider ORDER BY created_at ASC LIMIT 1`,
    )).rows[0];
    if (!tp) return { success: false, error: 'No training provider configured' };
    const shortname: string = tp.company_shortname || tp.company_name || 'LMS';
    const companyName: string = tp.company_name || shortname;
    const initials = shortname.split(/\s+/).map((w: string) => w[0]).join('').toUpperCase();
    const subjectTag = initials.length >= 2 ? initials : shortname;
    const taskCc = await pool.query(`SELECT alert_recipients FROM scheduler_config WHERE id = $1`, [TASK_ID])
      .then(r => splitEmails(r.rows[0]?.alert_recipients))
      .catch(() => [] as string[]);

    // The combined ASR and the signed attendance sheet also go to the Finance and Operations teams (user rule, 2026-12-17).
    const teams = await loadStaffTeams().catch(() => ({}));

    const one = options.courseRunId && UUID_RE.test(options.courseRunId) ? options.courseRunId : null;
    const runs = await pool.query(
      `SELECT cr.id, EXISTS (SELECT 1 FROM assessment_summary_record_bundle b
                               WHERE b.course_run_id = cr.id AND b.emailed_at IS NOT NULL) AS emailed_before
         FROM course_run cr
        WHERE COALESCE(cr.is_deleted, false) = false
          AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
          AND ${one ? 'cr.id = $1' : asrEmailClassSql('cr')}
          AND EXISTS (SELECT 1 FROM assessment_summary_record a
                       WHERE a.course_run_id = cr.id
                         AND (a.learner_signed_at IS NOT NULL OR a.trainer_signed_at IS NOT NULL))
          ${options.force ? '' : `AND (NOT EXISTS (SELECT 1 FROM assessment_summary_record_bundle b
                                                    WHERE b.course_run_id = cr.id AND b.emailed_at IS NOT NULL)
                                        OR ${lateSignedAsrSql('cr')})`}
        ORDER BY cr.start_date`,
      one ? [one] : [],
    );
    console.log(`[auto-send-asr-to-assessor] ${runs.rows.length} class(es) to email`);

    const results: Record<string, unknown>[] = [];
    let emailed = 0;
    let skipped = 0;
    let errors = 0;
    // The run's steps on the Execution tab (asrExecutionRule.ts).
    let madeRecords = 0;
    const notMade: string[] = [];
    const emailErrors: string[] = [];

    for (const { id: courseRunId, emailed_before: updated } of runs.rows as { id: string; emailed_before: boolean }[]) {
      if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
      const details = await getClassRunDetails(courseRunId);
      const label = `${details?.runCode || courseRunId} (${details?.courseTitle || 'class'})`;
      try {
        const trainers = await classTrainers(courseRunId);
        const resolved = resolveAssessorRecipients(trainers.map(t => t.email), taskCc, tp.email_user);
        const recipients = resolved && { ...resolved, cc: ccWithTeams('asr_assessor', resolved.cc, teams, resolved.to) };
        if (!recipients) {
          console.warn(`[auto-send-asr-to-assessor] ${label}: no trainer email and no CC — skipping`);
          skipped++;
          results.push({ courseRunId, status: 'skipped', reason: 'no recipient' });
          continue;
        }

        if (options.dryRun) {
          results.push({ courseRunId, runCode: details?.runCode, status: 'dry_run', updated, to: recipients.to, cc: recipients.cc });
          continue;
        }

        const pdf = await buildCombinedSummaryPdf(courseRunId, { rebuildAll: true });
        if (!pdf) {
          // Signed, but no PDF: never pass over it quietly. Held, and tried again each evening.
          const { errors: why } = await regenerateStaleSummaryRecordPdfs(courseRunId);
          const reason = heldAsrReason(why);
          const before = await pool.query(`SELECT email_error FROM assessment_summary_record_bundle WHERE course_run_id = $1`, [courseRunId]);
          const alreadyHeld = String(before.rows[0]?.email_error || '').startsWith(HELD_ASR_PREFIX);
          await pool.query(
            `INSERT INTO assessment_summary_record_bundle (course_run_id, email_error, updated_at) VALUES ($1::uuid, $2, now())
             ON CONFLICT (course_run_id) DO UPDATE SET email_error = EXCLUDED.email_error, updated_at = now()`,
            [courseRunId, reason],
          );
          // Reported as an error on the first evening; the retries after it only count as skipped.
          if (alreadyHeld) skipped++; else errors++;
          notMade.push(`${label}: ${reason}`);
          results.push({ courseRunId, runCode: details?.runCode, status: alreadyHeld ? 'held' : 'error', error: `${label}: ${reason}` });
          console.error(`[auto-send-asr-to-assessor] ${label}: ${reason}`);
          continue;
        }

        madeRecords += pdf.included.length;
        // Some made, some not: the email still goes, and the ones not made are named on the run.
        if (pdf.errors.length) notMade.push(`${label}: ${pdf.errors.join('; ')}`);

        let saved: { fileUrl: string; folderId: string; classFolderId: string } | null = null;
        try {
          saved = await saveCombinedToClassFolder(courseRunId, pdf);
        } catch (e) {
          console.warn(`[auto-send-asr-to-assessor] ${label}: combined PDF not saved to Drive:`, (e as Error).message);
        }

        // Every link in the email must open for its recipients (summaryRecordEmailRule.ts):
        // the PDFs are viewable by link; the class folder is shared with each recipient.
        let sharingErrors: string[] = [];
        if (saved) {
          // The class folder, so the trainer also sees the learner folders; its
          // Assessment Summary Records folder inherits the access.
          sharingErrors = await shareFolderWithRecipients(await getDriveClient(), saved.classFolderId, asrFolderViewers(recipients));
        }

        // The signed attendance sheet: refresh the class's copies on Drive (Assessment Summary Records
        // folder), then attach the whole-class sheet. Neither step holds back the ASR email.
        await saveAttendanceSheetsToDrive(courseRunId).catch((e) =>
          console.warn(`[auto-send-asr-to-assessor] ${label}: attendance sheets not saved to Drive:`, (e as Error).message));
        let sheet: { fileName: string; buffer: Buffer } | null = null;
        try {
          const d = await loadSheetData(courseRunId);
          if (d && d.sessions.length) sheet = { fileName: pdfFileName(d), buffer: await buildSignedSheetPdf(d) };
        } catch (e) {
          console.warn(`[auto-send-asr-to-assessor] ${label}: attendance sheet not built:`, (e as Error).message);
        }

        const input = {
          attendanceSheetAttached: false,
          trainerNames: trainers.map(t => t.name),
          courseTitle: details?.courseTitle || '',
          courseCode: details?.courseCode || '',
          runCode: details?.runCode || '',
          assessmentDate: details?.endDate || '',
          startDate: details?.startDate || null,
          learners: pdf.learners.map(l => ({
            name: l.learnerName,
            learnerSignDate: l.record?.learner?.signDate || null,
            trainerSignDate: l.record?.trainer?.signDate || null,
            fileUrl: l.record?.file?.url || null,
          })),
          // The class folder (learners' submitted assessments) and its Assessment Summary
          // Records folder (every signed ASR and the combined PDF).
          classFolderUrl: saved?.classFolderId ? `https://drive.google.com/drive/folders/${saved.classFolderId}` : null,
          summaryFolderUrl: saved ? `https://drive.google.com/drive/folders/${saved.folderId}` : null,
          combinedFileUrl: saved?.fileUrl || null,
          companyName,
          noTrainer: recipients.noTrainer,
          updated,
        };
        const attach = pdf.buffer.length <= MAX_ATTACHMENT_BYTES;
        const attachSheet = !!sheet && (attach ? pdf.buffer.length : 0) + sheet.buffer.length <= MAX_ATTACHMENT_BYTES;
        input.attendanceSheetAttached = attachSheet;
        const attachments = [
          ...(attach ? [{ filename: pdf.fileName, contentType: 'application/pdf', content: pdf.buffer }] : []),
          ...(attachSheet && sheet ? [{ filename: sheet.fileName, contentType: 'application/pdf', content: sheet.buffer }] : []),
        ];
        const send = await sendViaGmailOAuth({
          to: recipients.to.join(', '),
          cc: recipients.cc.length > 0 ? recipients.cc : undefined,
          subject: assessorEmailSubject(subjectTag, input),
          text: assessorEmailText(input) + (attach ? '' : `\n\nThe combined PDF is too large to attach: ${saved?.fileUrl || 'see the class folder in Google Drive'}`),
          html: assessorEmailHtml(input),
          attachments: attachments.length ? attachments : undefined,
          avoidDuplicateRetry: true,
        });

        if (!send.ok) {
          errors++;
          await pool.query(
            `INSERT INTO assessment_summary_record_bundle (course_run_id, email_error, updated_at) VALUES ($1::uuid, $2, now())
             ON CONFLICT (course_run_id) DO UPDATE SET email_error = EXCLUDED.email_error, updated_at = now()`,
            [courseRunId, send.error || 'send failed'],
          );
          console.error(`[auto-send-asr-to-assessor] ${label}: send failed — ${send.error}`);
          emailErrors.push(`${label}: ${send.error || 'send failed'}`);
          results.push({ courseRunId, status: 'error', error: send.error });
          continue;
        }

        await pool.query(
          `INSERT INTO assessment_summary_record_bundle (course_run_id, emailed_at, emailed_to, email_error, updated_at)
           VALUES ($1::uuid, now(), $2, NULL, now())
           ON CONFLICT (course_run_id) DO UPDATE
              SET emailed_at = now(), emailed_to = EXCLUDED.emailed_to, email_error = NULL, updated_at = now()`,
          [courseRunId, [...recipients.to, ...recipients.cc.map(c => `cc:${c}`)].join(', ')],
        );
        emailed++;
        results.push({
          courseRunId, runCode: details?.runCode, status: 'emailed', records: pdf.included.length, to: recipients.to, cc: recipients.cc,
          ...(sharingErrors.length ? { sharingErrors } : {}),
        });
        console.log(`[auto-send-asr-to-assessor] ${label}: emailed ${pdf.included.length} record(s) to ${recipients.to.join(', ')}${recipients.cc.length ? ` cc ${recipients.cc.join(', ')}` : ''}`);
      } catch (err) {
        errors++;
        emailErrors.push(`${label}: ${(err as Error).message}`);
        results.push({ courseRunId, status: 'error', error: (err as Error).message });
        console.error(`[auto-send-asr-to-assessor] ${label}: error —`, err);
      }
    }

    // Records still missing in recent classes, e.g. a template put right after the class.
    let rebuilt: Awaited<ReturnType<typeof rebuildMissingSummaryRecords>> | null = null;
    if (!one && !options.dryRun && !(await runStopRequested())) {
      rebuilt = await rebuildMissingSummaryRecords({ shouldStop: runStopRequested }).catch(e => ({
        classes: 0, regenerated: 0, errors: [(e as Error).message],
      }));
      if (rebuilt.errors.length) console.warn('[auto-send-asr-to-assessor] records not rebuilt:', rebuilt.errors.join(' | '));
    }

    // Before the class: can each course's template make a record? Staff hear about the ones that cannot.
    let templates: Partial<TemplateCheckResult> | null = null;
    if (!one && !(await runStopRequested())) {
      templates = await checkSummaryRecordTemplates({
        dryRun: options.dryRun, subjectTag, shouldStop: runStopRequested,
        staff: taskCc.length ? taskCc : splitEmails(tp.email_user),
      }).catch(e => ({ error: `Template check failed: ${(e as Error).message}` }));
      if (templates.unchecked?.length) console.warn('[auto-send-asr-to-assessor] templates not checked:', templates.unchecked.join(' | '));
      if (templates.error) {
        errors++;
        results.push({ status: 'error', error: templates.error });
        console.error(`[auto-send-asr-to-assessor] ${templates.error}`);
      }
    }

    const executionSteps = asrJobSteps({ classes: runs.rows.length, notMade, madeRecords, emailed, emailErrors, rebuilt, templates });

    const stats = {
      classes: runs.rows.length, emailed, skipped, errors, recordsRebuilt: rebuilt?.regenerated ?? 0,
      templatesToFix: templates?.problems?.length ?? 0,
    };
    console.log('[auto-send-asr-to-assessor] Done', stats);
    return {
      success: errors === 0,
      ...(errors > 0 ? { error: results.filter(r => r.status === 'error').map(r => String(r.error || '')).join(' | ').slice(0, 1000) } : {}),
      executionSteps, stats, results, ...(rebuilt ? { rebuilt } : {}), ...(templates ? { templates } : {}),
    };
  } catch (error) {
    console.error('[auto-send-asr-to-assessor] Fatal error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Internal error' };
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
  const body = req.body || {};
  const service = isServiceRequest(req);
  if (body.authKey !== SCHEDULER_SECRET && !service) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  // One-class, resend and dry-run options are for machine callers only.
  const options: RunOptions = service
    ? { courseRunId: typeof body.courseRunId === 'string' ? body.courseRunId : undefined, force: body.force === true, dryRun: body.dryRun === true }
    : {};
  const result = await runAutomation(options);
  return res.status(result.success ? 200 : 500).json(result);
}
