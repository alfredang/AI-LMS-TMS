/**
 * Direct Application flow status (user rule, 2026-12-16): the Workflow Guides chart says whether
 * the flow is Active, Inactive or Stopped, and an hourly check emails the admin when it is Stopped.
 *
 *   Inactive  the job is switched off in Scheduler, or this server runs no scheduler
 *   Stopped   the job is on but the flow is not moving: the last run failed, TPGateway could
 *             not be read, a run has hung, or no run has finished for more than a day
 *   Active    the job is on and its last run finished (single applications that stopped at a
 *             decision point are the escalation emails' business, not a stopped flow)
 *
 * Pure: no database, no network. Loader and alert: ./directApplicationFlowStatus.ts.
 */

export type DaFlowState = 'active' | 'inactive' | 'stopped';
export type DaFlowReason =
  | 'job_off' | 'scheduler_off' | 'ok' | 'no_run_yet'
  | 'run_failed' | 'tpgateway_not_read' | 'run_hung' | 'no_recent_run';

export interface DaFlowRun {
  status: string;
  started_at?: string | Date | null;
  completed_at?: string | Date | null;
  errors?: { step?: string; message?: string }[] | null;
}

export interface DaFlowStatus {
  state: DaFlowState;
  reason: DaFlowReason;
  /** Active / Inactive / Stopped. */
  label: string;
  /** One plain sentence for the chart and the alert email. */
  detail: string;
  lastRunAt: string | null;
}

/** A run still "running" after this long has hung (a normal run takes a few minutes). */
export const DA_FLOW_HUNG_MINUTES = 60;
/** The job runs 9 AM, noon, 3 PM and 6 PM, so the longest quiet gap is 15 hours. */
export const DA_FLOW_STALE_HOURS = 26;

export const DA_FLOW_LABELS: Record<DaFlowState, string> = {
  active: 'Active', inactive: 'Inactive', stopped: 'Stopped',
};

const ms = (v?: string | Date | null): number | null => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

const firstMessage = (run: DaFlowRun, steps?: string[]): string =>
  String((run.errors ?? []).find((e) => !steps || steps.includes(String(e.step)))?.message ?? '').slice(0, 300);

export function daFlowStatus(input: {
  configuredEnabled: boolean;
  runtimeEnabled: boolean;
  /** The newest run. */
  latest: DaFlowRun | null;
  /** When a run last finished (completed, with or without errors). */
  lastFinishedAt?: string | Date | null;
  now?: Date;
}): DaFlowStatus {
  const now = (input.now ?? new Date()).getTime();
  const latest = input.latest;
  const startedAt = ms(latest?.started_at);
  const lastRunAt = startedAt ? new Date(startedAt).toISOString() : null;
  const make = (state: DaFlowState, reason: DaFlowReason, detail: string): DaFlowStatus =>
    ({ state, reason, label: DA_FLOW_LABELS[state], detail, lastRunAt });

  if (!input.configuredEnabled) {
    return make('inactive', 'job_off', 'The job "Fetch & Enrol Direct Applications" is switched off in Scheduler.');
  }
  if (!input.runtimeEnabled) {
    return make('inactive', 'scheduler_off', 'The scheduler is not running on this server.');
  }
  if (!latest) {
    return make('active', 'no_run_yet', 'Switched on. The first run is at the next scheduled time.');
  }
  if (latest.status === 'running' && startedAt && now - startedAt > DA_FLOW_HUNG_MINUTES * 60_000) {
    return make('stopped', 'run_hung', `A run started more than ${DA_FLOW_HUNG_MINUTES} minutes ago and has not finished.`);
  }
  if (latest.status === 'failed') {
    const why = firstMessage(latest);
    return make('stopped', 'run_failed', `The last run failed${why ? `: ${why}` : '.'}`);
  }
  if ((latest.errors ?? []).some((e) => e.step === 'fetch')) {
    const why = firstMessage(latest, ['fetch']);
    return make('stopped', 'tpgateway_not_read', `TPGateway could not be read on the last run${why ? `: ${why}` : '.'}`);
  }
  const finished = ms(input.lastFinishedAt) ?? (latest.status.startsWith('completed') ? ms(latest.completed_at) ?? startedAt : null);
  if (!finished || now - finished > DA_FLOW_STALE_HOURS * 3_600_000) {
    return make('stopped', 'no_recent_run', `No run has finished in the last ${DA_FLOW_STALE_HOURS} hours.`);
  }
  return make('active', 'ok', latest.status === 'completed_with_errors'
    ? 'Running. The last run finished; some applications stopped at a decision point (see the escalation email).'
    : 'Running. The last run finished with nothing to report.');
}

/** One alert per reason per day. */
export const daFlowAlertKey = (status: DaFlowStatus): string => `flow_stopped:${status.reason}`;
