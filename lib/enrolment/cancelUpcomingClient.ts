/**
 * What the Cancel dialogs on Admin → Upcoming Enrolment ask the server, for one learner or for several
 * ticked ones (user request, 2026-12-25). Several learners are cancelled one after the other through the
 * same route as one, so every check (class not started, attended learner, company application) is made
 * for each of them, and one refusal never stops the others. Runs in the browser: `post` is injected.
 */
export type Post = (url: string, body: unknown) => Promise<any>;

export type CancelOutcome =
  | { state: 'cancelled'; lines: string[]; warnings: string[] }
  /** Marked present: staff confirm this learner separately. */
  | { state: 'attended'; message: string }
  /** Enrolled by their company: the Company Application is what gets cancelled. */
  | { state: 'company'; applicationId: string; message: string }
  /** `unknown`: no answer arrived, so the enrolment may or may not be cancelled. */
  | { state: 'failed'; error: string; code?: string; unknown?: boolean };

const CANCEL_URL = '/api/admin/cancel-upcoming-enrolment';
const COMPANY_URL = '/api/admin/ca-delete';
/** /api/admin/ca-delete takes at most 5 applications in one call. */
export const COMPANY_BATCH = 5;
export const NO_ANSWER = 'No answer from the server. Refresh the list to see whether it was cancelled before trying again.';

export async function cancelOne(post: Post, enrollmentId: string, allowAttended = false): Promise<CancelOutcome> {
  let json: any;
  try {
    json = await post(CANCEL_URL, { enrollmentId, allowAttended });
  } catch {
    json = null;
  }
  if (typeof json?.success !== 'boolean') return { state: 'failed', error: NO_ANSWER, unknown: true };
  if (json.success) return { state: 'cancelled', lines: [json.tpgateway, json.calendar, json.email].filter(Boolean), warnings: json.warnings || [] };
  if (json.code === 'LEARNER_ATTENDED' && !allowAttended) return { state: 'attended', message: json.error };
  if (json.code === 'COMPANY_APPLICATION' && json.applicationId) return { state: 'company', applicationId: json.applicationId, message: json.error };
  return { state: 'failed', error: json.error || 'The enrolment was not cancelled.', code: json.code };
}

/** One learner at a time, in order. Stops when asked to, or when the server no longer answers. */
export async function cancelEach(
  ids: string[],
  o: { post: Post; onStart: (id: string) => void; onDone: (id: string, outcome: CancelOutcome) => void; shouldStop: () => boolean },
): Promise<void> {
  for (const id of ids) {
    if (o.shouldStop()) return;
    o.onStart(id);
    const outcome = await cancelOne(o.post, id);
    o.onDone(id, outcome);
    if (outcome.state === 'failed' && outcome.unknown) return;
  }
}

const batches = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / COMPANY_BATCH) }, (_, i) => items.slice(i * COMPANY_BATCH, (i + 1) * COMPANY_BATCH));

/** What cancelling the Company Applications will do. Reads only. */
export async function previewCompany(post: Post, applicationIds: string[]): Promise<string[]> {
  const actions = new Set<string>();
  for (const batch of batches([...new Set(applicationIds)])) {
    const json = await post(COMPANY_URL, { applicationIds: batch, dryRun: true });
    if (!json?.success || !json.rows?.length) throw new Error(json?.error || 'The Company Application could not be read.');
    const blockers = json.rows.flatMap((r: any) => r.blockers || []);
    if (blockers.length) throw new Error([...new Set(blockers)].join(' '));
    json.rows.forEach((r: any) => (r.actions || []).forEach((a: string) => actions.add(a)));
  }
  return [...actions];
}

/** Cancels the Company Applications (colleagues together, so a shared invoice is adjusted once per batch). */
export async function cancelCompany(
  post: Post,
  items: Array<{ id: string; applicationId: string }>,
  onDone: (id: string, outcome: CancelOutcome) => void,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const batch of batches([...new Set(items.map((i) => i.applicationId))])) {
    let json: any = null;
    try {
      json = await post(COMPANY_URL, { applicationIds: batch, confirm: true });
    } catch { /* answered below as no answer */ }
    const answered = typeof json?.success === 'boolean';
    warnings.push(...(json?.warnings || []));
    for (const item of items.filter((i) => batch.includes(i.applicationId))) {
      const result = json?.results?.find((r: any) => r.id === item.applicationId);
      if (!result?.cancelled) {
        onDone(item.id, answered
          ? { state: 'failed', error: result?.error || json.error || 'The Company Application was not cancelled.' }
          : { state: 'failed', error: NO_ANSWER, unknown: true });
        continue;
      }
      // An application with no enrolment ID leaves the TMS enrolment open: close it too. One the
      // application did close answers NOT_UPCOMING (already cancelled), which is what is wanted.
      const rest = await cancelOne(post, item.id);
      const extra = rest.state === 'cancelled' ? rest.warnings
        : rest.state === 'failed' && rest.code === 'NOT_UPCOMING' ? []
          : [`The learner may still be on the class: ${rest.state === 'failed' ? rest.error : rest.message}`];
      onDone(item.id, { state: 'cancelled', lines: ['The Company Application is cancelled.', ...(result.steps || [])], warnings: extra });
    }
    if (!answered) break;
  }
  return warnings;
}
