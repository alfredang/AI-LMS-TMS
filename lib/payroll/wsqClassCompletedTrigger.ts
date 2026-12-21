/**
 * The class trigger of Trainer Payroll (user rule, 2026-12-21: "auto trigger to the payroll
 * once the class is completed", instead of a Scheduler job).
 *
 * The app sets one timer for the moment the next Confirmed class completes (its last
 * session's end plus the grace, lib/payroll/wsqPayoutRule.ts). When it fires, the payroll
 * records of the classes that have just completed are made (createWsqPayoutRows: one Pending
 * row per class and trainer, never twice) and the timer is set for the next class. It never
 * sleeps longer than an hour, so a class confirmed, rescheduled or given a trainer after the
 * timer was set is still seen, and a restart (every deploy) starts it again and picks up the
 * classes that completed while the app was down.
 *
 * It is not a Scheduler job: nothing to switch on in Scheduler. Payroll
 * switched off (Company Settings) → it reads the flag and does nothing. What a timer misses
 * (the app down for longer, a class with no pax yet) is made by job payroll_sanity_check.
 * Non-WSQ classes are not handled here: ai-mms tells the TMS when one is done
 * (POST /api/external/ai-mms-class-completed).
 */
import { CLASS_TRIGGER_LOOKBACK_DAYS, classTriggerDelayMs } from './wsqPayoutRule';

type TriggerState = {
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  lastRunAt: string | null;
  lastCreated: number;
  nextRunAt: string | null;
};

const g = globalThis as unknown as { __wsqClassCompletedTrigger?: TriggerState };

/** One pass: make the records of classes that have completed, and say how long to sleep. */
export async function runWsqClassCompletedTrigger(): Promise<{ created: number; skipped?: string; nextInMs: number }> {
  const { runWsqPayrollClassCompleted, msToNextWsqClassEnd } = await import('./wsqPayoutCreate');
  const outcome = await runWsqPayrollClassCompleted({ dryRun: false, days: CLASS_TRIGGER_LOOKBACK_DAYS });
  if (outcome.status === 'skipped') {
    // Payroll is off: look again in an hour, in case it is switched on.
    return { created: 0, skipped: outcome.reason, nextInMs: classTriggerDelayMs(null) };
  }
  for (const row of outcome.result.rows) {
    if (row.action !== 'create') continue;
    console.log(
      `[payroll] class completed: run ${row.courseRunCode ?? row.courseRunId}, ${row.trainerName ?? 'trainer'}, ` +
      `pax ${row.pax}, estimated payout ${row.estimatedPayout}`,
    );
  }
  return { created: outcome.result.created, nextInMs: classTriggerDelayMs(await msToNextWsqClassEnd()) };
}

function arm(state: TriggerState, delayMs: number): void {
  if (state.timer) clearTimeout(state.timer);
  state.nextRunAt = new Date(Date.now() + delayMs).toISOString();
  state.timer = setTimeout(() => { void tick(state); }, delayMs);
  // Never keep the process alive for this timer alone.
  (state.timer as { unref?: () => void }).unref?.();
}

async function tick(state: TriggerState): Promise<void> {
  if (state.running) return;
  state.running = true;
  let nextInMs = classTriggerDelayMs(null);
  try {
    const r = await runWsqClassCompletedTrigger();
    state.lastRunAt = new Date().toISOString();
    state.lastCreated = r.created;
    nextInMs = r.nextInMs;
  } catch (err) {
    // A failed pass (database busy during a deploy) is tried again soon; the sanity check covers the rest.
    console.error('[payroll] class-completed trigger failed', err);
    nextInMs = classTriggerDelayMs(5 * 60_000);
  } finally {
    state.running = false;
    arm(state, nextInMs);
  }
}

/** Start the trigger once per process (instrumentation.ts). The first pass runs a minute after start-up. */
export function startWsqClassCompletedTrigger(): void {
  if (g.__wsqClassCompletedTrigger) return;
  const state: TriggerState = { timer: null, running: false, lastRunAt: null, lastCreated: 0, nextRunAt: null };
  g.__wsqClassCompletedTrigger = state;
  arm(state, 60_000);
  console.log('[payroll] class-completed trigger started');
}

/** For the sanity check's report: when the trigger last ran and when it runs next (null = not started here). */
export function wsqClassCompletedTriggerState(): { lastRunAt: string | null; lastCreated: number; nextRunAt: string | null } | null {
  const s = g.__wsqClassCompletedTrigger;
  return s ? { lastRunAt: s.lastRunAt, lastCreated: s.lastCreated, nextRunAt: s.nextRunAt } : null;
}
