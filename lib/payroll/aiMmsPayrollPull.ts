/**
 * Pull of ended non-WSQ classes from ai-mms into payroll. A non-WSQ class reaches payroll
 * when ai-mms tells the TMS it is done (POST /api/external/ai-mms-class-completed); this pull
 * is the check behind that push: job payroll_sanity_check runs it daily and adds a class the
 * push did not send (user rule, 2026-12-21). The Payroll back-fill panel runs it by hand.
 *
 * Each run reads ai-mms's completed-classes export and creates one pending payroll row per
 * ended non-WSQ class, by the same rules as the Check / Apply pages (createPayrollRowsFor).
 * Only classes that ended within the last LOOKBACK_DAYS are considered, so the first run never
 * back-fills years of history. A class already in payroll is skipped by its ai-mms class code.
 *
 * Config (environment, never code): AI_MMS_COMPLETED_CLASSES_KEY and AI_MMS_COURSE_PRICE_KEY.
 * Payroll switched off (payroll_enabled = false) → nothing is read or written.
 */
import { getPayrollEnabled } from './featureFlag';
import { fetchAiMmsCompletedClasses } from './aiMmsAttendancePreview';
import { createPayrollRowsFor, AutoCreateResult } from './aiMmsAutoCreate';
import { nonWsqClasses, type AiMmsClass } from './aiMmsAttendanceRule';

export const LOOKBACK_DAYS = 7;

export type AiMmsPullOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'ran'; windowFrom: string; windowTo: string; fetched: number; inWindow: number; result: AutoCreateResult };

/** YYYY-MM-DD in Singapore time for a given instant. */
function sgtDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' }).format(at);
}

/** Keep only classes whose end date falls in [from, to] (both YYYY-MM-DD). from null = no lower limit. */
export function classesEndedBetween(classes: AiMmsClass[], from: string | null, to: string): AiMmsClass[] {
  return classes.filter((c) => c.endDate !== null && (from === null || c.endDate >= from) && c.endDate <= to);
}

export async function runAiMmsPayrollPull(opts: {
  dryRun: boolean;
  now?: Date;
  /** Default LOOKBACK_DAYS. null = every past class (one-off back-fill button; user request, 2026-12-19). */
  lookbackDays?: number | null;
}): Promise<AiMmsPullOutcome> {
  const key = (process.env.AI_MMS_COMPLETED_CLASSES_KEY || '').trim();
  const priceKey = (process.env.AI_MMS_COURSE_PRICE_KEY || '').trim();
  if (!key || !priceKey) {
    return { status: 'skipped', reason: 'AI_MMS_COMPLETED_CLASSES_KEY and AI_MMS_COURSE_PRICE_KEY must be set' };
  }
  // Only a definite false stops the pull (a null flag read fails on its own query, as elsewhere).
  if ((await getPayrollEnabled()) === false) {
    return { status: 'skipped', reason: 'payroll is switched off' };
  }

  const now = opts.now ?? new Date();
  const days = opts.lookbackDays === undefined ? LOOKBACK_DAYS : opts.lookbackDays;
  const windowTo = sgtDate(now);
  const windowFrom = days === null ? null : sgtDate(new Date(now.getTime() - days * 24 * 60 * 60 * 1000));

  const fetched = await fetchAiMmsCompletedClasses(key);
  const inWindow = classesEndedBetween(nonWsqClasses(fetched), windowFrom, windowTo);
  const result = await createPayrollRowsFor(inWindow, { priceKey, dryRun: opts.dryRun, userId: null });
  return { status: 'ran', windowFrom: windowFrom ?? 'all', windowTo, fetched: fetched.length, inWindow: inWindow.length, result };
}
