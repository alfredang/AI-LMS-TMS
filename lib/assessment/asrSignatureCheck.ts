import pool from '@/lib/db';
import { classTrainerEmailsSql } from '@/lib/email/fundedClassEmailRule';
import { loadOrderEmailTemplates } from '@/lib/orderIntake/orderIntakeSettings';
import { courseDatesLabel, htmlRowTable, renderOrderEmail, splitAddresses } from '@/lib/orderIntake/orderIntakeRule';
import { loadStaffTeams } from '@/lib/staffTeams/staffTeams';
import { sendViaGmailOAuth } from '@/lib/gmailOauthSend';
import { getTrainingPartnerIdentifiers } from '@/lib/trainingPartnerIdentifiers';
import { attendanceTallyRecipients } from '../attendance/attendanceTallyRule';
import { classSignLink } from './signOnPhoneRule';
import { runStopRequested } from '../sop/workflowStop';
import type { ExecutionStep } from '../sop/workflowExecutionRule';
import { loadAsrLearners } from './asrSignatures';
import {
  ASR_SIGNATURE_TEMPLATE, asrCheckDue, asrCheckSteps, asrSignatureKey, signedSummary, unsignedLearners, unsignedRows, type AsrCheckClass,
} from './asrSignatureRule';

/**
 * The end-of-class signature check (rule: ./asrSignatureRule.ts). dryRun sends nothing; previewTo sends to
 * that address only; courseRunId checks one class whatever its date and time. It never signs anything.
 */
export interface AsrSignatureCheckResult extends AsrCheckClass { to: string[]; cc: string[] }
export interface AsrSignatureCheckSummary { success: boolean; error?: string; dryRun: boolean; emailed: number; classes: AsrSignatureCheckResult[]; executionSteps: ExecutionStep[] }

export async function runAsrSignatureCheck(options: { dryRun?: boolean; previewTo?: string; courseRunId?: string } = {}): Promise<AsrSignatureCheckSummary> {
  const dryRun = options.dryRun !== false;
  const nowHhmm = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(11, 16);
  const { rows } = await pool.query(`
    SELECT cr.id::text AS id, cr.course_run_id::text AS run_code, c.title, COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
           cr.start_date::text AS start_date, cr.end_date::text AS end_date,
           (SELECT MAX(cs.end_time) FROM course_session cs
             WHERE cs.course_run_id = cr.id AND cs.deleted IS NOT TRUE
               AND regexp_replace(cs.start_date, '\\D', '', 'g') LIKE to_char(cr.end_date, 'YYYYMMDD') || '%') AS last_end
      FROM course_run cr JOIN course c ON c.id = cr.course_id
     WHERE COALESCE(NULLIF(c.new_course_code, ''), c.course_code) LIKE 'TGS-%'
       AND COALESCE(cr.class_status::text, '') <> 'Cancelled' AND cr.is_deleted IS NOT TRUE
       AND ${options.courseRunId ? '(cr.course_run_id::text = $1 OR cr.id::text = $1)' : `cr.end_date::date = (NOW() AT TIME ZONE 'Asia/Singapore')::date`}
     ORDER BY cr.course_run_id`, options.courseRunId ? [options.courseRunId] : []);
  const due = options.courseRunId ? rows : rows.filter((r) => asrCheckDue(r.last_end, nowHhmm));
  const learnersOf = await loadAsrLearners(due.map((r) => r.id));

  const template = (await loadOrderEmailTemplates())[ASR_SIGNATURE_TEMPLATE];
  const teams = await loadStaffTeams().catch(() => ({} as Partial<Awaited<ReturnType<typeof loadStaffTeams>>>));
  const operations = (teams.operations ?? []).map((m) => m.email);
  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  if (!dryRun) {
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
  }

  const classes: AsrSignatureCheckResult[] = [];
  let emailed = 0;
  for (const run of due) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    const learners = learnersOf.get(run.id) ?? [];
    if (!learners.length) continue;        // nobody attended: nothing to sign
    const entry: AsrSignatureCheckResult = { runCode: run.run_code, courseTitle: run.title, learners, result: 'every record signed', to: [], cc: [] };
    classes.push(entry);
    if (!unsignedLearners(learners).length) continue;
    try {
      const { rows: trainers } = await pool.query(classTrainerEmailsSql(), [run.id]);
      const recipients = options.previewTo
        ? { to: [options.previewTo.trim().toLowerCase()], cc: [] }
        : attendanceTallyRecipients(trainers.map((t) => t.email), splitAddresses(template.cc).valid, operations);
      Object.assign(entry, recipients);
      if (dryRun) { entry.result = 'dry run: would email'; continue; }
      if (!recipients.to.length) { entry.result = 'skipped: no trainer and no Operations team member'; continue; }
      if (!options.previewTo) {
        // Claimed before the send, so two runs never email one class twice.
        const claim = await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
          VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [asrSignatureKey(run.id)]);
        if (!claim.rowCount) { entry.result = 'already reminded today'; continue; }
      }
      const mail = renderOrderEmail(template, {
        TRAINER_NAME: trainers.map((t) => t.name).filter(Boolean).join(', ') || 'Trainer',
        COURSE_TITLE: run.title, COURSE_CODE: run.course_code, COURSE_RUN_ID: run.run_code,
        COURSE_DATES: courseDatesLabel(run.start_date, run.end_date),
        SIGNED_SUMMARY: signedSummary(learners),
        ITEMS: htmlRowTable(['Learner', 'Learner\'s signature', 'Assessor\'s signature'], unsignedRows(learners)),
        LEARNER_LINK: classSignLink(site, run.id), SITE_LINK: site,
        COMPANY_NAME: company?.name || company?.companyShortname || '',
      });
      const sent = await sendViaGmailOAuth({
        to: recipients.to.join(', '), cc: recipients.cc.length ? recipients.cc : undefined, subject: mail.subject, html: mail.html, avoidDuplicateRetry: true,
      });
      if (!sent.ok) {
        // Given back only when the email surely did not go.
        if (!options.previewTo && !sent.uncertain) {
          await pool.query(`DELETE FROM da_escalation_log WHERE issue_key = $1 AND sent_on = (NOW() AT TIME ZONE 'Asia/Singapore')::date`, [asrSignatureKey(run.id)]);
        }
        throw new Error(sent.error || 'the email was not sent');
      }
      emailed++;
      entry.result = 'emailed';
    } catch (e) {
      entry.result = `error: ${e instanceof Error ? e.message : String(e)}`;
      console.error(`[asr-signature-check] run ${run.run_code}: ${entry.result}`);
    }
  }
  const failed = classes.filter((c) => /^(error|skipped)/.test(c.result));
  return {
    success: !failed.length, dryRun, emailed, classes, executionSteps: asrCheckSteps(classes, emailed),
    ...(failed.length ? { error: failed.map((c) => `Run ${c.runCode}: ${c.result}`).join(' | ').slice(0, 1000) } : {}),
  };
}
