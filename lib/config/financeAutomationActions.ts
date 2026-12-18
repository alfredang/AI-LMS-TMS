/**
 * Registry for finance automation migrated from Google Sheets "Start Processing".
 * Webhook actions read URL from env: process.env[action.webhookEnvKey].
 */

export type FinanceAutomationKind = 'ssg_grant_refresh' | 'n8n_webhook';

export interface FinanceAutomationActionDef {
  id: string;
  menuLabel: string;
  kind: FinanceAutomationKind;
  /** For n8n_webhook: name of env var holding the full webhook URL */
  webhookEnvKey?: string;
  httpMethod?: 'POST' | 'GET';
  description: string;
}

export const FINANCE_AUTOMATION_ACTIONS: FinanceAutomationActionDef[] = [
  {
    id: 'process-grants',
    menuLabel: 'Process Grants',
    kind: 'ssg_grant_refresh',
    description: 'Fetch grant details from SSG for selected enrolment IDs and upsert into ssg_grants.',
  },
  {
    id: 'update-grant-status-total',
    menuLabel: 'Update Grant Status & Total Grant',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_UPDATE_GRANT_STATUS_TOTAL',
    description: 'Triggers n8n workflow (legacy sheet automation).',
  },
  {
    id: 'update-assessment',
    menuLabel: 'Update Assessment',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_UPDATE_ASSESSMENT',
    httpMethod: 'GET',
    description: 'Triggers n8n assessment sync (GET webhook).',
  },
  {
    id: 'create-enrolments-error-status',
    menuLabel: 'Create Enrolments For Error Status',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_CREATE_ENROLMENTS_ERROR_STATUS',
    description: 'Triggers n8n workflow for error-status enrolments.',
  },
  {
    id: 'manual-enrolment',
    menuLabel: 'Manual Enrolment',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_MANUAL_ENROLMENT',
    description: 'Triggers n8n manual enrolment workflow.',
  },
  {
    id: 'update-claim-id-all-course-run',
    menuLabel: 'Update Claim ID In All Course Run',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_UPDATE_CLAIM_ID_ALL_COURSE_RUN',
    description: 'Triggers n8n claim ID update across course runs.',
  },
  {
    id: 'check-duplicates-da',
    menuLabel: 'Check Duplicates for DA',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_CHECK_DUPLICATES_DA',
    description: 'Triggers n8n direct-application duplicate check.',
  },
  {
    id: 'direct-application-enrolment',
    menuLabel: 'For Direct Application',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_DIRECT_APPLICATION_ENROLMENT',
    description: 'Triggers n8n direct application enrolment workflow.',
  },
  {
    id: 'grant-query',
    menuLabel: 'For Grant Query',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_GRANT_QUERY',
    description: 'Triggers n8n grant query workflow.',
  },
  {
    id: 'process-enrolment-grants-backup',
    menuLabel: 'Process Enrolments & Grant (Marcus Backup)',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_PROCESS_ENROLMENT_GRANTS',
    description: 'Triggers n8n backup workflow.',
  },
  {
    id: 'company-sponsored-enrolment',
    menuLabel: 'Create Employer Enrolment',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_COMPANY_SPONSORED_ENROLMENT',
    description: 'Triggers n8n company-sponsored / employer enrolment workflow.',
  },
  {
    id: 'append-cancelled-class-trainees',
    menuLabel: 'Append Cancelled Class Trainees (Enrolment & Invoice)',
    kind: 'n8n_webhook',
    webhookEnvKey: 'N8N_WEBHOOK_APPEND_CANCELLED_CLASS_TRAINEES',
    description: 'Triggers n8n workflow for cancelled class trainees data.',
  },
];

export function getFinanceAutomationAction(actionId: string): FinanceAutomationActionDef | undefined {
  return FINANCE_AUTOMATION_ACTIONS.find((a) => a.id === actionId);
}
