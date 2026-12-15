import pool from './db';

/**
 * The TMS class of a Direct Application (user rule, 2026-12-16).
 *
 * A confirmed application names its TPGateway course run ID. When the TMS has a class with that
 * course run ID, the learner joins that class: never a second class for the same run. When it
 * has none, the class is created here from TPGateway with that course run ID (the staff
 * "Import Course Run" routine, called over the app's own API so its checks are the same), its
 * sessions are read, and the learner is then registered on it. Only when that import fails does
 * the application go to the admin (escalation point "Is the class in the TMS?").
 *
 * The import only reads TPGateway and writes the TMS. Kill switch: DA_AUTO_IMPORT_CLASS=false.
 */
export type DaClassResult =
  | { status: 'found'; courseRunUuid: string; how: 'tms' | 'imported' }
  | { status: 'off' }
  | { status: 'failed'; reason: string };

export function daAutoImportClassAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.DA_AUTO_IMPORT_CLASS ?? '').trim().toLowerCase() !== 'false';
}

/** The live TMS class with this course run ID (a deleted or Cancelled one is not it). */
export async function findDaClass(courseRunId: string): Promise<string | null> {
  const id = String(courseRunId || '').trim();
  if (!id) return null;
  const row = (await pool.query<{ id: string }>(
    `SELECT cr.id FROM course_run cr
      WHERE (cr.course_run_id = $1 OR cr.id::text = $1)
        AND cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
      ORDER BY cr.created_at DESC NULLS LAST LIMIT 1`, [id])).rows[0];
  return row?.id ?? null;
}

function internalBase(): string {
  return (process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

/** Find the class of a course run ID, creating it from TPGateway when the TMS has none. */
export async function ensureDaClassInTms(courseRunId: string): Promise<DaClassResult> {
  const id = String(courseRunId || '').trim();
  if (!id) return { status: 'failed', reason: 'The application has no course run ID.' };
  const existing = await findDaClass(id);
  if (existing) return { status: 'found', courseRunUuid: existing, how: 'tms' };
  if (!daAutoImportClassAllowed()) return { status: 'off' };
  // A TPGateway run ID is a number; anything else cannot be imported.
  if (!/^\d{4,12}$/.test(id)) return { status: 'failed', reason: `"${id}" is not a TPGateway course run ID.` };

  const key = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT || process.env.SCHEDULER_SECRET || '';
  if (!key) return { status: 'failed', reason: 'Service API key not configured, so the class could not be imported.' };
  try {
    const response = await fetch(`${internalBase()}/api/admin/import-course-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ course_run_id: id }),
      signal: AbortSignal.timeout(120_000),
    });
    const data: any = await response.json().catch(() => ({}));
    if (response.status !== 200 || !data?.success) {
      return { status: 'failed', reason: `Course run ${id} could not be imported from TPGateway: ${data?.error || `HTTP ${response.status}`}` };
    }
  } catch (error) {
    return { status: 'failed', reason: `Course run ${id} could not be imported from TPGateway: ${error instanceof Error ? error.message : String(error)}` };
  }
  const created = await findDaClass(id);
  if (!created) return { status: 'failed', reason: `Course run ${id} was imported but no live class with that ID is in the TMS (it may be Cancelled).` };
  // Sessions give the class its days on the calendars; a miss is repaired by the session sync.
  try {
    const { fetchAndSyncRunSessions } = await import('./ssg/syncRunSessions');
    await fetchAndSyncRunSessions(created);
  } catch { /* repaired by the session sync */ }
  return { status: 'found', courseRunUuid: created, how: 'imported' };
}
