/**
 * Direct Application flow status: loader and the hourly "Stopped" alert.
 * Rule and wording: ./directApplicationFlowStatusRule.ts.
 */
import pool from './db';
import { ensureDaAutomationTable } from './directApplicationAutomationSchema';
import { daStaffEmailRecipients } from './directApplicationEscalation';
import { daFlowAlertKey, daFlowStatus, type DaFlowStatus } from './directApplicationFlowStatusRule';
import { loadOrderEmailTemplates } from './orderIntake/orderIntakeSettings';
import { renderOrderEmail } from './orderIntake/orderIntakeRule';
import { loadTrainingProviderEmailConfig, sendGmail } from './trainerInvitationSender';
import { getTrainingPartnerIdentifiers } from './trainingPartnerIdentifiers';

/** Same id as DA_AUTOMATION_TASK (kept literal to avoid a circular import). */
const DA_TASK_ID = 'auto_retrieve_enrol_direct_applications';

export function schedulerRunsHere(): boolean {
  return process.env.ENABLE_APP_SCHEDULER === 'true'
    || (process.env.NODE_ENV === 'production' && process.env.ENABLE_APP_SCHEDULER !== 'false');
}

export async function loadDaFlowStatus(now = new Date()): Promise<DaFlowStatus> {
  await ensureDaAutomationTable();
  const [config, latest, finished] = await Promise.all([
    pool.query(`SELECT enabled FROM scheduler_config WHERE id = $1`, [DA_TASK_ID]),
    pool.query(`SELECT status, started_at, completed_at, errors FROM da_automation_run ORDER BY started_at DESC LIMIT 1`),
    pool.query(`SELECT MAX(COALESCE(completed_at, started_at)) AS at FROM da_automation_run WHERE status LIKE 'completed%'`),
  ]);
  return daFlowStatus({
    configuredEnabled: config.rows[0]?.enabled === true,
    runtimeEnabled: schedulerRunsHere(),
    latest: latest.rows[0] ?? null,
    lastFinishedAt: finished.rows[0]?.at ?? null,
    now,
  });
}

export interface DaFlowCheckSummary {
  status: DaFlowStatus;
  to: string | null;
  cc: string[];
  subject?: string;
  email: string;
}

/**
 * The hourly check (job da_flow_status_check): when the flow is Stopped, email the admin, once
 * a day for the same cause. dryRun sends nothing; previewTo sends the alert wording to that
 * address only, whatever the status.
 */
export async function checkDaFlowStatus(options: { dryRun?: boolean; previewTo?: string } = {}): Promise<DaFlowCheckSummary> {
  const status = await loadDaFlowStatus();
  const template = (await loadOrderEmailTemplates()).da_flow_stopped;
  const recipients = options.previewTo ? [options.previewTo.trim().toLowerCase()] : await daStaffEmailRecipients(template);
  const summary: DaFlowCheckSummary = { status, to: recipients[0] ?? null, cc: recipients.slice(1), email: 'not stopped: nothing sent' };
  if (status.state !== 'stopped' && !options.previewTo) return summary;

  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  const mail = renderOrderEmail(template, {
    REASON: status.detail,
    LAST_RUN: status.lastRunAt
      ? `${new Date(status.lastRunAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'short' })} (Singapore time)`
      : 'none recorded',
    FLOW_LINK: `${site}/?view=workflowGuides&adminPage=workflowGuides&sop=direct-application`,
    SITE_LINK: site,
    COMPANY_NAME: company?.name || company?.companyShortname || '',
  });
  summary.subject = mail.subject;
  if (options.dryRun) { summary.email = 'dry run'; return summary; }

  await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
    issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (issue_key, sent_on))`);
  const key = daFlowAlertKey(status);
  if (!options.previewTo) {
    const already = await pool.query(
      `SELECT 1 FROM da_escalation_log WHERE issue_key = $1 AND sent_on = (NOW() AT TIME ZONE 'Asia/Singapore')::date`, [key]);
    if (already.rowCount) { summary.email = 'already sent today for this cause'; return summary; }
  }
  if (!recipients.length) {
    summary.email = 'skipped: no recipients set (Training Provider → Templates → Order Enrolment Emails → Flow stopped alert)';
    return summary;
  }
  const tp = await loadTrainingProviderEmailConfig().catch(() => null);
  if (!tp) { summary.email = 'skipped: Gmail not configured'; return summary; }
  await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
  if (!options.previewTo) {
    await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
      VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [key]);
  }
  summary.email = 'sent';
  console.log(`📧 [da-flow-status] Stopped (${status.reason}) → ${recipients.join(', ')}`);
  return summary;
}
