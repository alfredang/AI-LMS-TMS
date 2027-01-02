/**
 * Every SOP workflow shows a status: Active, Inactive or Stopped (user rule, 2026-12-16), read from
 * the scheduled jobs that run it. Pure (no database): lib/sop/sopFlowStatus.ts loads the jobs and
 * sends the hourly "Stopped" alert. The Direct Application flow keeps its own, deeper rule
 * (lib/directApplicationFlowStatusRule.ts) and its own hourly check.
 *
 *   Inactive  every job of the workflow is switched off in Scheduler, or the scheduler does not run here.
 *   Stopped   a switched-on job failed on its last run, or started over 60 minutes ago and has not finished.
 *   Active    otherwise. A workflow with no scheduled job runs when staff act: Active, "no scheduled job".
 */
export type SopFlowState = 'active' | 'inactive' | 'stopped';
export type SopFlowReason = 'ok' | 'manual' | 'job_off' | 'scheduler_off' | 'job_failed' | 'job_hung';

/** The Scheduler jobs each workflow depends on. Add the job here when a workflow gains one. */
export const SOP_FLOW_JOBS: Record<string, string[]> = {
  // No job: the storefront posts each order the moment it is placed (user rule, 2026-12-17).
  'storefront-order': [],
  'storefront-order-personal': [],
  'storefront-order-company': [],
  // Enhanced SFEC Subflow: the company form and Finance's claim start it, no job (user request, 2026-12-17).
  'enhanced-sfec': [],
  // Reusable subflows with no job of their own: they run inside the flow that calls them.
  'tpg-enrolment': [], 'class-creation': [],
  // SWDA Personal / Company Form Submission: the website posts each form the moment it is submitted, no job (user request, 2026-12-21).
  // The company form's jobs keep every company's documents folder open to its link, and email what is added to it to Finance (user rules, 2027-01-02).
  'swda-personal-form': [], 'swda-company-form': ['check_company_docs_folders', 'email_company_folder_documents'],
  // Reschedule and Withdrawal Subflows: the website calls the TMS when its form is submitted, no job (user request, 2026-12-21).
  'class-reschedule': [], 'class-withdrawal': [],
  // Enrollment Cancellation: staff press Cancel, no job (user request, 2026-12-25).
  'enrolment-cancellation': [],
  // Learner Cancellation: a class or an enrolment cancelled anywhere, every 15 minutes (user request, 2027-01-02).
  'learner-cancellation': ['learner_cancellation_notice'],
  // Pre Class Info: the emails before the class only (user request, 2026-12-17); the after-class jobs are Delivery's.
  'class-processes': ['auto_send_funded_class_confirmation', 'auto_send_funded_class_trainer_confirmation',
    'auto_send_funded_class_welcome', 'auto_send_funded_class_trainer_welcome'],
  // auto_create_trainer_folders (2 PM): the class's Assessment Records folder on its first day.
  'lesson-delivery': ['auto_create_trainer_folders', 'sync_ssg_attendance_live', 'attendance_tally_followup', 'auto_sync_attendance', 'sync_attendance_sheets',
    'save_class_recordings', 'asr_signature_check', 'auto_send_class_evaluation', 'auto_send_asr_to_assessor', 'auto_create_certificates'],
  // Trainer Assignment Agentic Flow (its two triggers and what follows) and its subflow (user rule, 2026-12-17).
  // sync_trainer_to_tpg (3 AM): pushes each class's TMS trainer to TPGateway.
  'trainer-invitation': ['auto_send_trainer_invitations', 'setup_class_trainers', 'daily_trainer_gap_reminder', 'sync_trainer_to_tpg'],
  'trainer-assignment-subflow': ['auto_send_trainer_invitations', 'auto_remind_trainer_invitations', 'expire_trainer_invitations'],
  // Trainer Ranking Subflow: a rule the invitation uses, no job of its own (user rule, 2026-12-17).
  'trainer-ranking-subflow': [],
  // Course Feedback Agentic Flow (user request, 2026-12-30): each submit sends its review; the 7:30 PM job emails the trainer and sends what is left.
  'course-feedback': ['auto_send_class_evaluation'],
  // Class Evaluation Subflow, called by Delivery and Assessment (user request, 2026-12-18).
  'class-evaluation': ['auto_send_class_evaluation'],
  // ASR Signing Subflow, called by Delivery and Assessment (user request, 2027-01-01): the last-day signature check.
  'asr-signing': ['asr_signature_check'],
  certificate: ['auto_create_certificates'],
  // Certificate Request: the website sends each form as it is submitted, no job of its own (user request, 2026-12-29);
  // the Certificate Subflow's daily job tries the open ones again.
  'certificate-request': [],
  // Proforma Invoice Subflow: the SkillsFuture Credit step of the Personal form is its only trigger, so it is
  // Active with no job (user rule, 2026-12-18: "make it active").
  'proforma-invoice': [],
  'support-ticketing': [], 'ssg-process-steps': [],
  // Invoice Generation Subflow: for Direct Applications its invoices, claim-ID sync and invoice emails run inside
  // the scheduled Direct Application run; a website order makes them when the order flow is called (no job).
  'personal-invoice': ['auto_retrieve_enrol_direct_applications'], 'company-invoice': [], 'billing-history': [],
  // Invoice Due Date Check Agentic Flow (user request, 2027-01-02): the daily check of every open QuickBooks invoice.
  'invoice-due-dates': ['check_invoice_due_dates'],
  // Receipt Agentic Flow (user request, 2026-12-29): the hourly QuickBooks payment check; staff's Paid button needs no job.
  receipt: ['check_invoice_payments'],
  // Trainer Payroll (user rule, 2026-12-21; lib/payroll/wsqPayoutRule.ts): a class's own end triggers its
  // payroll record (a timer for a TMS class, ai-mms's push for a non-WSQ class), with no Scheduler job; the one
  // job is the daily check that every completed class is in payroll.
  payroll: ['payroll_sanity_check'],
  // Upload Reach Subscribers Subflow (user request, 2026-12-21): the TMS half is this hourly job; the website and n8n send their own leads.
  'reach-subscriber': ['sync_leads_to_reach'],
  // Data Sanitisation Agentic Flow (user rule, 2026-12-22): the weekly sweep that masks learners' NRIC and phone numbers.
  'data-sanitisation': ['auto_sanitise_data'],
};

export const SOP_FLOW_HUNG_MINUTES = 60;
export const SOP_FLOW_LABELS: Record<SopFlowState, string> = { active: 'Active', inactive: 'Inactive', stopped: 'Stopped' };

export interface SopFlowJob {
  id: string;
  name?: string | null;
  enabled?: boolean | null;
  last_status?: string | null;
  last_run_at?: string | Date | null;
  last_started_at?: string | Date | null;
}
export interface SopFlowStatus {
  state: SopFlowState;
  reason: SopFlowReason;
  label: string;
  /** One plain sentence for the page and the alert email. */
  detail: string;
  lastRunAt: string | null;
  /** The job behind a Stopped status. */
  jobId?: string;
}

const ms = (v?: string | Date | null): number | null => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const jobName = (j: SopFlowJob) => `"${j.name || j.id}"`;

/**
 * A run that finished but left some items at a decision point (the Direct Application run records
 * "error: Direct application automation: N issue(s); see …"). The run itself finished and each
 * stopped application has its own escalation email, so the workflow is Active, as the Direct
 * Application chart's own rule says (`completed_with_errors` in directApplicationFlowStatusRule.ts).
 */
export const SOP_FINISHED_WITH_ITEM_ISSUES = /:\s*\d+ issue\(s\); see /i;

export function sopFlowStatus(input: { workflowId: string; jobs: SopFlowJob[]; runtimeEnabled: boolean; now?: Date }): SopFlowStatus {
  const now = (input.now ?? new Date()).getTime();
  const wanted = SOP_FLOW_JOBS[input.workflowId] ?? [];
  const jobs = input.jobs.filter((j) => wanted.includes(j.id));
  const last = Math.max(0, ...jobs.map((j) => ms(j.last_run_at) ?? 0));
  const lastRunAt = last ? new Date(last).toISOString() : null;
  const make = (state: SopFlowState, reason: SopFlowReason, detail: string, jobId?: string): SopFlowStatus =>
    ({ state, reason, label: SOP_FLOW_LABELS[state], detail, lastRunAt, jobId });

  if (!wanted.length) return make('active', 'manual', 'This workflow runs when staff or users act. It has no scheduled job.');
  const on = jobs.filter((j) => j.enabled === true);
  if (!on.length) {
    return make('inactive', 'job_off', wanted.length === 1
      ? 'Its scheduled job is switched off in Scheduler.' : 'All its scheduled jobs are switched off in Scheduler.');
  }
  if (!input.runtimeEnabled) return make('inactive', 'scheduler_off', 'The scheduler is not running on this server.');

  const hung = on.find((j) => {
    const started = ms(j.last_started_at);
    return !!started && started > (ms(j.last_run_at) ?? 0) && now - started > SOP_FLOW_HUNG_MINUTES * 60_000;
  });
  if (hung) return make('stopped', 'job_hung', `The job ${jobName(hung)} started more than ${SOP_FLOW_HUNG_MINUTES} minutes ago and has not finished.`, hung.id);
  const failed = on.find((j) => /^(error|failed)/i.test(String(j.last_status ?? '')) && !SOP_FINISHED_WITH_ITEM_ISSUES.test(String(j.last_status)));
  if (failed) {
    const why = String(failed.last_status).replace(/^(error|failed)\s*:?\s*/i, '').slice(0, 250);
    return make('stopped', 'job_failed', `The job ${jobName(failed)} failed on its last run${why ? `: ${why}` : '.'}`, failed.id);
  }
  const off = wanted.length - on.length;
  return make('active', 'ok', off > 0
    ? `Running: ${on.length} of ${wanted.length} scheduled jobs are switched on; the last runs finished.`
    : 'Running. The last run of every scheduled job finished.');
}

export const sopFlowAlertKey = (workflowId: string, status: SopFlowStatus): string =>
  `sop_flow_stopped:${workflowId}:${status.jobId ?? ''}:${status.reason}`;
