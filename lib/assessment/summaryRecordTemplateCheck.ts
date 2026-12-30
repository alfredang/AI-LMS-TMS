/**
 * Before the class: can the course's Assessment Summary Record template really
 * produce a signed record? (user request, 2026-12-30: "make sure all the ASR
 * are generated in the future"). Run by the 7 PM job (auto_send_asr_to_assessor)
 * for every course with a class running or starting in the next 14 days: the link
 * must name a Drive file, open with the app's account, and hold the Candidate /
 * Assessor sign-off table. Staff get one email listing the courses to fix and the
 * finished classes whose records are waiting, each item at most once a day.
 *
 * A template that passed is tested again only when its file changes
 * (asr_template_check). Drive being unreachable is not a template problem: it is
 * reported as `unchecked`, never emailed as a course to fix.
 *
 * Rule and wording: summaryRecordTemplateRule.ts.
 */
import pool from '../db';
import { extractGoogleFileId, getDriveClient } from '../google-drive/drive-helpers';
import { calendarHasLearnersSql, calendarWsqCourseSql } from '../calendar/myCalendarRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { sendViaGmailOAuth } from '../gmailOauthSend';
import { ccWithTeams } from '../staffTeams/staffTeamRule';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { fetchTemplatePdf } from './summaryRecord';
import { inspectSummaryRecordTemplate } from './summaryRecordStamp';
import {
  HELD_ASR_PREFIX, HELD_ASR_RETRY_DAYS, NO_SIGN_OFF_TABLE_REASON, NO_TEMPLATE_REASON, TEMPLATE_CHECK_DAYS,
  heldClassKey, summaryTemplateUrl, templateAlertEmail, templateProblemKey,
  type HeldClass, type TemplateProblem,
} from './summaryRecordTemplateRule';

const SG_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;

export interface TemplateCheckResult {
  courses: number;
  problems: TemplateProblem[];
  held: HeldClass[];
  /** Courses Drive could not be asked about this time. */
  unchecked: string[];
  emailed: boolean;
  to: string[];
  cc: string[];
  error?: string;
}

async function ensureTables(): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS asr_template_check (
    file_id TEXT PRIMARY KEY, file_modified TEXT NOT NULL, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
    issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (issue_key, sent_on))`);
}

/** Why this template cannot produce a record, or null when it can. Throws when Drive cannot answer. */
async function templateReason(
  drive: Awaited<ReturnType<typeof getDriveClient>>, url: string, courseCode: string, remember: boolean,
): Promise<string | null> {
  const fileId = extractGoogleFileId(url);
  if (!fileId) return NO_TEMPLATE_REASON;
  let modified = '';
  try {
    const meta = await drive.files.get({ fileId, fields: 'id, modifiedTime, trashed', supportsAllDrives: true });
    if (meta.data.trashed) return 'The template file is in the Google Drive bin';
    modified = meta.data.modifiedTime || '';
  } catch (e: any) {
    const status = Number(e?.code ?? e?.status ?? e?.response?.status);
    if (status === 404 || (status === 403 && !/rate|quota/i.test(String(e?.message)))) {
      return 'The template link does not open a file in Google Drive (deleted, not shared with the TMS, or a wrong link)';
    }
    throw e;
  }
  if (modified) {
    const known = await pool.query(`SELECT 1 FROM asr_template_check WHERE file_id = $1 AND file_modified = $2`, [fileId, modified]);
    if (known.rowCount) return null;
  }
  const { bytes } = await fetchTemplatePdf(drive, url, courseCode);
  if (!(await inspectSummaryRecordTemplate(bytes))) return NO_SIGN_OFF_TABLE_REASON;
  if (modified && remember) {
    await pool.query(
      `INSERT INTO asr_template_check (file_id, file_modified) VALUES ($1, $2)
       ON CONFLICT (file_id) DO UPDATE SET file_modified = EXCLUDED.file_modified, checked_at = NOW()`, [fileId, modified]);
  }
  return null;
}

export async function checkSummaryRecordTemplates(opts: {
  dryRun?: boolean; subjectTag: string;
  /** The job's CC Recipients in Scheduler, else the company mailbox. */
  staff: string[];
  shouldStop?: () => Promise<boolean>;
}): Promise<TemplateCheckResult> {
  const out: TemplateCheckResult = { courses: 0, problems: [], held: [], unchecked: [], emailed: false, to: [], cc: [] };
  // A tenant that signs no Assessment Summary Records (no course has a template) is not asked for templates.
  const used = await pool.query(`SELECT assessment_summary_record_url AS url FROM course WHERE assessment_summary_record_url ILIKE 'http%'`);
  if (!used.rows.some(r => summaryTemplateUrl(r.url))) return out;
  await ensureTables();
  await ensureClassMembershipTables();

  const { rows } = await pool.query(
    `SELECT c.id, ${currentCourseCodeSql('c')} AS code, c.title, c.assessment_summary_record_url AS url,
            json_agg(json_build_object('runCode', COALESCE(cr.course_run_id::text, ''), 'startDate', to_char(cr.start_date, 'YYYY-MM-DD'))
                     ORDER BY cr.start_date) AS classes
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE COALESCE(cr.is_deleted, false) = false
        AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
        AND cr.end_date >= ${SG_TODAY} AND cr.start_date <= ${SG_TODAY} + $1::int
        AND ${calendarWsqCourseSql('cr')} AND ${calendarHasLearnersSql('cr')}
      GROUP BY c.id ORDER BY MIN(cr.start_date)`, [TEMPLATE_CHECK_DAYS]);
  out.courses = rows.length;

  let drive: Awaited<ReturnType<typeof getDriveClient>> | null = null;
  for (const row of rows as { id: string; code: string; title: string; url: string | null; classes: TemplateProblem['classes'] }[]) {
    if (opts.shouldStop && (await opts.shouldStop())) break;
    const url = summaryTemplateUrl(row.url);
    let reason: string | null = NO_TEMPLATE_REASON;
    if (url) {
      try {
        drive ??= await getDriveClient();
        reason = await templateReason(drive, url, row.code, !opts.dryRun);
      } catch (e) {
        out.unchecked.push(`${row.code}: ${(e as Error).message}`);
        continue;
      }
    }
    if (reason) out.problems.push({ courseId: row.id, courseCode: row.code || '', courseTitle: row.title || '', reason, classes: row.classes });
  }

  out.held = (await pool.query(
    `SELECT cr.id AS "courseRunId", COALESCE(cr.course_run_id::text, '') AS "runCode", c.title AS "courseTitle",
            to_char(cr.end_date, 'YYYY-MM-DD') AS "endDate", b.email_error AS reason
       FROM assessment_summary_record_bundle b
       JOIN course_run cr ON cr.id = b.course_run_id JOIN course c ON c.id = cr.course_id
      WHERE b.emailed_at IS NULL AND b.email_error LIKE $1 || '%'
        AND COALESCE(cr.is_deleted, false) = false
        AND cr.end_date >= ${SG_TODAY} - $2::int
      ORDER BY cr.end_date DESC`, [HELD_ASR_PREFIX, HELD_ASR_RETRY_DAYS])).rows as HeldClass[];

  const sentToday = new Set((await pool.query(
    `SELECT issue_key FROM da_escalation_log WHERE sent_on = ${SG_TODAY} AND issue_key LIKE 'asr\\_%'`)).rows.map(r => r.issue_key as string));
  const problems = out.problems.filter(p => !sentToday.has(templateProblemKey(p.courseId)));
  const held = out.held.filter(h => !sentToday.has(heldClassKey(h.courseRunId)));

  // The Operations team is always copied (staffTeamRule.ts); with nobody else named, the email goes To them.
  const teams = await loadStaffTeams().catch(() => ({}));
  const copied = ccWithTeams('asr_template_alert', [], teams, opts.staff);
  out.to = opts.staff.length ? opts.staff : copied;
  out.cc = opts.staff.length ? copied : [];
  if (opts.dryRun || (!problems.length && !held.length)) return out;
  if (!out.to.length) return { ...out, error: 'Template alert not sent: no recipient (Scheduler CC Recipients, company mailbox or Operations team)' };

  const mail = templateAlertEmail(opts.subjectTag, problems, held);
  const send = await sendViaGmailOAuth({
    to: out.to.join(', '), cc: out.cc.length ? out.cc : undefined, subject: mail.subject, text: mail.text, html: mail.html, avoidDuplicateRetry: true,
  });
  if (!send.ok) return { ...out, error: `Template alert not sent: ${send.error || 'send failed'}` };
  out.emailed = true;
  await pool.query(
    `INSERT INTO da_escalation_log (issue_key, sent_on) SELECT k, ${SG_TODAY} FROM unnest($1::text[]) k ON CONFLICT DO NOTHING`,
    [[...problems.map(p => templateProblemKey(p.courseId)), ...held.map(h => heldClassKey(h.courseRunId))]]);
  return out;
}
