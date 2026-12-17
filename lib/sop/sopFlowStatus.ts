/**
 * SOP workflow status: loader and the hourly "Stopped" alert (job sop_flow_status_check).
 * Rule: ./sopFlowStatusRule.ts. The Direct Application flow has its own check (da_flow_status_check).
 */
import pool from '@/lib/db';
import { daStaffEmailRecipients } from '@/lib/directApplicationEscalation';
import { schedulerRunsHere } from '@/lib/directApplicationFlowStatus';
import { loadOrderEmailTemplates } from '@/lib/orderIntake/orderIntakeSettings';
import { renderOrderEmail } from '@/lib/orderIntake/orderIntakeRule';
import { loadTrainingProviderEmailConfig, sendGmail } from '@/lib/trainerInvitationSender';
import { getTrainingPartnerIdentifiers } from '@/lib/trainingPartnerIdentifiers';
import { loadStaffTeams } from '@/lib/staffTeams/staffTeams';
import { sopStoppedRecipients } from '@/lib/staffTeams/staffTeamRule';
import { SOP_FLOW_JOBS, sopFlowAlertKey, sopFlowStatus, type SopFlowJob, type SopFlowStatus } from './sopFlowStatusRule';

export async function loadSopFlowStatuses(now = new Date()): Promise<Record<string, SopFlowStatus>> {
  const ids = [...new Set(Object.values(SOP_FLOW_JOBS).flat())];
  const jobs: SopFlowJob[] = await pool.query(
    `SELECT id, name, enabled, last_status, last_run_at, to_jsonb(s)->>'last_started_at' AS last_started_at
       FROM scheduler_config s WHERE id = ANY($1)`, [ids]).then((r) => r.rows).catch(() => []);
  const runtimeEnabled = schedulerRunsHere();
  return Object.fromEntries(Object.keys(SOP_FLOW_JOBS).map((workflowId) =>
    [workflowId, sopFlowStatus({ workflowId, jobs, runtimeEnabled, now })]));
}

export interface SopFlowCheckSummary {
  statuses: Record<string, SopFlowStatus>;
  stopped: string[];
  to: string | null;
  cc: string[];
  emails: { workflow: string; subject: string; result: string; to: string | null; cc: string[] }[];
}

/**
 * When a workflow is Stopped, email the admin, once a day for the same workflow, job and cause.
 * Wording, To and Cc: Training Provider → Templates → Order Enrolment Emails → Workflow stopped alert;
 * while its To is empty, the Escalation Recipients of the Direct Application job in Scheduler.
 * A workflow in SOP_STOPPED_TEAM_CC (Delivery and Assessment Agentic Flow, Certificate Subflow) also copies its team.
 * dryRun sends nothing; previewTo sends the wording to that address only.
 */
export async function checkSopFlowStatuses(
  options: { dryRun?: boolean; previewTo?: string; titles?: Record<string, string> } = {},
): Promise<SopFlowCheckSummary> {
  const statuses = await loadSopFlowStatuses();
  const template = (await loadOrderEmailTemplates()).workflow_stopped;
  const base = options.previewTo ? [options.previewTo.trim().toLowerCase()] : await daStaffEmailRecipients(template);
  const teams = options.previewTo ? {} : await loadStaffTeams().catch(() => ({}));
  const recipientsFor = (id: string) => sopStoppedRecipients(base, options.previewTo ? undefined : id, teams);
  const recipients = base;
  const stopped = Object.keys(statuses).filter((id) => statuses[id].state === 'stopped');
  const summary: SopFlowCheckSummary = { statuses, stopped, to: recipients[0] ?? null, cc: recipients.slice(1), emails: [] };
  if (!stopped.length) return summary;

  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  if (!options.dryRun) {
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
  }
  const tp = options.dryRun ? null : await loadTrainingProviderEmailConfig().catch(() => null);

  for (const id of stopped) {
    const status = statuses[id];
    const mail = renderOrderEmail(template, {
      WORKFLOW: options.titles?.[id] || SOP_WORKFLOW_TITLES[id] || id,
      REASON: status.detail,
      LAST_RUN: status.lastRunAt
        ? `${new Date(status.lastRunAt).toLocaleString('en-GB', { timeZone: 'Asia/Singapore', dateStyle: 'medium', timeStyle: 'short' })} (Singapore time)`
        : 'none recorded',
      FLOW_LINK: `${site}/?view=workflowGuides&adminPage=workflowGuides&sop=${id}`,
      SITE_LINK: site,
      COMPANY_NAME: company?.name || company?.companyShortname || '',
    });
    const recipients = recipientsFor(id);
    const entry = { workflow: id, subject: mail.subject, result: 'dry run', to: recipients[0] ?? null, cc: recipients.slice(1) };
    summary.emails.push(entry);
    if (options.dryRun) continue;
    const key = sopFlowAlertKey(id, status);
    if (!options.previewTo) {
      const already = await pool.query(
        `SELECT 1 FROM da_escalation_log WHERE issue_key = $1 AND sent_on = (NOW() AT TIME ZONE 'Asia/Singapore')::date`, [key]);
      if (already.rowCount) { entry.result = 'already sent today for this cause'; continue; }
    }
    if (!recipients.length) { entry.result = 'skipped: no recipients set (Order Enrolment Emails → Workflow stopped alert)'; continue; }
    if (!tp) { entry.result = 'skipped: Gmail not configured'; continue; }
    await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
    if (!options.previewTo) {
      await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
        VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [key]);
    }
    entry.result = 'sent';
    console.log(`📧 [sop-flow-status] ${id} Stopped (${status.reason}) → ${recipients.join(', ')}`);
  }
  return summary;
}

/** Names for the alert email; the SOP page holds the same titles. */
export const SOP_WORKFLOW_TITLES: Record<string, string> = {
  'storefront-order': 'Website Course Registration Agentic Flow', 'class-processes': 'Pre Class Info Agentic Flow',
  'storefront-order-personal': 'Website Registration - Personal Subflow', 'storefront-order-company': 'Website Registration - Company Subflow',
  'enhanced-sfec': 'Enhanced SFEC Subflow',
  'lesson-delivery': 'Delivery and Assessment Agentic Flow', 'trainer-invitation': 'Trainer Assignment Agentic Flow',
  'trainer-assignment-subflow': 'Trainer Assignment Subflow', 'trainer-ranking-subflow': 'Trainer Ranking Subflow',
  certificate: 'Certificate Subflow', 'proforma-invoice': 'Proforma Invoice Subflow',
  'personal-invoice': 'Invoice Creation Subflow',
};
