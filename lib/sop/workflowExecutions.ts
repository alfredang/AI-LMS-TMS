/**
 * The executions of one Agentic Workflow, newest first (Execution tab; rule and wording:
 * ./workflowExecutionRule.ts). Read only. Two kinds:
 *   run   a run of one of the workflow's Scheduler jobs (workflow_execution; before that table existed, the
 *         job's last run in scheduler_config and the runs its own log kept), or a Direct Application pull;
 *   item  one application, order, form, class, invitation or invoice, from the records the workflow keeps.
 * Staff only, and never an NRIC: names and emails at most. An execution somebody stopped is shown as Stopped;
 * `stop_key` names the record a Stop is kept on (./workflowStop.ts), the same key in every workflow that shows it.
 */
import pool from '@/lib/db';
import { queryWithoutJit } from '../dbSchemaGuard';
import {
  CUT_OFF_REASON, applyStop, buildExecution, daRunSteps, executionCutOff, executionJobs, newestFirst, settleSteps, stopKindOf,
  sanitisedSummary, sanitiseLogSteps, type SanitiseLogRow,
  type ExecutionStep, type StepFact, type WorkflowExecution,
} from './workflowExecutionRule';
import { resolveClassHasTrainerSql } from '../trainers/trainerInvitationTriggerRule';
import { trainerEmailLog, trainerEmailSummary, type InvitationEmail, type ReminderEmail } from '../trainers/trainerEmailLogRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { recordingSteps } from '../google-drive/classRecordingTrackRule';
import { runHasLearnersSql } from '../class/confirmedClassRule';
import type { CancelStep } from '../enrolment/enrolmentCancellationRule';
import { FOLLOW_UP_MAX_TRIES } from '../reschedule/withdrawalFollowUpRule';
import { asrClassFacts, type AsrClassRow } from '../assessment/asrExecutionRule';
import { lateSignedAsrSql } from '../assessment/summaryRecordTemplateRule';
import { ensureWorkflowExecutionTable } from './workflowExecutionLog';
import { companyStopKeySql, loadStops } from './workflowStop';
import { companyOrderOnAdminCalendarSql } from '../orderIntake/companyOrderCalendarRule';
import { evaluationClassRanSql, EVALUATION_LATE_DAYS } from '../feedback/classEvaluationRule';
import { REVIEW_PUBLISH_MIN_AVERAGE, reviewAverage, reviewSkippedReason } from '../feedback/storefrontReviewRule';
import { COMPANY_TPG_VERIFICATION_PENDING } from '../orderIntake/orderEnrolmentResultRule';

const LIMIT = 200;
/** The least runs kept on the list for each Scheduler job of a workflow with many jobs. */
const RUNS_PER_JOB = 40;
type Row = Record<string, any>;
const text = (v: unknown) => String(v ?? '').trim();
const join = (...parts: unknown[]) => parts.map(text).filter(Boolean).join(' · ');
const latest = (...dates: unknown[]) => dates.filter(Boolean).map((d) => new Date(d as string)).filter((d) => !Number.isNaN(d.getTime()))
  .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
/**
 * One record as an execution. Its End Time is the last time on record: the time its source gives (an
 * email sent, the row's last change; the start itself for a record that is one moment) or a later
 * step's own time, whichever is later. A step done before the start (a trainer already on the class)
 * is not an end, and with no such time on record the End Time stays empty ("not recorded").
 */
const item = (row: Row, trigger: string, title: string, subtitle: string, facts: StepFact[], finishedAt?: unknown): WorkflowExecution => {
  const steps = settleSteps(facts);
  const start = row.started_at ? new Date(row.started_at).getTime() : NaN;
  const time = (d: unknown) => new Date(d as string).getTime();
  const end = latest(...[finishedAt].filter((d) => d && !(time(d) < start)), ...steps.map((s) => s.at).filter((d) => d && !(time(d) <= start)));
  return { ...buildExecution({ id: text(row.id), kind: 'item', title, subtitle, trigger, startedAt: row.started_at, finishedAt: end, steps }),
    ...(row.stop_key ? { stopKeys: [row.stop_key].flat() } : {}) };
};

/* ---------- Scheduler job runs ---------- */

async function jobRuns(workflowId: string): Promise<WorkflowExecution[]> {
  const jobs = executionJobs(workflowId);
  if (!jobs.length) return [];
  await ensureWorkflowExecutionTable();
  const [{ rows }, { rows: config }] = await Promise.all([
    // The newest runs of each job, so an hourly job does not push a daily one off the list.
    pool.query(`SELECT * FROM (SELECT w.*, ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY started_at DESC) AS nth FROM workflow_execution w WHERE job_id = ANY($1)) w
                 WHERE nth <= $2 ORDER BY started_at DESC`, [jobs, Math.max(RUNS_PER_JOB, Math.floor(LIMIT / jobs.length))]),
    pool.query(`SELECT id, name, last_started_at, last_run_at, last_status FROM scheduler_config WHERE id = ANY($1)`, [jobs]),
  ]);
  const out: WorkflowExecution[] = rows.map((r: Row) => {
    const cutOff = r.status === 'processing' && executionCutOff(r.started_at, r.finished_at);
    const steps: ExecutionStep[] = cutOff ? [{ name: 'Job started', status: 'completed' }, { name: text(r.job_name) || r.job_id, status: 'failed', detail: CUT_OFF_REASON }]
      : r.steps?.length ? r.steps : [{ name: 'Job started', status: 'completed' }, { name: text(r.job_name) || r.job_id, status: 'processing' }];
    return { ...buildExecution({ id: r.id, kind: 'run', title: text(r.job_name) || r.job_id, trigger: r.trigger === 'manual' ? 'Run now' : 'Schedule',
      subtitle: r.job_id === SANITISE_JOB ? sanitisedSummary(steps) : undefined,
      startedAt: r.started_at, finishedAt: r.finished_at, steps }), stopKeys: [`run:${r.id}`] };
  });
  // The last run before runs were recorded, so a job is not blank until its next slot.
  for (const c of config as Row[]) {
    // Data Sanitisation's earlier runs come from its own log (sanitiseHistory), each with its count.
    if (!c.last_run_at || c.id === SANITISE_JOB || rows.some((r: Row) => r.job_id === c.id)) continue;
    const error = /^(error|failed)/i.test(text(c.last_status)) ? text(c.last_status).replace(/^(error|failed)\s*:?\s*/i, '') : '';
    const started = c.last_started_at && c.last_started_at <= c.last_run_at ? c.last_started_at : null;
    out.push(buildExecution({ id: `last:${c.id}`, kind: 'run', title: text(c.name) || c.id, trigger: 'Schedule', startedAt: started ?? c.last_run_at,
      finishedAt: started ? c.last_run_at : null,
      steps: settleSteps([{ name: 'Job started', done: true }, { name: text(c.name) || c.id, done: !error, failed: error, detail: 'Last run before the execution history began' }]) }));
  }
  return out;
}

/** The class emails sent by the four scheduled class emails, a run each, from their own log (the days before runs were recorded too). */
async function classEmailRuns(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT l.run_id AS id, l.task_id, MIN(l.created_at) AS started_at, MAX(l.created_at) AS finished_at, l.course_run_id, MAX(c.title) AS course,
           COUNT(*)::int AS n, COUNT(*) FILTER (WHERE l.status IN ('failed', 'error'))::int AS failed, MAX(l.error_message) AS error
      FROM funded_class_email_log l LEFT JOIN course_run cr ON cr.id = l.course_run_uuid LEFT JOIN course c ON c.id = cr.course_id
     WHERE l.status <> 'summary' AND l.task_id NOT LIKE '%superseded%'
     GROUP BY l.run_id, l.task_id, l.course_run_id ORDER BY MIN(l.created_at) DESC LIMIT 400`);
  const names: Record<string, string> = {
    auto_send_funded_class_confirmation: 'Class Confirmation to learners', auto_send_funded_class_welcome: 'Welcome to TIA TMS to learners',
    auto_send_funded_class_welcome_late: 'Updated Welcome after a late trainer', auto_send_funded_class_trainer_confirmation: 'Class Confirmation to the trainer',
    auto_send_funded_class_trainer_welcome: 'Trainer Welcome',
  };
  return rows.map((r: Row) => item({ ...r, id: `mail:${r.id}:${r.course_run_id}` }, 'Schedule', names[r.task_id] || 'Class email', join(r.course_run_id && `Run ${r.course_run_id}`, r.course), [
    { name: 'Class due for this email', done: r.started_at },
    { name: 'Email sent', done: !r.failed && r.finished_at, failed: r.failed ? `${r.failed} of ${r.n} not sent. ${text(r.error)}` : '', detail: `${r.n} recipient${r.n === 1 ? '' : 's'}` },
  ], r.finished_at));
}

/* ---------- Data Sanitisation: the runs logged before the Execution tab recorded them ---------- */

const SANITISE_JOB = 'auto_sanitise_data';

/**
 * One run each from auto_sanitise_data_log (a row per table), with the records it masked, for the runs from
 * before workflow_execution recorded the job: the runs since then come from jobRuns, so none shows twice.
 */
async function sanitiseHistory(): Promise<WorkflowExecution[]> {
  if (!(await pool.query(`SELECT to_regclass('public.auto_sanitise_data_log') IS NOT NULL AS ok`)).rows[0]?.ok) return [];
  await ensureWorkflowExecutionTable();
  const { SANITISE_TARGETS } = await import('../security/dataSanitisationTargets');
  const labels = new Map(SANITISE_TARGETS.map((t) => [t.table, t.label]));
  const { rows: runs } = await pool.query(`
    SELECT run_id, MIN(created_at) AS started_at, MAX(created_at) AS finished_at,
           EXTRACT(ISODOW FROM MIN(created_at) AT TIME ZONE 'Asia/Singapore')::int AS dow,
           EXTRACT(HOUR FROM MIN(created_at) AT TIME ZONE 'Asia/Singapore')::int AS hour
      FROM auto_sanitise_data_log
     GROUP BY run_id
    HAVING MIN(created_at) < COALESCE((SELECT MIN(started_at) FROM workflow_execution WHERE job_id = $1), 'infinity')
     ORDER BY MIN(created_at) DESC LIMIT ${LIMIT}`, [SANITISE_JOB]);
  if (!runs.length) return [];
  const { rows } = await pool.query(`SELECT run_id, table_name, rows_scanned, rows_updated, status, message FROM auto_sanitise_data_log
     WHERE run_id = ANY($1) ORDER BY id`, [runs.map((r: Row) => r.run_id)]);
  return runs.map((r: Row) => {
    const steps = sanitiseLogSteps(rows.filter((x: Row) => x.run_id === r.run_id).map((x: Row) => ({ ...x, label: labels.get(x.table_name) }) as SanitiseLogRow));
    return buildExecution({ id: `log:${r.run_id}`, kind: 'run', title: 'Auto Sanitise Old PII', subtitle: sanitisedSummary(steps),
      trigger: r.dow === 7 && r.hour === 2 ? 'Schedule' : 'Run now', startedAt: r.started_at, finishedAt: r.finished_at, steps });
  });
}

/* ---------- Direct Applications ---------- */

async function daRuns(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT * FROM da_automation_run ORDER BY started_at DESC LIMIT 100`);
  return rows.map((r: Row) => {
    const cutOff = r.status === 'running' && executionCutOff(r.started_at, r.completed_at);
    const steps = daRunSteps(cutOff ? { ...r, status: 'interrupted' } as any : r as any);
    return { ...buildExecution({ id: `run:${r.id}`, kind: 'run', title: r.recovery ? 'Weekly 180-day recovery' : 'Fetch & Enrol Direct Applications',
      trigger: 'TPGateway pull', startedAt: r.started_at, finishedAt: r.completed_at, steps }), stopKeys: [`run:da:${r.id}`] };
  });
}

const DA_SQL = `
  SELECT da.id::text, 'da:' || da.id::text AS stop_key, da.application_id, da.trainee_name, da.course_title, da.course_run_id, da.created_at AS started_at, da.application_status,
         NULLIF(TRIM(da.enrolment_id), '') AS enrolment_id, NULLIF(TRIM(da.grant_id), '') AS grant_id, da.auto_enrol_status::text AS state, da.auto_enrol_error AS error,
         da.calendar_added, da.skillsfuture_subsidy, da.skillsfuture_credit, NULLIF(TRIM(da.skillsfuture_credit_claim_id), '') AS claim_id,
         NULLIF(TRIM(da.invoice_id), '') AS invoice_id, da.invoice_doc_number, NULLIF(TRIM(da.grant_invoice_id), '') AS grant_invoice_id, NULLIF(TRIM(da.sfc_invoice_id), '') AS sfc_invoice_id,
         cr.id AS class_uuid, cr.created_at AS class_at, cr.class_status::text AS class_status, cr.is_deleted, NULLIF(TRIM(cr.virtual_meeting_link), '') AS meet,
         COALESCE(cr.end_date, cr.start_date)::date < (NOW() AT TIME ZONE 'Asia/Singapore')::date AS class_over,
         cr.start_date::date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + 7 AS class_soon,
         tr.names AS trainers, tr.assigned_at, co.cohost_at, co.cohost_message, rec.created_at AS enrolled_at, lm.sent_at AS invoice_sent_at, src.source_modified_on AS source_changed_at,
         da.trainee_email, tk.off AS taken_off
    FROM da_application da
    LEFT JOIN da_application_source_sync src ON src.application_id = da.application_id
    LEFT JOIN LATERAL (SELECT * FROM course_run x WHERE x.course_run_id = da.course_run_id ORDER BY x.is_deleted NULLS FIRST LIMIT 1) cr ON TRUE
    LEFT JOIN LATERAL (SELECT BOOL_OR(LOWER(TRIM(e.enrolment_status)) IN ('admin removed', 'withdrawn')) AS off FROM enrollment e
                         WHERE e.course_run_id = cr.id AND LOWER(TRIM(e.email)) = LOWER(TRIM(da.trainee_email))) tk ON TRUE
    LEFT JOIN LATERAL (SELECT string_agg(COALESCE(t.trainer_name, t.trainer_email), ', ') AS names, MAX(t.assigned_at) AS assigned_at FROM course_run_trainer t WHERE t.course_run_id = cr.id) tr ON TRUE
    LEFT JOIN LATERAL (SELECT MAX(s.cohost_at) FILTER (WHERE s.cohost_status IN ('added', 'cohost')) AS cohost_at, MAX(s.cohost_message) AS cohost_message FROM class_trainer_setup s WHERE s.course_run_uuid = cr.id) co ON TRUE
    LEFT JOIN LATERAL (SELECT r.created_at FROM ssg_enrolment_record r WHERE r.enrolment_reference = NULLIF(TRIM(da.enrolment_id), '') LIMIT 1) rec ON TRUE
    LEFT JOIN LATERAL (SELECT MAX(l.sent_at) AS sent_at FROM da_invoice_email_log l WHERE l.application_id = da.application_id AND l.kind = 'learner') lm ON TRUE
   WHERE da.created_at > NOW() - INTERVAL '60 days'
   ORDER BY da.created_at DESC LIMIT ${LIMIT}`;

async function daApplications(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(DA_SQL);
  return rows.map((r: Row) => {
    const subtitle = join(r.trainee_name, r.course_run_id && `Run ${r.course_run_id}`, r.course_title);
    if (/cancel|withdraw|reject/i.test(text(r.application_status))) {
      return item(r, 'Direct Application', r.application_id, subtitle, [{ name: 'Application saved', done: r.started_at },
        { name: 'Cancelled', done: r.source_changed_at || true, detail: `Application status: ${text(r.application_status)}` }]);   // TPGateway's own time of the change
    }
    const enrolled = /^ENR-/i.test(text(r.enrolment_id));
    const live = r.class_uuid && !r.is_deleted && r.class_status !== 'Cancelled';
    const over = r.class_over ? 'The class is over' : '';
    const sfc = Number(r.skillsfuture_credit) > 0;
    const refused = !enrolled && r.state === 'failed' ? text(r.error) || 'TPGateway refused the enrolment' : '';
    // A class check is a failure only from 7 days before the class, as in the alerts (directApplicationEscalationRule.ts).
    // A class cancelled or deleted in the TMS needs no trainer, co-host or Meet: those steps are skipped, not red.
    const cancelledHere = !!r.class_uuid && !live ? 'The class is cancelled' : '';
    const due = (why: string) => (r.class_soon && !over && !cancelledHere ? why : '');
    return item(r, 'Direct Application', r.application_id, subtitle, [
      { name: 'Application saved', done: r.started_at },
      { name: 'Learner details complete', done: enrolled || r.state !== 'pending_identity', failed: r.state === 'pending_identity' && !enrolled ? text(r.error) || 'Learner details missing' : '' },
      { name: 'Enrolled on TPGateway', done: enrolled && (r.enrolled_at || true), failed: refused, detail: r.enrolment_id },
      { name: 'SSG grant', done: r.grant_id, skipped: Number(r.skillsfuture_subsidy) > 0 ? '' : 'No subsidy on this application', detail: r.grant_id || 'Not issued by SSG yet' },
      { name: 'On the Admin Calendar', done: live && true, failed: !r.class_uuid ? 'The class is not in the TMS' : live ? '' : over ? '' : 'The class is cancelled or deleted in the TMS', skipped: over, detail: r.course_run_id && `Run ${r.course_run_id}` },
      // Waiting states are not failures: no class in the TMS yet, or staff took the learner off the class.
      { name: 'On Google Calendar', done: r.calendar_added === true,
        failed: over ? '' : !text(r.trainee_email) ? 'No email on the application: the learner cannot be put on the class\'s Google Calendar event'
          : r.calendar_added !== true && live && r.state !== 'pending' && !r.taken_off ? 'The learner is not on the class\'s Google Calendar event yet' : '',
        skipped: over || (r.taken_off ? 'Taken off the class by staff: not on the event' : !r.class_uuid ? 'Waiting: the class is not in the TMS yet' : '') },
      { name: 'Trainer', done: r.trainers && (r.assigned_at || true), failed: r.trainers ? '' : due('No trainer, and the class starts within 7 days'), skipped: over || cancelledHere, detail: r.trainers || 'Approved trainers are being invited' },
      { name: 'Google Meet', done: r.meet && true, failed: r.meet ? '' : due('No Google Meet link, and the class starts within 7 days'), skipped: over || cancelledHere },
      { name: 'SkillsFuture Credit', done: r.claim_id, skipped: sfc ? '' : 'Not used', detail: r.claim_id ? `Claim ID ${r.claim_id}` : 'Waiting for the learner\'s claim ID' },
      { name: 'Trainer is co-host', done: r.cohost_at, failed: !r.cohost_at && r.trainers ? due(text(r.cohost_message) || 'The trainer is not co-host yet') : '', skipped: over || cancelledHere },
      { name: 'Invoices made', done: r.invoice_id && true, failed: enrolled && r.state === 'failed' ? text(r.error) : '',
        detail: r.invoice_id ? join(`Net fee ${text(r.invoice_doc_number) || r.invoice_id}`, r.grant_invoice_id && 'grant', r.sfc_invoice_id && 'SkillsFuture Credit') : '' },
      { name: 'Net fee invoice emailed', done: r.invoice_sent_at, skipped: !r.invoice_sent_at && over },
    ], latest(r.invoice_sent_at, r.cohost_at, r.assigned_at));
  });
}

/* ---------- Website orders and forms ---------- */

/** Enrolled over two weeks ago: a step still open was done outside the flow, or before the flow had it, and is not in progress. */
const oldEnrolment = (at: unknown): boolean => !!at && Date.now() - new Date(at as string).getTime() > 14 * 86_400_000;

const orders = (kind?: 'personal' | 'company') => async (): Promise<WorkflowExecution[]> => {
  const { rows } = await pool.query(`
    SELECT o.id::text, 'order:' || o.id::text AS stop_key, o.order_number, o.source, o.buyer_name, o.course_title, o.external_run_id, o.state, o.last_error, o.sponsorship, o.form_kind, o.created_at AS started_at, o.updated_at,
           o.course_run_uuid, o.form_email_sent_at, o.form_submitted_at, o.enrolled_at, o.cancelled_at, o.calendar_result, o.storefront_enrolled_at, o.storefront_enrolled_result,
           CASE WHEN o.form_kind = 'company' AND cr.id IS NOT NULL THEN ${companyOrderOnAdminCalendarSql('o')} ELSE FALSE END AS company_class_visible,
           EXISTS (SELECT 1 FROM company_application ca WHERE ca.order_intake_id = o.id AND ca.ca_cancelled_at IS NULL
                   AND ca.auto_enrol_status = $2 AND NULLIF(TRIM(ca.enrolment_id), '') IS NULL) AS company_verifying,
           q.invoiced_at AS personal_invoiced, q.invoice_doc_number AS personal_invoice, q.invoice_error,
           (SELECT MAX(ca.invoice_doc_number) FROM company_application ca WHERE ca.order_intake_id = o.id) AS company_invoice
      FROM order_intake o
      LEFT JOIN course_run cr ON cr.id = o.course_run_uuid
      LEFT JOIN LATERAL (SELECT MAX(x.invoiced_at) AS invoiced_at, MAX(x.invoice_doc_number) AS invoice_doc_number, MAX(x.invoice_error) FILTER (WHERE x.invoice_doc_number IS NULL) AS invoice_error
                           FROM enrolment_detail_request x WHERE x.order_intake_id = o.id) q ON TRUE
     WHERE o.historical_calendar_only IS NOT TRUE AND o.state <> 'skipped'
       AND ($1::text IS NULL OR ($1 = 'company') = (o.sponsorship = 'company' OR o.form_kind = 'company'))
     ORDER BY o.created_at DESC LIMIT ${LIMIT}`, [kind ?? null, COMPANY_TPG_VERIFICATION_PENDING]);
  return rows.map((r: Row) => {
    const company = r.sponsorship === 'company' || r.form_kind === 'company';
    const title = r.order_number ? (/^form/i.test(r.order_number) ? r.order_number : `Order ${r.order_number}`) : 'Order';
    const trigger = r.source === 'swda-form' ? 'Website form' : 'Website order';
    const subtitle = join(company ? 'Company' : 'Personal', r.buyer_name, r.external_run_id && `Run ${r.external_run_id}`, r.course_title);
    if (r.state === 'cancelled') return item(r, trigger, title, subtitle, [{ name: 'Order received', done: r.started_at }, { name: 'Order cancelled', done: r.cancelled_at || true }], r.cancelled_at);
    const why = r.state === 'review' ? text(r.last_error) || 'Needs attention' : '';
    const enrolled = !!r.enrolled_at || r.state === 'enrolled';
    // A stopped order fails at the first step it has not finished.
    const facts: StepFact[] = [
      { name: 'Order received', done: r.started_at },
      { name: 'Class found or created', done: r.course_run_uuid && true, detail: r.external_run_id && `Run ${r.external_run_id}` },
      { name: company ? 'Company form' : 'Personal form', done: r.form_submitted_at || (enrolled && true), detail: r.form_submitted_at ? 'Submitted' : enrolled ? 'Not needed: the order had every detail' : r.form_email_sent_at ? 'Emailed, not submitted yet' : '' },
      { name: 'Enrolled on TPGateway', done: enrolled && (r.enrolled_at || true), detail: r.company_verifying ? 'Waiting for TPGateway to confirm the enrolment' : '' },
      { name: 'On the class and the calendars', done: enrolled && (company
        ? r.company_class_visible && ['verified', 'admin_saved'].includes(r.calendar_result?.status) && r.calendar_result?.runUuid === r.course_run_uuid
        : (r.course_run_uuid || r.calendar_result) && true), detail: company && enrolled ? r.calendar_result?.reason : '' },
      { name: 'Invoice', done: r.company_invoice || r.personal_invoice ? r.personal_invoiced || true : null, failed: text(r.invoice_error), skipped: oldEnrolment(r.enrolled_at) && 'No invoice recorded by this flow', detail: r.company_invoice || r.personal_invoice },
      { name: 'Website order set to Enrolled', done: r.storefront_enrolled_at, skipped: r.source === 'swda-form' ? 'A form, not an order' : oldEnrolment(r.enrolled_at) && 'Not reported by this flow' },
    ];
    const stop = why ? facts.find((f) => !f.done && !f.skipped) : undefined;
    if (stop) stop.failed = why; else if (why) facts.push({ name: 'Needs attention', failed: why });
    return item(r, trigger, title, subtitle, facts, latest(r.storefront_enrolled_at, r.personal_invoiced, r.enrolled_at));
  });
};

/** A form of a website order stops with its order. */
const FORM_STOP_KEY_SQL = `COALESCE('order:' || q.order_intake_id::text, 'form:' || q.id::text)`;

async function personalForms(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT q.id::text, ${FORM_STOP_KEY_SQL} AS stop_key, q.trainee_name, q.submitted_at AS started_at, q.status, q.last_error, q.enrolment_ref, q.processed_at, q.uses_sfc, q.sfc_claim_id, q.sfc_claim_status, q.proforma_id,
           q.invoice_doc_number, q.invoiced_at, q.invoice_error, cr.course_run_id, c.title AS course, p.created_at AS proforma_at, (o.source = 'swda-form') AS website, o.order_number
      FROM enrolment_detail_request q LEFT JOIN course_run cr ON cr.id = q.course_run_uuid LEFT JOIN course c ON c.id = cr.course_id
      LEFT JOIN proforma_invoice p ON p.id = q.proforma_id LEFT JOIN order_intake o ON o.id = q.order_intake_id
     ORDER BY q.submitted_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, r.website ? 'Website form' : r.order_number ? 'Website order' : 'TMS form', r.trainee_name || 'SWDA Personal Form',
    join(r.order_number, r.course_run_id && `Run ${r.course_run_id}`, r.course), [
      { name: 'Form submitted', done: r.started_at },
      { name: 'Proforma for SkillsFuture Credit', done: r.proforma_at, skipped: r.uses_sfc ? '' : 'SkillsFuture Credit not used' },
      { name: 'Claim ID', done: r.sfc_claim_id && true, skipped: r.uses_sfc ? '' : 'SkillsFuture Credit not used', detail: join(r.sfc_claim_id, r.sfc_claim_status) || 'Waiting for the claim ID' },
      { name: 'Enrolled on TPGateway', done: r.enrolment_ref && (r.processed_at || true), failed: r.status === 'failed' ? text(r.last_error) || 'Not enrolled' : '', skipped: r.status === 'dismissed' ? 'Dismissed by staff' : '', detail: r.enrolment_ref },
      { name: 'Invoice', done: r.invoiced_at || (r.invoice_doc_number && true), failed: r.invoice_doc_number ? '' : text(r.invoice_error), skipped: r.status === 'dismissed' || !r.order_number ? 'Not billed by this form' : oldEnrolment(r.processed_at) && 'No invoice recorded by this flow', detail: r.invoice_doc_number },
    ], latest(r.invoiced_at, r.processed_at)));
}

async function companyForms(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT s.id::text, 'order:' || s.order_intake_id::text AS stop_key, s.company_name, s.learner_count, s.submitted_at AS started_at, s.drive_folder_link, s.staff_email_sent_at, s.staff_email_status, s.held_form IS NOT NULL AS held, s.document_check->>'summary' AS check_summary, (s.document_check->>'documents')::int AS check_documents, o.order_number, o.external_run_id, o.course_title, o.source,
           a.total, a.enrolled, a.failed, a.why, a.invoice, a.invoiced_at
      FROM order_intake_company_submission s LEFT JOIN order_intake o ON o.id = s.order_intake_id
      LEFT JOIN LATERAL (SELECT COUNT(*)::int AS total, COUNT(NULLIF(TRIM(ca.enrolment_id), ''))::int AS enrolled, COUNT(*) FILTER (WHERE ca.auto_enrol_status = 'failed')::int AS failed,
                                MAX(ca.auto_enrol_error) AS why, MAX(ca.invoice_doc_number) AS invoice, MAX(ca.invoice_sent_at) AS invoiced_at
                           FROM company_application ca WHERE ca.id = ANY(s.application_ids::uuid[])) a ON TRUE
     ORDER BY s.submitted_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, r.source === 'swda-form' ? 'Website form' : 'Company form', r.company_name || 'SWDA Company Form',
    join(r.order_number, `${r.learner_count ?? r.total ?? 0} learner(s)`, r.external_run_id && `Run ${r.external_run_id}`, r.course_title), [
      { name: 'Form submitted', done: r.started_at },
      { name: 'Documents saved to Google Drive', done: r.drive_folder_link && true },
      // Documents that came later were checked by staff: the learners are enrolled.
      { name: 'Supporting documents checked', done: r.check_documents > 0 || (r.total > 0 && r.enrolled === r.total), detail: text(r.check_summary) },
      { name: 'Emailed to Finance and Operations', done: r.staff_email_sent_at, failed: !r.staff_email_sent_at && /fail|error/i.test(text(r.staff_email_status)) ? r.staff_email_status : '' },
      { name: 'Learners enrolled on TPGateway', done: r.total > 0 && r.enrolled === r.total, failed: r.failed ? text(r.why) || `${r.failed} learner(s) failed` : '',
        detail: r.held ? 'Waiting for the class: the form is kept and runs when the class is in the LMS' : `${r.enrolled ?? 0} of ${r.total ?? 0}` },
      { name: 'Company invoice', done: r.invoice && true, detail: r.invoice },
      { name: 'Invoice emailed', done: r.invoiced_at },
    ], r.invoiced_at));
}

/** What follows a withdrawal: each item cancelled with its number, then the learner's email. */
function withdrawalFollowUpSteps(r: Row): StepFact[] {
  const steps: CancelStep[] = Array.isArray(r.follow_up_steps) ? r.follow_up_steps : [];
  const gaveUp = !r.learner_emailed_at && Number(r.follow_up_tries) >= FOLLOW_UP_MAX_TRIES ? text(r.follow_up_error) || 'Not finished' : '';
  return [
    ...(r.follow_up_cleaned_at ? steps.filter((s) => s.key !== 'class').map((s) => ({
      name: join(s.label, s.ref), done: s.result === 'done' && r.follow_up_cleaned_at, skipped: s.result === 'none' && s.detail, failed: s.result === 'check' && s.detail, detail: s.detail,
    })) : [{ name: 'Claim, grant and invoices cancelled', done: false, failed: gaveUp, detail: text(r.follow_up_error) }]),
    { name: 'Learner emailed', done: r.learner_emailed_at, failed: r.follow_up_cleaned_at ? gaveUp : '',
      detail: r.learner_emailed_at ? join(`To ${text(r.learner_email_to)}`, r.learner_email_cc && `Cc ${text(r.learner_email_cc)}`) : text(r.follow_up_error) },
  ];
}

async function classChanges(kind: 'reschedule' | 'withdrawal'): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT id::text, 'change:' || id::text AS stop_key, learner_name, course_title, current_run_id, target_run_id, original_date, requested_date, status, result_note, received_at AS started_at, updated_at,
      follow_up IS NOT NULL AS follows, follow_up_steps, follow_up_cleaned_at, follow_up_tries, follow_up_error, learner_email_to, learner_email_cc, learner_emailed_at
    FROM storefront_class_change WHERE kind = $1 ORDER BY received_at DESC LIMIT ${LIMIT}`, [kind]);
  return rows.map((r: Row) => {
    const failed = /fail|not|error|reject/i.test(text(r.status)) ? text(r.result_note) || text(r.status) : '';
    return item(r, 'Website form', r.learner_name || (kind === 'reschedule' ? 'Reschedule request' : 'Withdrawal'), join(r.course_title, r.current_run_id && `Run ${r.current_run_id}`), [
      { name: 'Request received', done: r.started_at },
      ...(kind === 'reschedule' ? [{ name: 'Moved to the new class', done: r.status === 'completed' && r.updated_at, failed,
        detail: text(r.result_note) || join(r.target_run_id && `To run ${r.target_run_id}`, r.requested_date) }]
        : [{ name: 'Taken off the class', done: r.status === 'completed' && (r.follow_up_cleaned_at || r.updated_at), failed, detail: r.result_note }, ...(r.follows ? withdrawalFollowUpSteps(r) : [])]),
    ], r.updated_at);
  });
}

/** Enrollment Cancellation: one execution per learner; a step left for staff is the step with the issue. */
async function enrolmentCancellations(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT id::text AS id, learner_name, enrolment_ref, course_title, course_run_id, source, cancelled_by, steps, email_to, email_cc,
           email_sent_at, email_error, started_at, finished_at, started_at < NOW() - INTERVAL '60 minutes' AS overdue
      FROM enrolment_cancellation ORDER BY started_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const steps: CancelStep[] = Array.isArray(r.steps) ? r.steps : [];
    const cutOff = !r.finished_at && r.overdue && 'The cancellation did not finish. Check the learner\'s invoices, claim and grant by hand.';
    return item(r, `${r.source}, by ${text(r.cancelled_by) || 'staff'}`, r.learner_name || 'Learner', join(r.enrolment_ref, r.course_title, r.course_run_id && `Run ${r.course_run_id}`), [
      ...steps.map((s) => ({
        name: join(s.label, s.ref), done: s.result === 'done', detail: s.detail,
        failed: s.result === 'check' && s.detail, skipped: s.result === 'none' && s.detail,
      })),
      { name: 'Finance emailed, Operations copied', done: r.email_sent_at, failed: text(r.email_error) || cutOff,
        detail: join(r.email_to && `To ${r.email_to}`, r.email_cc && `Cc ${r.email_cc}`) },
    ], r.finished_at);
  });
}

/** Learner Cancellation: one execution per learner. What was cancelled before the workflow watched is not listed. */
async function learnerCancellations(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT id::text AS id, 'notice:' || id::text AS stop_key, course_run_id, course_title, learner_name, enrolment_ref, cause, cancelled_in, status, reason, steps,
           new_dates, course_link, email_to, email_cc, email_sent_at, created_at AS started_at, finished_at
      FROM learner_cancellation WHERE status <> 'baseline' ORDER BY created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const steps: CancelStep[] = Array.isArray(r.steps) ? r.steps : [];
    const dates: string[] = Array.isArray(r.new_dates) ? r.new_dates : [];
    const skipped = r.status === 'skipped' ? text(r.reason) || 'Not needed' : '';
    const stuck = ['held', 'failed'].includes(r.status) ? text(r.reason) || 'Not sent' : '';
    const noDates = stuck && (!dates.length || !r.course_link) && steps.length > 0;
    return item(r, `${r.cause === 'class' ? 'Class' : 'Enrolment'} cancelled ${r.cancelled_in === 'TMS' ? 'in the TMS' : 'on TPGateway'}`, r.learner_name || 'Learner',
      join(r.enrolment_ref, r.course_title, r.course_run_id && `Run ${r.course_run_id}`), [
        { name: 'Cancellation found', done: r.started_at },
        ...(steps.length ? steps.map((s) => ({ name: join(s.label, s.ref), done: s.result === 'done', detail: s.detail, failed: s.result === 'check' && s.detail, skipped: s.result === 'none' && s.detail }))
          : [{ name: 'Calendars, claim and invoices', skipped, detail: text(r.reason) || 'Starts 15 minutes after the cancellation is found' }]),
        { name: 'Other dates and course link', done: dates.length > 0 && !!r.course_link, skipped, failed: noDates && stuck, detail: join(...dates) },
        { name: 'Learner emailed', done: r.email_sent_at, skipped, failed: !noDates && stuck, detail: join(r.email_to && `To ${r.email_to}`, r.email_cc && `Cc ${r.email_cc}`) },
      ], r.finished_at);
  });
}

async function enhancedSfec(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT 's' || s.id::text AS id, 'order:' || s.order_intake_id::text AS stop_key, s.company_name, s.submitted_at AS started_at, s.sfec_guide_sent_at, s.sfec_claim_id AS claim_id, s.sfec_claim_at AS claim_at, k.sfec_invoice_doc_number, k.sfec_invoice_at, k.company_emailed_at, k.finance_emailed_at
      FROM order_intake_company_submission s LEFT JOIN sfec_claim k ON k.claim_id = s.sfec_claim_id WHERE s.plans_sfec
    UNION ALL
    SELECT 'c' || k.id::text, NULL, k.employer_name, k.created_at, NULL, k.claim_id, k.created_at, k.sfec_invoice_doc_number, k.sfec_invoice_at, k.company_emailed_at, k.finance_emailed_at
      FROM sfec_claim k WHERE NOT EXISTS (SELECT 1 FROM order_intake_company_submission s WHERE s.sfec_claim_id = k.claim_id)
     ORDER BY started_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, r.id.startsWith('s') ? 'Company form' : 'Finance', r.company_name || r.claim_id, text(r.claim_id), [
    { name: 'Company uses Enhanced SFEC', done: r.started_at },
    { name: 'How-to-claim guide emailed', done: r.sfec_guide_sent_at, skipped: r.id.startsWith('c') ? 'Claim entered by Finance' : '' },
    { name: 'Claim recorded', done: r.claim_at, detail: r.claim_id || 'Waiting for the company\'s claim' },
    { name: 'Enhanced SFEC invoice', done: r.sfec_invoice_at, detail: r.sfec_invoice_doc_number },
    { name: 'Invoices emailed', done: r.company_emailed_at || r.finance_emailed_at },
  ], latest(r.company_emailed_at, r.finance_emailed_at)));
}

/* ---------- Reusable subflows ---------- */

async function tpgEnrolments(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT * FROM (
      SELECT 'da' || da.id::text AS id, 'da:' || da.id::text AS stop_key, 'Direct Application' AS trigger, da.trainee_name AS name, da.application_id AS ref, da.course_run_id AS run, da.created_at AS started_at, da.enrolment_id, da.grant_id,
             CASE WHEN da.auto_enrol_status = 'failed' AND COALESCE(da.enrolment_id, '') NOT ILIKE 'ENR-%' THEN COALESCE(da.auto_enrol_error, 'Refused') END AS failed, (LOWER(COALESCE(da.application_status, '')) LIKE '%cancel%') AS cancelled
        FROM da_application da WHERE da.created_at > NOW() - INTERVAL '60 days'
      UNION ALL
      SELECT 'pf' || q.id::text, ${FORM_STOP_KEY_SQL}, 'Personal form', q.trainee_name, NULL, cr.course_run_id::text, q.submitted_at, q.enrolment_ref, NULL, CASE WHEN q.status = 'failed' THEN COALESCE(q.last_error, 'Refused') END, q.status = 'dismissed'
        FROM enrolment_detail_request q LEFT JOIN course_run cr ON cr.id = q.course_run_uuid
      UNION ALL
      SELECT 'ca' || ca.id::text, ${companyStopKeySql('ca')}, 'Company application', ca.trainee_full_name, ca.employer_org_name, ca.course_run_id, ca.created_at, ca.enrolment_id, ca.grant_id,
             CASE WHEN ca.auto_enrol_status = 'failed' AND NULLIF(TRIM(ca.enrolment_id), '') IS NULL THEN COALESCE(ca.auto_enrol_error, 'Refused') END, ca.ca_cancelled_at IS NOT NULL
        FROM company_application ca WHERE ca.created_at > NOW() - INTERVAL '60 days'
    ) x ORDER BY started_at DESC LIMIT ${LIMIT}`);
  const refs = rows.map((r: Row) => text(r.enrolment_id)).filter(Boolean);
  const [records, grants] = await Promise.all([
    pool.query(`SELECT enrolment_reference AS ref, MIN(created_at) AS at FROM ssg_enrolment_record WHERE enrolment_reference = ANY($1) GROUP BY 1`, [refs]),
    pool.query(`SELECT enrollment_id AS ref, string_agg(DISTINCT grant_id, ', ') AS ids, MIN(imported_at) AS at FROM ssg_grants WHERE enrollment_id = ANY($1) GROUP BY 1`, [refs]),
  ]);
  const by = (list: Row[]) => new Map(list.map((g) => [g.ref, g]));
  const rec = by(records.rows); const gr = by(grants.rows);
  return rows.map((r: Row) => {
    const ref = text(r.enrolment_id); const g = gr.get(ref); const grant = g?.ids || text(r.grant_id);
    if (r.cancelled && !ref) return item(r, r.trigger, r.name || r.ref, join(r.ref, r.run && `Run ${r.run}`), [{ name: 'Sent for enrolment', done: r.started_at }, { name: 'Enrolled on TPGateway', skipped: 'Cancelled before it was enrolled' }]);
    return item(r, r.trigger, r.name || r.ref, join(r.ref, r.run && `Run ${r.run}`), [
      { name: 'Sent for enrolment', done: r.started_at },
      { name: 'Enrolled on TPGateway', done: ref && (rec.get(ref)?.at || true), failed: ref ? '' : text(r.failed), detail: ref },
      { name: 'SSG grant', done: grant && (g?.at || true), skipped: r.cancelled ? 'Cancelled' : '', detail: grant || 'Not issued by SSG yet' },
    ], g?.at);
  });
}

async function classCreations(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    WITH recent AS (SELECT e.course_run_id, MIN(e.created_at) AS started_at, MAX(e.created_at) AS finished_at, COUNT(*) FILTER (WHERE e.manually_deleted_at IS NULL)::int AS days
                      FROM course_run_calendar_event e GROUP BY 1 ORDER BY 2 DESC LIMIT ${LIMIT})
    SELECT r.course_run_id::text AS id, r.started_at, r.finished_at, r.days, cr.course_run_id AS run, cr.created_at AS class_at, cr.class_status::text AS class_status, cr.is_deleted,
           NULLIF(TRIM(cr.virtual_meeting_link), '') AS meet, c.title, (SELECT COUNT(DISTINCT s.start_date)::int FROM course_session s WHERE s.course_run_id = cr.id AND s.deleted IS NOT TRUE) AS sessions,
           COALESCE(cr.end_date, cr.start_date)::date < (NOW() AT TIME ZONE 'Asia/Singapore')::date AS over
      FROM recent r JOIN course_run cr ON cr.id = r.course_run_id LEFT JOIN course c ON c.id = cr.course_id`);
  return rows.map((r: Row) => {
    const gone = r.is_deleted || r.class_status === 'Cancelled' ? 'The class was cancelled later' : r.over ? 'The class is over' : '';
    return item(r, 'Learner on the class', `Run ${r.run}`, text(r.title), [
      { name: 'Class in the TMS', done: r.class_at },
      { name: 'Sessions', done: r.sessions > 0, skipped: gone, detail: r.sessions ? `${r.sessions} class day(s)` : 'No sessions from TPGateway yet' },
      { name: 'Google Calendar event', done: r.days > 0 && r.finished_at, skipped: gone, detail: `${r.days} class day(s)` },
      { name: 'Google Meet', done: r.meet && true, skipped: gone },
    ], r.finished_at);
  });
}

/* ---------- Trainers ---------- */

async function trainerAssignments(): Promise<WorkflowExecution[]> {
  // The database function where the tenant has it, else the same rule in SQL (a tenant without the migration).
  const hasTrainer = await resolveClassHasTrainerSql(pool, 'cr');
  const { rows } = await pool.query(`
    SELECT cr.id::text, 'trainer:' || cr.id::text AS stop_key, to_jsonb(cr)->>'invitation_paused' = 'true' AS paused, cr.course_run_id AS run, c.title, cr.class_status::text AS class_status, cr.is_deleted, ${hasTrainer} AS has_trainer,
           cr.start_date::date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date AS started, i.started_at, i.list, i.last_answer
      FROM (SELECT ti.course_run_id, MIN(COALESCE(ti.sent_at, ti.created_at)) AS started_at, MAX(COALESCE(ti.sent_at, ti.created_at)) AS last_sent, MAX(ti.responded_at) AS last_answer,
                   jsonb_agg(jsonb_build_object('name', COALESCE(ti.trainer_name, ti.trainer_email), 'email', ti.trainer_email, 'status', ti.status::text, 'sent', COALESCE(ti.sent_at, ti.created_at), 'answered', ti.responded_at, 'reminded', to_jsonb(ti)->>'reminder_sent_at', 'stage', to_jsonb(ti)->>'invite_stage')
                             ORDER BY COALESCE(ti.sent_at, ti.created_at)) AS list
              FROM trainer_invitation ti GROUP BY 1 ORDER BY last_sent DESC LIMIT ${LIMIT}) i
      JOIN course_run cr ON cr.id = i.course_run_id LEFT JOIN course c ON c.id = cr.course_id`);
  // Every reminder that went out: the invitation row keeps only its last one.
  const reminders = new Map<string, ReminderEmail[]>();
  const logged = await pool.query(`SELECT course_run_uuid::text AS run, trainer_name AS name, trainer_email AS email, created_at AS at
    FROM auto_send_trainer_invitation_log WHERE status = 'reminder_sent' AND course_run_uuid::text = ANY($1::text[])`, [rows.map((r: Row) => r.id)])
    .catch((e) => { if (e?.code === '42P01') return { rows: [] as Row[] }; throw e; });
  for (const r of logged.rows) reminders.set(r.run, [...(reminders.get(r.run) || []), r as ReminderEmail]);
  return rows.map((r: Row) => {
    const gone = r.is_deleted || r.class_status === 'Cancelled';
    const list: InvitationEmail[] = r.list || [];
    const emails = trainerEmailLog(list, reminders.get(r.id) || []);
    const waiting = list.some((x) => ['pending', 'resent'].includes(x.status));
    // Staff's own switch on the class (Pause invitations) is this workflow's Stop.
    return { paused: r.paused === true, ...item(r, 'Class needs a trainer', `Run ${r.run}`, join(r.title, trainerEmailSummary(emails)), [
      { name: 'Approved trainers ranked', done: r.started_at },
      // One step per email: which trainer, when it was sent, and the answer (user request, 2027-01-01).
      ...emails,
      { name: 'Trainer confirmed on the class', done: r.has_trainer && (r.last_answer || true), skipped: gone ? 'The class was cancelled' : '',
        failed: !r.has_trainer && !gone && (r.started ? 'The class started with no trainer' : !waiting ? 'No invitation is waiting for an answer: assign a trainer, or invite the next one' : ''),
        detail: waiting ? 'After an acceptance' : '' },
    ], r.last_answer) };
  });
}

async function trainerRankings(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT ti.id::text, COALESCE(ti.sent_at, ti.created_at) AS started_at, COALESCE(ti.trainer_name, ti.trainer_email) AS trainer, cr.course_run_id AS run, c.title
    FROM trainer_invitation ti JOIN course_run cr ON cr.id = ti.course_run_id LEFT JOIN course c ON c.id = cr.course_id ORDER BY 2 DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, 'Trainer Assignment Subflow', `Run ${r.run}`, text(r.title), [
    { name: 'Approved trainers ranked', done: r.started_at }, { name: 'Next trainer chosen', done: r.started_at, detail: r.trainer },
  ], r.started_at));
}

/* ---------- Class recordings ---------- */

/**
 * One execution per class since the TMS keeps track (user request, 2026-12-30: "keep track of the step, flag the
 * error in the execution if the step fails"): its Meet room, auto-recording and one step per class day
 * (../google-drive/classRecordingTrackRule.ts). A class still to come is listed only when its room has a problem.
 */
async function classRecordings(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    WITH since AS (SELECT (MIN(first_checked) AT TIME ZONE 'Asia/Singapore')::date AS day FROM class_recording_room),
         files AS (SELECT course_run_id, jsonb_agg(jsonb_build_object('day', to_char(recorded_on, 'YYYY-MM-DD'), 'status', status, 'at', saved_at, 'error', error)) AS list
                     FROM class_recording_file GROUP BY 1)
    SELECT cr.id::text, 'recording:' || cr.id::text AS stop_key, cr.course_run_id AS run, c.title, NULLIF(TRIM(cr.virtual_meeting_link), '') AS meet,
           cr.start_date::timestamp AT TIME ZONE 'Asia/Singapore' AS started_at, to_char(since.day, 'YYYY-MM-DD') AS since,
           to_char(NOW() AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS today, r.ok, r.message, r.on_since, files.list,
           COALESCE((SELECT array_agg(DISTINCT s.day ORDER BY s.day) FROM (SELECT to_char(to_date(regexp_replace(cs.start_date::text, '\\D', '', 'g'), 'YYYYMMDD'), 'YYYY-MM-DD') AS day
                       FROM course_session cs WHERE cs.course_run_id = cr.id AND cs.deleted IS NOT TRUE AND cs.start_date IS NOT NULL) s), ARRAY[to_char(cr.start_date, 'YYYY-MM-DD')]) AS days
      FROM course_run cr CROSS JOIN since JOIN course c ON c.id = cr.course_id
      LEFT JOIN class_recording_room r ON r.course_run_id = cr.id LEFT JOIN files ON files.course_run_id = cr.id
     WHERE cr.is_deleted IS NOT TRUE AND cr.class_status::text NOT IN ('Cancelled', 'Pending') AND ${currentCourseCodeSql('c')} ILIKE 'TGS-%'
       AND (files.list IS NOT NULL OR (COALESCE(cr.end_date, cr.start_date) >= since.day AND ${runHasLearnersSql('cr')}
            AND (cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date OR r.ok IS FALSE)))
     ORDER BY cr.start_date DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, 'Class day', `Class recording: run ${r.run}`, text(r.title), recordingSteps({
    meetLink: r.meet, room: r.ok === null ? null : { ok: r.ok, message: r.message, onSince: r.on_since }, days: r.days, files: r.list || [], trackedFrom: r.since, today: r.today,
  })));
}
const recordingTables = async () => (await import('../google-drive/classRecordingLog')).ensureClassRecordingTables();

/* ---------- After the class ---------- */

async function certificates(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT MIN(l.id)::text AS id, l.course_run_id AS run, MAX(l.course_title) AS title, MIN(l.created_at) AS started_at, MAX(l.updated_at) AS finished_at, COUNT(*) FILTER (WHERE l.status = 'created')::int AS created,
           COUNT(*) FILTER (WHERE l.status = 'error')::int AS errors, MAX(l.error_message) FILTER (WHERE l.status = 'error') AS why,
           string_agg(DISTINCT l.learner_name || ': ' || l.error_message, E'\\n') FILTER (WHERE l.status = 'skipped') AS skipped
      FROM auto_create_certificates_log l WHERE l.created_at > NOW() - INTERVAL '60 days' GROUP BY l.run_id, l.course_run_id ORDER BY 4 DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, 'Class ended', r.run ? `Run ${r.run}` : 'Certificates', text(r.title), [
    { name: 'Attendance checked', done: r.started_at, detail: r.skipped },
    { name: 'Certificates made and emailed', done: r.created > 0 && !r.errors, failed: r.errors ? `${r.errors} failed. ${text(r.why)}` : '', skipped: r.created ? '' : 'No learner was due a certificate', detail: `${r.created} learner(s)` },
  ], r.finished_at));
}

/** A class that ended this long ago with attendance, and nobody signed, is still listed. */
const UNSIGNED_CLASS_DAYS = 90;

/**
 * One execution per class: who signed the Assessment Summary Records, the last-day reminder, PDFs made, emailed
 * (rule: asrExecutionRule.ts; user requests, 2026-12-30 and 2027-01-01). Two ways onto the list: a signed record,
 * or a funded class that ended, or was reminded, with learners who attended and no signature at all.
 */
async function summaryRecords(): Promise<WorkflowExecution[]> {
  await (await import('../assessment/summaryRecordBundle')).ensureSummaryBundleTable();
  const { loadAsrLearners } = await import('../assessment/asrSignatures');
  const today = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
  const stale = '(a.file_id IS NULL OR a.generated_at IS NULL OR a.generated_at < GREATEST(a.learner_signed_at, a.trainer_signed_at))';
  const hasLog = (await pool.query(`SELECT to_regclass('public.da_escalation_log') AS t`)).rows[0]?.t;
  const reminded = hasLog ? `(SELECT MAX(l.sent_at) FROM da_escalation_log l WHERE l.issue_key = 'asr_unsigned:' || cr.id::text)` : 'NULL::timestamptz';
  const { rows } = await queryWithoutJit(pool, `
    WITH signed AS (
      SELECT a.course_run_id, COUNT(*)::int AS records, COUNT(a.learner_signed_at)::int AS learner_signed, COUNT(a.trainer_signed_at)::int AS trainer_signed,
             MIN(LEAST(a.learner_signed_at, a.trainer_signed_at)) AS first_signed_at, MAX(GREATEST(a.learner_signed_at, a.trainer_signed_at)) AS last_signed_at,
             COUNT(*) FILTER (WHERE ${stale})::int AS missing, string_agg(COALESCE(u.full_name, a.learner_name), ', ') FILTER (WHERE ${stale}) AS missing_names,
             string_agg(DISTINCT to_jsonb(a)->>'generation_error', '; ') FILTER (WHERE ${stale}) AS errors, MAX(a.generated_at) AS last_made_at
        FROM assessment_summary_record a LEFT JOIN app_user u ON u.id = a.learner_user_id
       WHERE a.learner_signed_at IS NOT NULL OR a.trainer_signed_at IS NOT NULL
       GROUP BY a.course_run_id
    ), classes AS (
      SELECT cr.id, cr.course_run_id, cr.course_id, cr.end_date, ${reminded} AS reminded_at,
             (SELECT MAX(cs.end_time) FROM course_session cs WHERE cs.course_run_id = cr.id AND cs.deleted IS NOT TRUE
                 AND regexp_replace(cs.start_date, '\\D', '', 'g') LIKE to_char(cr.end_date, 'YYYYMMDD') || '%') AS last_end
        FROM course_run cr JOIN course c ON c.id = cr.course_id
       WHERE cr.is_deleted IS NOT TRUE
         AND (EXISTS (SELECT 1 FROM signed s WHERE s.course_run_id = cr.id)
              OR (cr.end_date BETWEEN ${today} - ${UNSIGNED_CLASS_DAYS} AND ${today}
                  AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
                  AND COALESCE(NULLIF(c.new_course_code, ''), c.course_code) LIKE 'TGS-%'
                  AND EXISTS (SELECT 1 FROM course_session cs JOIN course_attendance ca ON ca.session_id = cs.id
                               WHERE cs.course_run_id = cr.id AND cs.deleted IS NOT TRUE AND ca.is_present)))
    )
    SELECT 'asr:' || k.id::text AS id, k.id::text AS run_uuid, k.course_run_id AS run, c.title, c.assessment_summary_record_url AS template,
           COALESCE(s.records, 0) AS records, COALESCE(s.learner_signed, 0) AS learner_signed, COALESCE(s.trainer_signed, 0) AS trainer_signed,
           s.last_signed_at, COALESCE(s.missing, 0) AS missing, s.missing_names, s.errors, s.last_made_at, k.reminded_at,
           COALESCE(s.first_signed_at, k.reminded_at,
             CASE WHEN k.last_end ~ '^\\d{1,2}:\\d{2}' THEN (k.end_date::text || ' ' || substring(k.last_end from '^\\d{1,2}:\\d{2}'))::timestamp AT TIME ZONE 'Asia/Singapore' END) AS started_at,
           k.end_date < ${today} AS ended,
           (k.end_date < ${today} OR (k.end_date = ${today} AND EXTRACT(HOUR FROM NOW() AT TIME ZONE 'Asia/Singapore') >= 20)) AS email_due_passed,
           ${lateSignedAsrSql('k')} AS late_email_due,
           b.emailed_at, b.email_error
      FROM classes k JOIN course c ON c.id = k.course_id
      LEFT JOIN signed s ON s.course_run_id = k.id
      LEFT JOIN assessment_summary_record_bundle b ON b.course_run_id = k.id
     WHERE s.records > 0 OR k.end_date < ${today} OR k.reminded_at IS NOT NULL
     ORDER BY started_at DESC NULLS LAST LIMIT ${LIMIT}`);
  const learners = await loadAsrLearners(rows.map((r: Row) => r.run_uuid));
  return rows.map((r: Row) => ({ ...r, learners: learners.get(r.run_uuid) ?? [] } as Row))
    // Attendance only by people who are no longer members of the class: nobody to sign.
    .filter((r) => r.records > 0 || r.learners.length)
    .map((r) => item(r, r.records ? 'First signature on a record' : 'Class ended with no signature', `Assessment Summary Records: run ${r.run}`, text(r.title),
      asrClassFacts(r as unknown as AsrClassRow), latest(r.last_made_at, r.emailed_at, r.reminded_at)));
}

/** Certificate Request: the steps of its chart (CERTIFICATE_REQUEST_PHASES); the step with the issue is where it stopped.
 *  The subtitle starts with the website's own reference (CERT-<id>): the storefront's page lists a request once by it. */
async function certificateRequests(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT r.id::text, 'cert:' || r.id::text AS stop_key, r.source_id, r.learner_name, r.course_code, r.course_title, r.course_run_id, r.state, r.step, r.reason,
      r.matched_by, r.matched_at, r.certificate_sent_at, r.alerted_at, r.created_at AS started_at, r.updated_at
    FROM certificate_request r ORDER BY r.created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const sent = r.state === 'sent' && (r.certificate_sent_at || true);
    const at = (step: string) => (r.state === 'review' && r.step === step ? join(r.reason, r.alerted_at && 'Operations team emailed') : '');
    const past = (...steps: string[]) => sent || steps.includes(text(r.step));
    return item(r, 'Website form', r.learner_name || 'Certificate request', join(r.source_id && `CERT-${r.source_id}`, r.course_code, r.course_run_id && `Run ${r.course_run_id}`, r.course_title), [
      { name: 'Request received', done: r.started_at },
      { name: 'Learner and class found', done: r.matched_at || sent, failed: at('match'), detail: r.matched_by && `Matched by ${r.matched_by}` },
      { name: 'Class ended and attendance met', done: past('certificate', 'email') && true, failed: at('eligibility'), detail: r.state === 'waiting' && `${text(r.reason)} Tried again every evening.` },
      { name: 'Certificate made', done: past('email') && true, failed: at('certificate') },
      { name: 'Emailed to the registered email', done: sent, failed: at('email'), detail: sent && r.reason },
    ], latest(r.certificate_sent_at, r.updated_at));
  });
}

/* ---------- Finance ---------- */

async function proformas(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT p.id::text, p.proforma_no, p.learner_name, p.course_title, p.course_run_id, p.created_at AS started_at, p.qbo_estimate_id, p.qbo_synced_at, p.pdf IS NOT NULL AS has_pdf
    FROM proforma_invoice p ORDER BY p.created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, 'SkillsFuture Credit = Yes', r.proforma_no || 'Proforma', join(r.learner_name, r.course_run_id && `Run ${r.course_run_id}`, r.course_title), [
    { name: 'Fee worked out', done: r.started_at }, { name: 'QuickBooks Estimate', done: r.qbo_estimate_id && (r.qbo_synced_at || true), detail: r.qbo_estimate_id && `Estimate ${r.qbo_estimate_id}` }, { name: 'PDF ready', done: r.has_pdf },
  ], r.qbo_synced_at));
}

/** Receipt Agentic Flow: one execution per payment on a learner's invoice (lib/finance/paymentReceipts.ts). */
async function receipts(): Promise<WorkflowExecution[]> {
  await (await import('../finance/paymentReceipts')).ensurePaymentReceiptTable();
  const { rows } = await pool.query(`SELECT r.id::text, r.invoice_job_id, r.invoice_no, r.learner_name, r.learner_email, r.course_code, r.amount::text, r.source, r.recorded_payment,
      r.marked_by, r.qbo_payment_id, r.payment_date::text, r.pdf IS NOT NULL AS has_pdf, r.emailed_at, r.emailed_to, r.email_error, r.voided_at, r.created_at AS started_at
    FROM payment_receipt r ORDER BY r.created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const voided = r.voided_at ? 'The payment was voided in QuickBooks' : '';
    const staff = r.source === 'staff';
    return item({ ...r, stop_key: r.invoice_job_id ? `rec:invoice:${r.invoice_job_id}` : undefined }, staff ? 'Paid on the invoice' : 'QuickBooks payment check',
      r.invoice_no ? `Receipt for invoice ${r.invoice_no}` : 'Receipt', join(r.learner_name || r.learner_email, r.course_code, r.amount && `S$${r.amount}`), [
        { name: 'Payment in QuickBooks', done: r.started_at, detail: join(`Payment ${r.qbo_payment_id}`, r.payment_date, r.recorded_payment ? `recorded by the TMS${r.marked_by ? ` (${r.marked_by})` : ''}` : staff && r.marked_by ? `marked by ${r.marked_by}` : '') },
        { name: 'QuickBooks receipt PDF', done: r.has_pdf, failed: !r.has_pdf && !voided ? text(r.email_error) || '' : '', skipped: voided },
        { name: 'Receipt emailed to the learner', done: r.emailed_at, failed: r.has_pdf && !r.emailed_at && r.learner_email && !voided ? text(r.email_error) : '',
          skipped: voided || (!r.learner_email ? 'The invoice has no learner email' : ''), detail: r.emailed_to },
        { name: 'Receipt on Billing History', done: r.has_pdf && !voided, skipped: voided },
      ], r.emailed_at);
  });
}

const invoices = (billing: boolean) => async (): Promise<WorkflowExecution[]> => {
  const { rows } = await pool.query(`SELECT j.id::text, 'rec:invoice:' || j.id::text AS stop_key, j.status, j.enrolment_id, j.learner_email, j.course_code, j.last_error, j.qbo_doc_number, j.qbo_invoice_id, j.grn_doc_number, j.drive_web_view_link, j.created_at AS started_at, j.updated_at, j.last_attempt_at, j.invoice_sent_at
    FROM invoice_jobs j ORDER BY j.created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const title = r.qbo_doc_number ? `Invoice ${r.qbo_doc_number}` : r.enrolment_id || 'Invoice'; const subtitle = join(r.enrolment_id, r.learner_email, r.course_code);
    const cancelled = r.status === 'cancelled' ? text(r.last_error) || 'Cancelled' : '';
    // A deliberate skip (the enrolment is cancelled or not Confirmed, or the invoice was cleared) is not a failure.
    const deliberate = r.status === 'failed' && /^skipped:|auto-cleared/i.test(text(r.last_error));
    const failed = r.status === 'failed' && !deliberate ? text(r.last_error) || 'Failed' : '';
    const skippedWhy = deliberate ? text(r.last_error) : '';
    const made: StepFact = { name: 'QuickBooks invoice', done: r.status === 'done' && (r.last_attempt_at || true), failed, skipped: cancelled || skippedWhy, detail: r.qbo_doc_number };
    return item(r, 'Learner enrolled', title, subtitle, billing
      ? [made, { name: 'Row in Billing History', done: r.status === 'done', skipped: cancelled }]
      : [{ name: 'Enrolment billed', done: r.started_at }, made, { name: 'Grant invoice', done: r.grn_doc_number && true, skipped: 'None recorded on this row', detail: r.grn_doc_number },
        { name: 'PDF on Google Drive', done: r.drive_web_view_link && true, skipped: cancelled || 'No PDF link recorded' }, { name: 'Emailed', done: r.invoice_sent_at, skipped: cancelled || 'No email recorded on this row' }],
    // The job's row is last changed when the job ends, so its last change is the end when no attempt time is kept.
    latest(r.invoice_sent_at, r.last_attempt_at, r.updated_at));
  });
};

async function companyInvoices(): Promise<WorkflowExecution[]> {
  const live = `(ca.ca_cancelled_at IS NULL AND COALESCE(ca.auto_enrol_status, '') <> 'cancelled')`;
  const autoEmail = !!(await pool.query(`SELECT to_jsonb(t)->>'ca_auto_send_invoice_email' AS on FROM training_provider t LIMIT 1`)).rows[0]?.on?.match(/^t/);
  const { rows } = await pool.query(`
    SELECT MIN(ca.id::text) AS id, array_agg(DISTINCT ${companyStopKeySql('ca')}) FILTER (WHERE ${live}) AS stop_key, ca.employer_org_name AS company, ca.course_run_id AS run, MAX(ca.course_title) AS title, MIN(ca.created_at) AS started_at, COUNT(*) FILTER (WHERE ${live})::int AS n, COUNT(NULLIF(TRIM(ca.enrolment_id), '')) FILTER (WHERE ${live})::int AS enrolled,
           MAX(ca.invoice_doc_number) AS invoice, string_agg(DISTINCT ca.grant_invoice_doc_number, ', ') AS grants, MAX(ca.invoice_sent_at) AS sent_at, MAX(ca.updated_at) AS updated_at, BOOL_OR(ca.billed_manually) AS by_hand,
           MAX(ca.auto_enrol_error) FILTER (WHERE ca.auto_enrol_status = 'failed') AS why, BOOL_AND(NOT (${live})) AS cancelled
      FROM company_application ca WHERE ca.created_at > NOW() - INTERVAL '180 days'
     GROUP BY ca.employer_org_name, ca.course_run_id, (ca.created_at AT TIME ZONE 'Asia/Singapore')::date ORDER BY 5 DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const skip = r.cancelled ? 'Cancelled' : r.by_hand ? 'Billed by hand' : '';
    return item(r, 'Company learners enrolled', r.company || 'Company', join(`${r.n} learner(s)`, r.run && `Run ${r.run}`, r.title), [
      { name: 'Learners enrolled', done: r.enrolled > 0 && r.enrolled === r.n, failed: r.enrolled < r.n ? text(r.why) : '', skipped: skip, detail: `${r.enrolled} of ${r.n}` },
      { name: 'Company invoice', done: r.invoice && true, failed: r.enrolled === r.n ? text(r.why) : '', skipped: skip, detail: r.invoice },
      { name: 'Grant invoices', done: r.grants && true, skipped: 'None recorded', detail: r.grants },
      { name: 'Emailed to the company', done: r.sent_at, skipped: skip || (!autoEmail && 'The automatic invoice email is switched off: Finance sends it') },
    ], latest(r.sent_at, r.updated_at));   // no invoice time is kept: the applications' last change
  });
}

async function payrollRows(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`
    SELECT * FROM (
      SELECT 'w' || p.id::text AS id, 'Class ended' AS trigger, cr.course_run_id::text AS run, c.title, NULLIF(TRIM(u.full_name), '') AS trainer, p.created_at AS started_at, p.updated_at, p.status::text AS status, p.payment_date
        FROM trainer_payout p LEFT JOIN course_run cr ON cr.id = p.course_run_id LEFT JOIN course c ON c.id = cr.course_id LEFT JOIN app_user u ON u.id = p.trainer_id
      UNION ALL
      SELECT 'm' || m.id::text, 'Website class ended', to_jsonb(m)->>'ai_mms_class_code', m.class_title, m.trainer_name, m.created_at, m.updated_at, m.status::text, m.payment_date FROM payroll_manual_class m
    ) x ORDER BY started_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => item(r, r.trigger, r.run ? `Run ${r.run}` : text(r.title), join(r.trainer, r.run && r.title), [
    { name: 'Class completed', done: true }, { name: 'Payroll record made', done: r.started_at },
    { name: 'Paid by Payroll', done: r.payment_date && r.status !== 'cancelled', skipped: r.status === 'cancelled' ? 'Cancelled' : '', detail: r.payment_date ? '' : 'Pending: Payroll marks it paid' },
  ], r.updated_at));
}

/** Course Feedback: one learner's feedback each, the steps of its chart (components/training-provider/courseFeedbackPhases.ts). */
async function courseFeedback(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT fr.id::text, 'feedback:' || fr.id::text AS stop_key, fr.submitted_at AS started_at, fr.learner_name, fr.answers,
      fr.storefront_review_status AS review, fr.storefront_review_id AS review_id, fr.storefront_review_at AS reviewed_at, fr.trainer_emailed_at,
      cr.id IS NOT NULL AS has_class, cr.course_run_id AS run, c.title, to_char(cr.end_date, 'FMDD Mon YYYY') AS ends, (${evaluationClassRanSql('cr')}) AS ran,
      cr.end_date < (NOW() AT TIME ZONE 'Asia/Singapore')::date - ${EVALUATION_LATE_DAYS} AS too_late
    FROM feedback_form_response fr LEFT JOIN course_run cr ON cr.id = fr.course_run_id LEFT JOIN course c ON c.id = cr.course_id
   ORDER BY fr.submitted_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const average = reviewAverage(r.answers);
    const stars = average === null ? '' : `Average ${average.toFixed(1)} of 5 stars`;
    const cancelled = r.has_class && !r.ran ? 'The class was cancelled' : '';
    const sent = r.review === 'approved' || r.review === 'pending';
    const noReview = sent ? '' : cancelled || reviewSkippedReason(r.review);
    return item(r, 'Learner', text(r.learner_name) || 'Learner', join(r.run && `Run ${r.run}`, r.title, stars), [
      { name: 'Course Feedback received', done: r.started_at },
      { name: 'Sent to the website (ai-mms)', done: sent && (r.reviewed_at || true), skipped: noReview,
        failed: r.review === 'error' && !cancelled ? 'The website did not take the review. It is sent again at 7:30 PM.' : '' },
      { name: `Course review published (${REVIEW_PUBLISH_MIN_AVERAGE} stars and above)`, done: r.review === 'approved' && (r.reviewed_at || true),
        skipped: r.review === 'pending' ? `${stars || 'Low rating'}: held as Pending on the website, not shown` : noReview && 'No review for this response',
        detail: r.review_id ? `Review ${r.review_id}${stars ? `, ${stars.toLowerCase()}` : ''}` : '' },
      { name: 'Class Evaluation emailed to the trainer (7:30 PM)', done: r.trainer_emailed_at,
        skipped: !r.trainer_emailed_at && (cancelled || (!r.has_class && 'The class is not in the TMS') || (r.too_late && `Not emailed: more than ${EVALUATION_LATE_DAYS} days after the class ended`)),
        detail: r.trainer_emailed_at ? '' : `With the 7:30 PM email from the last day of the class${r.ends ? ` (${r.ends})` : ''}` },
    ]);
  });
}

/** Support Ticketing: the steps of its chart (components/training-provider/supportTicketPhases.ts). */
async function supportTickets(): Promise<WorkflowExecution[]> {
  const { rows } = await pool.query(`SELECT t.id::text, t.ticket_number, t.subject, t.category, t.status, t.created_at AS started_at, t.updated_at,
      (SELECT MIN(r.created_at) FROM support_ticket_reply r WHERE r.ticket_id = t.id AND r.user_role = 'admin') AS replied_at,
      (SELECT MAX(r.created_at) FROM support_ticket_reply r WHERE r.ticket_id = t.id AND r.user_role <> 'admin') AS user_replied_at
    FROM support_ticket t ORDER BY t.created_at DESC LIMIT ${LIMIT}`);
  return rows.map((r: Row) => {
    const closed = /closed|resolved/i.test(text(r.status));
    return item(r, 'User', r.ticket_number || 'Ticket', join(r.category, r.subject), [
      { name: 'Ticket raised and saved as Open', done: r.started_at },
      { name: 'Support emailed, user acknowledged', done: true, detail: 'Sent as the ticket was raised; the sends are not logged' },
      { name: 'Staff reply (In Progress)', done: r.replied_at, skipped: closed ? 'Closed without a staff reply' : '', detail: r.replied_at ? '' : 'Waiting for a staff reply' },
      { name: 'User replies in the thread', done: r.user_replied_at, skipped: r.user_replied_at ? '' : 'No reply from the user' },
      { name: 'Resolved or Closed', done: closed && r.updated_at, detail: closed ? '' : `Status: ${r.status}` },
    ], r.updated_at);
  });
}

/* ---------- Which records belong to which workflow ---------- */

type Source = () => Promise<WorkflowExecution[]>;
/**
 * A list that joins a table (or reads a column) another feature makes on its first use asks for it first, else
 * the whole list stays empty on a tenant that has never used that feature (forms with no proforma yet).
 */
const after = (ready: () => Promise<unknown>, load: Source): Source => async () => { await ready(); return load(); };
const formTables = async () => {
  await (await import('../orderIntake/orderIntakeSchema')).ensureOrderIntakeSchema();
  await (await import('../proforma/proformaStore')).ensureProformaInvoiceTable();
};
const sfecTables = async () => {
  await (await import('../orderIntake/orderIntakeSchema')).ensureOrderIntakeSchema();
  await (await import('../finance/sfecClaims')).ensureSfecClaimTables();
};
const changeTable = async () => (await import('../reschedule/storefrontClassChange')).ensureStorefrontClassChangeTable();
const feedbackColumns = async () => (await import('../feedback/storefrontReview')).ensureFeedbackTrackingColumns();
const certificateRequestTable = async () => (await import('../certificates/certificateRequests')).ensureCertificateRequestTable();
const cancellationTable = async () => (await import('../enrolment/enrolmentCancellation')).ensureEnrolmentCancellationTable();
/** Beside the runs of the workflow's Scheduler jobs. A new workflow adds its source here, or a line to NO_EXECUTION_RECORD. */
export const EXECUTION_SOURCES: Record<string, Source[]> = {
  'direct-application': [daRuns, daApplications],
  'storefront-order': [orders()], 'storefront-order-personal': [orders('personal')], 'storefront-order-company': [orders('company')],
  'tpg-enrolment': [tpgEnrolments], 'enhanced-sfec': [after(sfecTables, enhancedSfec)],
  'class-reschedule': [after(changeTable, () => classChanges('reschedule'))], 'class-withdrawal': [after(changeTable, () => classChanges('withdrawal'))],
  'enrolment-cancellation': [after(cancellationTable, enrolmentCancellations)],
  'learner-cancellation': [after(async () => (await import('../enrolment/learnerCancellation')).ensureLearnerCancellationTables(), learnerCancellations)],
  'class-creation': [classCreations],
  'trainer-assignment-subflow': [trainerAssignments], 'trainer-ranking-subflow': [trainerRankings],
  'course-feedback': [after(feedbackColumns, courseFeedback)],
  'class-processes': [classEmailRuns], 'lesson-delivery': [summaryRecords, after(recordingTables, classRecordings)], 'asr-signing': [summaryRecords], certificate: [certificates],
  'certificate-request': [after(certificateRequestTable, certificateRequests)],
  'swda-personal-form': [after(formTables, personalForms)], 'swda-company-form': [after(formTables, companyForms)],
  'proforma-invoice': [proformas], 'personal-invoice': [invoices(false)], 'company-invoice': [companyInvoices], 'billing-history': [invoices(true)], receipt: [receipts],
  payroll: [payrollRows], 'support-ticketing': [supportTickets], 'data-sanitisation': [sanitiseHistory],
};

/** Marks what staff stopped: every record behind the execution is stopped, or (trainer) the class's invitations are paused. */
async function withStops(workflowId: string, list: WorkflowExecution[]): Promise<WorkflowExecution[]> {
  const keyed = list.map((e) => ({ ...e, stopKeys: e.stopKeys?.length ? e.stopKeys : [`rec:${workflowId}:${e.id}`] }));
  const stops = await loadStops([...new Set(keyed.flatMap((e) => e.stopKeys))]);
  return keyed.map((e) => {
    const shown = { ...e, stopKind: stopKindOf(e.stopKeys[0]) };
    const found = e.stopKeys.map((k) => stops.get(k));
    if (e.paused !== undefined) return e.paused ? applyStop(shown, found[0] ?? { at: null }) : shown;
    return found.every(Boolean) ? applyStop(shown, found[0]!) : shown;
  });
}

/** With the records behind each execution: for the server only (Stop and Resume, ./workflowStopActions.ts). */
export async function loadExecutionsWithKeys(workflowId: string): Promise<{ executions: WorkflowExecution[]; unread: number }> {
  const sources: Source[] = [() => jobRuns(workflowId), ...(EXECUTION_SOURCES[workflowId] ?? [])];
  let unread = 0;
  const lists = await Promise.all(sources.map((load) => load().catch((e) => {
    // A table made on first use that this tenant has never made: the feature has not run here, so nothing to list.
    if ((e as { code?: string })?.code === '42P01') return [] as WorkflowExecution[];
    unread += 1;
    console.error(`[workflow-executions] ${workflowId}:`, e instanceof Error ? e.message : e);
    return [] as WorkflowExecution[];
  })));
  // Each source keeps its own newest, so the many runs of an hourly job never hide the classes and applications.
  const executions = lists.flat().sort(newestFirst);
  return { executions: await withStops(workflowId, executions).catch((e) => {
    unread += 1;
    console.error(`[workflow-executions] stops of ${workflowId}:`, e instanceof Error ? e.message : e);
    return executions;
  }), unread };
}

export async function loadWorkflowExecutions(workflowId: string): Promise<{ executions: WorkflowExecution[]; unread: number }> {
  const { executions, unread } = await loadExecutionsWithKeys(workflowId);
  return { executions: executions.map(({ stopKeys, paused, ...e }) => e), unread };
}
