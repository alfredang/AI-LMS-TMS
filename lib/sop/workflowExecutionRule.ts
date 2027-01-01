/**
 * Execution tab of every Agentic Workflow (user request, 2026-12-21: "create an execution history log of
 * each workflow ... similar to the execution logs in n8n"; "indicate the execution Start Time, End Time,
 * Duration, Status (Completed / Processing / Failed)"). Pure (no database):
 *   ./workflowExecutionLog.ts   records each run of a Scheduler job that belongs to a workflow;
 *   ./workflowExecutions.ts     loads a workflow's executions: those runs, and the records its events left
 *                               (an application, an order, a form, an invitation ...).
 *
 * One rule for the colour: any failed step makes the execution Failed (red) and names the step; otherwise a
 * step still open makes it Processing; otherwise it is Completed (green). A time that no record holds is
 * null and shown as "not recorded", never guessed.
 *
 * Staff can stop a Processing execution (user request, 2026-12-22: "allow user to stop any processing flow.
 * The status will then change to Stopped"). Stopping is kept per record (stopKeys), not per row on a tab, so
 * the same application or order is Stopped in every workflow that shows it, and the code that moves it on
 * asks first (./workflowStop.ts). What is done stays done; Resume lets it carry on.
 */
import { SOP_FLOW_HUNG_MINUTES, SOP_FLOW_JOBS } from './sopFlowStatusRule';

export type ExecutionStatus = 'completed' | 'processing' | 'failed' | 'stopped';
/** waiting = not reached yet; skipped = not needed for this one (the reason is the detail). */
export type ExecutionStepStatus = ExecutionStatus | 'waiting' | 'skipped';

export interface ExecutionStep { name: string; status: ExecutionStepStatus; detail?: string; at?: string | null }

export interface WorkflowExecution {
  id: string;
  /** What ran: the job, or the application, order or form number. */
  title: string;
  subtitle?: string;
  /** What started it, in words: "Schedule", "Website order", "Direct Application" ... */
  trigger: string;
  kind: 'run' | 'item';
  status: ExecutionStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  steps: ExecutionStep[];
  /** What a Stop holds back, for the wording and the buttons (STOP_NOTES). */
  stopKind?: StopKind;
  /** Server only: the records a Stop is kept on, and (trainer) whether the class's invitations are paused. */
  stopKeys?: string[];
  paused?: boolean;
}

export const EXECUTION_STATUS_LABELS: Record<ExecutionStatus, string> = { completed: 'Completed', processing: 'Processing', failed: 'Failed', stopped: 'Stopped' };

/** The Direct Application pull keeps its own, richer record of every run (da_automation_run). */
export const DA_JOB = 'auto_retrieve_enrol_direct_applications';
export const executionJobs = (workflowId: string): string[] => (SOP_FLOW_JOBS[workflowId] ?? []).filter((j) => j !== DA_JOB);
/** Jobs whose runs are recorded: every job that belongs to a workflow. */
export const EXECUTION_JOBS: ReadonlySet<string> = new Set(Object.keys(SOP_FLOW_JOBS).flatMap(executionJobs));
export const EXECUTION_KEEP_DAYS = 90;

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function executionStatus(steps: ExecutionStep[]): ExecutionStatus {
  if (steps.some((s) => s.status === 'failed')) return 'failed';
  return steps.some((s) => s.status === 'processing' || s.status === 'waiting') ? 'processing' : 'completed';
}

/** One step before its place in the flow is known: failed, done, not needed, or still open. */
export interface StepFact {
  name: string;
  done?: unknown;        // truthy = done; a date is also its time
  failed?: string | null | false;
  skipped?: string | null | false;
  detail?: string | null | false;
}

/** The first open step is the one in progress; the open ones after it have not been reached. After a failure none is in progress. */
export function settleSteps(facts: StepFact[]): ExecutionStep[] {
  let blocked = false;
  return facts.map((f) => {
    const detail = f.failed || f.skipped || f.detail || undefined;
    const base = { name: f.name, ...(detail ? { detail: maskPersonalIds(detail) } : {}) };
    if (f.failed) { blocked = true; return { ...base, status: 'failed' as const }; }
    if (f.done) return { ...base, status: 'completed' as const, at: f.done === true ? null : iso(f.done) };
    if (f.skipped) return { ...base, status: 'skipped' as const };
    const status = blocked ? 'waiting' as const : 'processing' as const;
    blocked = true;
    return { ...base, status };
  });
}

/** An NRIC / FIN never reaches the page, also when an error message quotes one: only its last 4 characters stay. */
export const maskPersonalIds = (text: string): string => text.replace(/\b[STFGM]\d{4}(\d{3}[A-Z])\b/gi, '*****$1');

export function buildExecution(input: {
  id: string; title: string; subtitle?: string | null; trigger: string; kind: 'run' | 'item';
  startedAt: unknown; finishedAt?: unknown; steps: ExecutionStep[]; status?: ExecutionStatus; now?: Date;
}): WorkflowExecution {
  const status = input.status ?? executionStatus(input.steps);
  const startedAt = iso(input.startedAt);
  let finishedAt = status === 'processing' ? null : iso(input.finishedAt);
  if (startedAt && finishedAt && finishedAt < startedAt) finishedAt = null;
  const end = status === 'processing' ? (input.now ?? new Date()).getTime() : finishedAt ? Date.parse(finishedAt) : null;
  return {
    id: input.id, title: maskPersonalIds(input.title), ...(input.subtitle ? { subtitle: maskPersonalIds(input.subtitle) } : {}),
    trigger: input.trigger, kind: input.kind, status, startedAt, finishedAt,
    durationMs: startedAt && end !== null ? Math.max(0, end - Date.parse(startedAt)) : null, steps: input.steps,
  };
}

/** "850 ms", "42 s", "3 min 7 s", "5 h 12 min", "2 days 4 h"; a record that is one moment (start = end) is "under 1 s". */
export function formatDuration(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1) return 'under 1 s';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}${h % 24 ? ` ${h % 24} h` : ''}`;
}

/* ---------- Stop and Resume ---------- */

/** The records a Stop is kept on: `<kind>:<id>`. */
export type StopKind = 'run' | 'da' | 'order' | 'form' | 'ca' | 'trainer' | 'change' | 'recording' | 'feedback' | 'cert' | 'notice' | 'rec';
export const stopKindOf = (key: string | undefined): StopKind => {
  const kind = String(key ?? '').split(':')[0];
  return kind in STOP_NOTES ? kind as StopKind : 'rec';
};
const KEEPS = 'What is already done stays as it is, and a step under way now is finished first.';
/** What the person is told before they stop or resume: it says what really happens. */
export const STOP_NOTES: Record<StopKind, { stop: string; resume: string }> = {
  run: { stop: 'The job stops after the item it is on, and the rest is left out of this run. The next scheduled run starts as usual.', resume: '' },
  da: { stop: `The TMS stops working on this Direct Application in every workflow: no enrolment, calendar, invoice or email. ${KEEPS} A cancellation on TPGateway is still followed, and the checkpoint alerts are still sent.`,
    resume: 'It carries on with the next Direct Application run.' },
  order: { stop: `The TMS stops working on this order in every workflow: no form, enrolment, class, invoice or email. ${KEEPS}`, resume: 'The order carries on now.' },
  form: { stop: `The learner on this form is not enrolled on TPGateway from the TMS. ${KEEPS}`, resume: 'The form can be enrolled again.' },
  ca: { stop: `The TMS stops working on this company application in every workflow: no enrolment, invoice or email. ${KEEPS}`, resume: 'It carries on now.' },
  trainer: { stop: 'No other trainer is invited or reminded for this class. An invitation already sent can still be accepted.', resume: 'The next stage is invited, unless an invitation is still waiting for an answer.' },
  change: { stop: 'The TMS stops trying to carry out this request. Nothing already changed is undone.', resume: 'It carries on the next time the website sends the request (every hour while it is open).' },
  recording: { stop: `The TMS stops turning on auto-recording for this class and saving its recordings. ${KEEPS} Google Meet may still record: auto-recording that is on stays on.`,
    resume: 'It carries on with the next hourly run.' },
  feedback: { stop: `This feedback is not sent to the website as a review and is left out of the trainer's Class Evaluation email. ${KEEPS}`,
    resume: 'Its review is sent now, and it goes with the next 7:30 PM Class Evaluation (up to 14 days after the class ended).' },
  cert: { stop: `The TMS stops working on this certificate request: no certificate and no email. ${KEEPS}`, resume: 'The request carries on now.' },
  notice: { stop: `The learner is not emailed and nothing more is cancelled for them by this workflow. ${KEEPS}`, resume: 'It carries on with the next run, within 15 minutes.' },
  rec: { stop: 'Nothing runs by itself for this one: it waits for a person. Stopping it only marks it Stopped.', resume: 'It is shown as Processing again.' },
};

export interface ExecutionStop { at: unknown; by?: string | null; honouredAt?: unknown }

/**
 * An execution somebody stopped. Completed work stays Completed (it was finished before the stop, or by hand
 * after it), except a job run that ended early because of the stop. A run that ended by itself first keeps
 * its own result.
 */
export function applyStop(e: WorkflowExecution, stop: ExecutionStop): WorkflowExecution {
  const honoured = !!iso(stop.honouredAt);
  if (e.kind === 'run' ? !(e.status === 'processing' || honoured) : e.status === 'completed') return e;
  const who = stop.by ? `Stopped by ${stop.by}` : 'Stopped by staff';
  const pick = (status: ExecutionStepStatus) => e.steps.findIndex((s) => s.status === status);
  let at = pick('processing');
  if (at < 0) at = pick('waiting');
  if (at < 0 && e.kind === 'item') at = pick('failed');
  const steps = e.steps.map((s, i): ExecutionStep => {
    if (i !== at) return s;
    const note = e.kind === 'run' && !honoured ? 'The job ends after the item it is on.' : s.detail;
    return { name: s.name, status: 'stopped', detail: [`${who}.`, note].filter(Boolean).join('\n'), at: iso(stop.at) };
  });
  if (at < 0) steps.push({ name: 'The rest of the run', status: 'stopped', detail: `${who}: left out of this run.`, at: iso(stop.at) });
  const finishedAt = (e.kind === 'run' && e.finishedAt) || iso(stop.at);
  return { ...e, status: 'stopped', steps, finishedAt,
    durationMs: e.startedAt && finishedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(e.startedAt)) : null };
}

/* ---------- A job's answer → its steps ---------- */

const FAILED_KEY = /^(errors?|failed|failures|error_?count|failed_?count|errorcount|failedcount)$/i;
const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
const HIDDEN_COUNTER = /^(days|limit|hour|window|elapsed|duration|page|total ?pages|status ?code|ms)/i;

function errorTexts(value: unknown): string[] {
  if (typeof value === 'number') return value > 0 ? [`${value} item(s) failed`] : [];
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.map((e) => {
    if (typeof e === 'string') return e;
    const o = (e ?? {}) as Record<string, unknown>;
    const who = o.applicationId ?? o.courseRunId ?? o.course_run_id ?? o.runId ?? o.title ?? o.id;
    const what = o.message ?? o.error ?? o.reason ?? o.error_message;
    return [who, what].filter((x) => x !== undefined && x !== null && x !== '').join(': ') || JSON.stringify(e).slice(0, 200);
  });
}

/**
 * What a job did, read from what it returned: its counters, and the items that failed. Jobs answer in
 * different shapes, so the top level and one level of objects (summary, result, data ...) are read.
 */
export function stepsFromJobResult(jobName: string, data: unknown, error?: string | null): ExecutionStep[] {
  const steps: ExecutionStep[] = [{ name: 'Job started', status: 'completed' }];
  // A job that names its own steps (Data Sanitisation: one per table) is shown as it says, never with an NRIC.
  const own = data && typeof data === 'object' ? (data as { executionSteps?: unknown }).executionSteps : undefined;
  if (Array.isArray(own) && own.length) {
    const STATUSES = ['completed', 'processing', 'failed', 'stopped', 'waiting', 'skipped'];
    for (const s of own as ExecutionStep[]) {
      if (!s || typeof s.name !== 'string') continue;
      steps.push({ name: maskPersonalIds(s.name), status: STATUSES.includes(s.status) ? s.status : 'completed', ...(s.detail ? { detail: maskPersonalIds(String(s.detail)).slice(0, 1000) } : {}), ...(iso(s.at) ? { at: iso(s.at) } : {}) });
    }
    if (error && !steps.some((s) => s.status === 'failed')) steps.push({ name: jobName, status: 'failed', detail: maskPersonalIds(error.slice(0, 3000)) });
    return steps;
  }
  const counters: string[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const read = (o: Record<string, unknown>, depth: number) => {
    for (const [key, value] of Object.entries(o)) {
      // A staff note is shown as a note, never as a failed step (the run itself is not failed by it).
      if (key === 'staffNotes') { if (Array.isArray(value)) notes.push(...value.filter((x): x is string => typeof x === 'string')); continue; }
      if (FAILED_KEY.test(key)) { if (!(typeof value === 'number' && problems.length)) problems.push(...errorTexts(value)); continue; }
      if (typeof value === 'number' && Number.isFinite(value) && !HIDDEN_COUNTER.test(words(key))) counters.push(`${value} ${words(key)}`);
      else if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object' && ((item as any).success === false || (typeof (item as any).error === 'string' && (item as any).error.trim()))) problems.push(...errorTexts([item]));
        }
      } else if (value && typeof value === 'object' && depth < 1) read(value as Record<string, unknown>, depth + 1);
    }
  };
  if (data && typeof data === 'object' && !Array.isArray(data)) read(data as Record<string, unknown>, 0);
  const list = [...new Set(problems)];
  const message = data && typeof data === 'object' && typeof (data as any).message === 'string' ? (data as any).message as string : '';
  if (error) {
    steps.push({ name: jobName, status: 'failed', detail: maskPersonalIds([error, ...list.filter((p) => !error.includes(p))].join('\n').slice(0, 3000)) });
    return steps;
  }
  steps.push({ name: jobName, status: 'completed', detail: maskPersonalIds((counters.slice(0, 12).join(' · ') || message || 'Finished').slice(0, 1000)) });
  if (list.length) steps.push({ name: 'Items that need attention', status: 'failed', detail: maskPersonalIds(list.slice(0, 30).join('\n').slice(0, 3000)) });
  if (notes.length) steps.push({ name: 'Staff to check', status: 'completed', detail: maskPersonalIds([...new Set(notes)].slice(0, 30).join('\n').slice(0, 3000)) });
  return steps;
}

/* ---------- Direct Application pull ---------- */

const DA_RUN_STEPS: { name: string; steps: string[] }[] = [
  { name: 'Read TPGateway', steps: ['fetch', 'interrupted'] },
  { name: 'Save the applications', steps: ['import', 'sync'] },
  { name: 'Follow cancellations', steps: ['cancellation'] },
  { name: 'Enrol, grant, class and invoices', steps: ['enrol', 'enrolment', 'identity', 'grant', 'invoice', 'load', 'unexpected', 'email'] },
  { name: 'Every learner on the calendars', steps: ['calendar'] },
];

export interface DaRunRow {
  status: string; fetched?: number; imported?: number; unchanged?: number; attempted?: number; enrolled?: number;
  already_enrolled?: number; cancelled?: number; errors?: { step?: string; message?: string; applicationId?: string; note?: boolean }[] | null;
  /** The step staff stopped the run on: it ended there, so the later steps were not reached. */
  stopped_step?: string | null;
}

export function daRunSteps(run: DaRunRow): ExecutionStep[] {
  const all = Array.isArray(run.errors) ? run.errors : [];
  // Notes are for staff to check: they are shown as a note, never as a failed step.
  const errors = all.filter((e) => !e.note);
  const notes = all.filter((e) => e.note).map((e) => [e.applicationId, e.message].filter(Boolean).join(': '));
  const known = new Set(DA_RUN_STEPS.flatMap((s) => s.steps));
  const running = run.status === 'running';
  const detail = [`${run.fetched ?? 0} changed on TPGateway`, `${run.imported ?? 0} saved, ${run.unchanged ?? 0} unchanged`, `${run.cancelled ?? 0} cancelled`,
    `${run.enrolled ?? 0} enrolled of ${run.attempted ?? 0} tried, ${run.already_enrolled ?? 0} already enrolled`, 'Checked against the class guest lists'];
  const stoppedAt = run.stopped_step ? DA_RUN_STEPS.findIndex((s) => s.steps.includes(run.stopped_step!)) : -1;
  const steps = DA_RUN_STEPS.map((s, i): ExecutionStep => {
    if (stoppedAt >= 0 && i > stoppedAt) return { name: s.name, status: 'waiting' };
    // A step the list does not name (every pipeline step of an application) belongs to the enrolment.
    const mine = errors.filter((e) => s.steps.includes(String(e.step)) || (i === 3 && !known.has(String(e.step))));
    if (mine.length) {
      return { name: s.name, status: 'failed', detail: maskPersonalIds([...new Set(mine.map((e) => [e.applicationId, e.message].filter(Boolean).join(': ')))].join('\n').slice(0, 3000)) };
    }
    return { name: s.name, status: running ? 'waiting' : i === stoppedAt ? 'processing' : 'completed', ...(running ? {} : { detail: detail[i] }) };
  });
  if (running) { const at = steps.findIndex((s) => s.status === 'waiting'); if (at >= 0) steps[at] = { ...steps[at], status: 'processing' }; }
  if ((run.status === 'failed' || run.status === 'interrupted') && !steps.some((s) => s.status === 'failed')) {
    steps[0] = { ...steps[0], status: 'failed', detail: run.status === 'interrupted' ? 'The run was cut off by an app restart.' : 'The run failed.' };
  }
  if (notes.length) steps.push({ name: 'Staff to check', status: 'completed', detail: maskPersonalIds([...new Set(notes)].slice(0, 30).join('\n').slice(0, 3000)) });
  return steps;
}

/** A run that started long ago and never reported its end was cut off (an app restart) or is hung: Failed, not Processing for ever. */
export const executionCutOff = (startedAt: unknown, finishedAt: unknown, now = new Date()): boolean => {
  const start = iso(startedAt);
  return !!start && !iso(finishedAt) && now.getTime() - Date.parse(start) > SOP_FLOW_HUNG_MINUTES * 60_000;
};
export const CUT_OFF_REASON = `The run never reported its end: the app was restarted, or the job hung for over ${SOP_FLOW_HUNG_MINUTES} minutes.`;

export const newestFirst = (a: WorkflowExecution, b: WorkflowExecution): number =>
  (b.startedAt ?? '').localeCompare(a.startedAt ?? '') || b.id.localeCompare(a.id);

/** Workflows that keep no record of an execution, with what the tab says instead of an empty list. */
export const NO_EXECUTION_RECORD: Record<string, string> = {
  'ssg-process-steps': 'This page is a guide to SSG\'s own steps. Nothing runs in the TMS, so there is no execution to list.',
};

/* ---------- Data Sanitisation: how many records each run masked ---------- */

const SANITISED_DETAIL = /^(\d+) masked of (\d+) checked/;
const count = (n: number) => n.toLocaleString('en-SG');

/**
 * The line under a Data Sanitisation run on the Execution tab (user request, 2026-12-23: "all the execution
 * to indicate how many records are sanitized"): the records masked in the run, summed from its table steps
 * ("7868 masked of 7868 checked"). None when no step carries a count (a run switched off, or cut off).
 */
export function sanitisedSummary(steps: ExecutionStep[]): string | undefined {
  let masked = 0; let checked = 0; let found = false;
  for (const s of steps) {
    const m = SANITISED_DETAIL.exec(s.detail ?? '');
    if (!m) continue;
    found = true; masked += Number(m[1]); checked += Number(m[2]);
  }
  if (!found) return undefined;
  return `${count(masked)} record${masked === 1 ? '' : 's'} sanitised of ${count(checked)} checked`;
}

export interface SanitiseLogRow {
  run_id: string; table_name: string; label?: string; rows_scanned: number | null; rows_updated: number | null;
  status: string | null; message: string | null;
}

/** The steps of one Data Sanitisation run from its log rows (one per table), for runs from before the Execution tab. */
export function sanitiseLogSteps(rows: SanitiseLogRow[]): ExecutionStep[] {
  const steps: ExecutionStep[] = [{ name: 'Job started', status: 'completed' }];
  for (const r of rows) {
    const name = r.label || r.table_name;
    if (r.status === 'skipped') { steps.push({ name, status: 'skipped', detail: maskPersonalIds(text1(r.message)).slice(0, 1000) }); continue; }
    const detail = [`${Number(r.rows_updated ?? 0)} masked of ${Number(r.rows_scanned ?? 0)} checked`, maskPersonalIds(text1(r.message)).slice(0, 1000)].filter(Boolean).join(' · ');
    steps.push({ name, status: r.status === 'error' ? 'failed' : r.status === 'not finished' ? 'skipped' : 'completed', detail });
  }
  return steps;
}
const text1 = (v: unknown) => String(v ?? '').trim();
