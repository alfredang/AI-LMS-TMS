/**
 * The daily sanity check of Trainer Payroll (user rule, 2026-12-21: "a scheduler to do a
 * sanity check that all the classes are added"). Payroll records are made by the class
 * triggers (a TMS class's own end, lib/payroll/wsqClassCompletedTrigger.ts; ai-mms's push for
 * a non-WSQ class); this job, payroll_sanity_check, looks at every class that completed in
 * the last days, of both kinds, and adds the ones that are not in payroll:
 *   - funded (TGS-) classes from the TMS's own classes (createWsqPayoutRows);
 *   - non-WSQ (C-code) classes from ai-mms's completed-classes list (runAiMmsPayrollPull).
 * A class already in payroll is never touched. The result says how many classes each trigger
 * had missed and which funded classes still have no record because nobody took e-attendance.
 * Payroll switched off → nothing is read or written.
 */
import { getPayrollEnabled } from './featureFlag';
import { runWsqPayrollClassCompleted } from './wsqPayoutCreate';
import { runAiMmsPayrollPull } from './aiMmsPayrollPull';
import { WSQ_PAYOUT_LOOKBACK_DAYS } from './wsqPayoutRule';
import { wsqClassCompletedTriggerState } from './wsqClassCompletedTrigger';
import { runStopRequested } from '../sop/workflowStop';

export interface PayrollSanityPart {
  /** 'ok' = every completed class is in payroll; 'added' = the check had to add some; 'skipped' / 'failed' with the reason. */
  status: 'ok' | 'added' | 'skipped' | 'failed';
  reason?: string;
  /** Completed classes (class and trainer pairs for funded classes) found without a payroll record. */
  missing: number;
  /** Records the check made (on a dry run: would make). */
  added: number;
  /** Still without a record after the check, with why (funded: no SSG learner took e-attendance). */
  stillMissing: { runId: string | null; course: string | null; endDate: string | null; trainer: string | null; reason: string }[];
}

export type PayrollSanityOutcome =
  | { status: 'skipped'; reason: string }
  | {
      status: 'ran';
      dryRun: boolean;
      lookbackDays: number;
      /** True when both kinds were read and nothing is left without a record. */
      allAdded: boolean;
      wsq: PayrollSanityPart;
      nonWsq: PayrollSanityPart;
      /** The class trigger's timer in this process (null when it is not running here). */
      trigger: ReturnType<typeof wsqClassCompletedTriggerState>;
    };

export async function runPayrollSanityCheck(opts: { dryRun: boolean; days?: number }): Promise<PayrollSanityOutcome> {
  if ((await getPayrollEnabled()) === false) {
    return { status: 'skipped', reason: 'payroll is switched off' };
  }
  const days = Number.isFinite(opts.days) && (opts.days as number) >= 0
    ? Math.min(366, Math.floor(opts.days as number))
    : WSQ_PAYOUT_LOOKBACK_DAYS;

  // One kind failing (ai-mms not reachable) never stops the other.
  let wsq: PayrollSanityPart;
  try {
    const r = await runWsqPayrollClassCompleted({ dryRun: opts.dryRun, days });
    if (r.status === 'skipped') {
      wsq = { status: 'skipped', reason: r.reason, missing: 0, added: 0, stillMissing: [] };
    } else {
      const toCreate = r.result.rows.filter((x) => x.action === 'create').length;
      const added = opts.dryRun ? toCreate : r.result.created;
      wsq = {
        status: added > 0 ? 'added' : 'ok',
        missing: r.result.candidates,
        added,
        stillMissing: r.result.rows.filter((x) => x.action === 'no_pax').map((x) => ({
          runId: x.courseRunCode, course: x.courseTitle, endDate: x.endDate, trainer: x.trainerName,
          reason: 'no SSG-enrolled learner took e-attendance',
        })),
      };
    }
  } catch (err: any) {
    console.error('[payroll] sanity check: funded classes failed', err);
    wsq = { status: 'failed', reason: err?.message || 'failed', missing: 0, added: 0, stillMissing: [] };
  }

  let nonWsq: PayrollSanityPart;
  try {
    const r = await runStopRequested() ? { status: 'skipped' as const, reason: 'stopped by staff on the Execution tab' }
      : await runAiMmsPayrollPull({ dryRun: opts.dryRun, lookbackDays: days });
    if (r.status === 'skipped') {
      nonWsq = { status: 'skipped', reason: r.reason, missing: 0, added: 0, stillMissing: [] };
    } else {
      const toCreate = r.result.rows.filter((x) => x.kind === 'create').length;
      const added = opts.dryRun ? toCreate : r.result.created;
      // A class ai-mms lists that is neither in payroll nor made: no trainer, no attendance, no code.
      const held = r.result.skipped.filter((x) => x.reason !== 'already in payroll');
      nonWsq = {
        status: added > 0 ? 'added' : 'ok',
        missing: toCreate + held.length,
        added,
        stillMissing: held.map((x) => ({ runId: x.classCode, course: null, endDate: null, trainer: null, reason: x.reason })),
      };
    }
  } catch (err: any) {
    console.error('[payroll] sanity check: non-WSQ classes failed', err);
    nonWsq = { status: 'failed', reason: err?.message || 'failed', missing: 0, added: 0, stillMissing: [] };
  }

  const read = (p: PayrollSanityPart) => p.status === 'ok' || p.status === 'added';
  return {
    status: 'ran',
    dryRun: opts.dryRun,
    lookbackDays: days,
    allAdded: read(wsq) && read(nonWsq) && wsq.stillMissing.length === 0 && nonWsq.stillMissing.length === 0,
    wsq,
    nonWsq,
    trigger: wsqClassCompletedTriggerState(),
  };
}

/** Called by the Scheduler (daily). Writes for real. */
export async function runScheduledPayrollSanityCheck(): Promise<PayrollSanityOutcome> {
  return runPayrollSanityCheck({ dryRun: false });
}
