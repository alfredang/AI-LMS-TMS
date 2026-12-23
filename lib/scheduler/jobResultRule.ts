/**
 * When a scheduled job's run counts as failed (found 2026-12-17 checking the Agentic Workflows
 * charts against the code): the scheduler marked a run failed only when its handler threw, but many
 * jobs report a failure by returning `{ success: false, error }`. Those runs were stored as
 * `success`, so a workflow's Stopped status and its escalation could never show them.
 *
 * A returned `success: false` is a failure, except a run that skipped itself because another run
 * of the same job was still going ("Skipped — another run is already in progress"). Pure: no DB.
 */
export function jobResultFailure(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { success?: unknown; error?: unknown; message?: unknown };
  if (d.success !== false) return null;
  const message = String(d.message ?? '').trim();
  const error = String(d.error ?? '').trim();
  if (!error && /^skipped\b/i.test(message)) return null;
  // A job that lists its failures (e.g. Sync Missing Grants: one failure per enrolment) says why, in words (2026-12-22).
  const failures = Array.isArray((d as { failures?: unknown }).failures) ? (d as { failures: unknown[] }).failures : [];
  const reasons = failures
    .map((f) => {
      const o = (f && typeof f === 'object' ? f : {}) as { enrolmentId?: unknown; id?: unknown; error?: unknown };
      const id = String(o.enrolmentId ?? o.id ?? '').trim();
      const why = String(o.error ?? '').trim() || 'no reason given';
      return id ? `${id}: ${why}` : why;
    })
    .slice(0, 3);
  const listed = failures.length ? `${failures.length} failed: ${reasons.join('; ')}`.slice(0, 500) : '';
  return error || message || listed || 'The job reported success: false';
}
