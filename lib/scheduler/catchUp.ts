/**
 * Missed-run catch-up for the in-app scheduler (2026-12-02).
 *
 * node-cron only fires while the process is up. A deploy that swaps the
 * container across a job's time (deploys take 5-90 minutes on the prod box),
 * or a run killed mid-way by that swap, used to lose the day's run silently:
 * on 1-2 Dec the 18:00 attendance sync, the 09:00 course confirmation and the
 * 03:00 MailerLite / trainer-to-TPG syncs never completed and nothing re-ran
 * them.
 *
 * Rule: a daily or weekly job at a fixed time whose slot today (SGT) has
 * passed, with no completed run (success or error) since that slot, is run
 * once by the scheduler's catch-up watch — only the same SGT day and within
 * CATCH_UP_WINDOW_MS of the slot, so a "today" job (class evaluation, ASR
 * email) never runs for the wrong day. A failed run counts as a run and is
 * not retried. Frequent jobs (every N minutes/hours) recover on their next
 * tick and are left alone. Duplicates are still prevented by executeTask's
 * in-process and advisory locks.
 */

export const CATCH_UP_WINDOW_MS = 12 * 60 * 60 * 1000;
/** Leave the cron itself time to fire and record its start before catching up. */
export const CATCH_UP_GRACE_MS = 5 * 60 * 1000;

const SGT_OFFSET_MS = 8 * 60 * 60 * 1000; // Singapore has no DST

/** "5" or "9,12,15" -> numbers; anything else (*, step, range) -> null. */
function fixedValues(field: string): number[] | null {
  if (!/^\d+(,\d+)*$/.test(field)) return null;
  return field.split(',').map(Number);
}

/**
 * The latest time today (SGT) at or before `now` when this cron was due, for
 * fixed-time daily/weekly crons ("30 18 * * *", "0 9,12,15,18 * * *",
 * "0 10 * * 1"). null for frequent, day-of-month or month-restricted crons,
 * or when no slot has passed yet today.
 */
export function lastDueToday(cronExpr: string, now: Date): Date | null {
  const fields = String(cronExpr || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minF, hourF, domF, monF, dowF] = fields;
  const minutes = fixedValues(minF);
  const hours = fixedValues(hourF);
  if (!minutes || !hours || domF !== '*' || monF !== '*') return null;

  const sgt = new Date(now.getTime() + SGT_OFFSET_MS);
  const y = sgt.getUTCFullYear();
  const m = sgt.getUTCMonth();
  const d = sgt.getUTCDate();
  if (dowF !== '*') {
    const days = fixedValues(dowF);
    if (!days || !days.map((x) => x % 7).includes(sgt.getUTCDay())) return null;
  }

  let best: Date | null = null;
  for (const h of hours) {
    for (const mi of minutes) {
      const t = new Date(Date.UTC(y, m, d, h, mi) - SGT_OFFSET_MS);
      if (t.getTime() <= now.getTime() && (!best || t.getTime() > best.getTime())) best = t;
    }
  }
  return best;
}

/** The missed slot to catch up, or null when the task is fine as it is. */
export function missedSlot(
  task: { enabled: boolean; cron_expression: string; last_run_at: string | Date | null },
  now: Date,
): Date | null {
  if (!task.enabled) return null;
  const due = lastDueToday(task.cron_expression, now);
  if (!due) return null;
  const age = now.getTime() - due.getTime();
  if (age < CATCH_UP_GRACE_MS || age > CATCH_UP_WINDOW_MS) return null;
  const finished = task.last_run_at ? new Date(task.last_run_at).getTime() : 0;
  return finished >= due.getTime() ? null : due;
}
