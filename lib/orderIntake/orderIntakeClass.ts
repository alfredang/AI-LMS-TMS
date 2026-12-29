import pool from '../db';
import { resolveCourseIdByCode } from '../courseCode';
import { REOPENABLE_RUN_SQL } from '../class/reopenForRegistration';
import { getSSGCredentialsService } from '../ssg/services/credentials-service';
import { createSSGCourseAPI } from '../ssg/api/course-api';
import { fetchAndSyncRunSessions } from '../ssg/syncRunSessions';
import { pickByEndDate } from './sameStartClassRule';
import { waitingForRenewalReason } from './orderIntakeRule';

/**
 * The class of a storefront order (lib/orderIntake/orderIntakeRule.ts, step 1):
 *   in the TMS already            → use it (never a second class for the same course and dates);
 *   on TPGateway, not in the TMS  → import it (the staff "Import Course Run" routine);
 *   not on TPGateway              → ask the WSQ Schedule Sync publish to create it there, with
 *                                   every guard of /api/external/wsq-submit-runs (sold on the
 *                                   storefront for these dates, funding window, session
 *                                   template, SSG asked first). REAL SSG write.
 * The two routines that write are called over the app's own HTTP API, as the scheduler does,
 * so their checks are the same ones staff get.
 */
export type ClassResolution =
  | { status: 'found'; courseRunUuid: string; courseRunId: string; how: 'tms' | 'imported' }
  | { status: 'would_import'; ssgRunId: string }
  | { status: 'run_requested'; jobId: number | null; detail: string }
  | { status: 'would_request_run'; detail: string }
  | { status: 'waiting'; detail: string }
  | { status: 'review'; reason: string };

interface OrderClassInput {
  courseCode: string;
  startDate: string | null;
  endDate: string | null;
  externalRunId: string | null;
}

function internalBase(): string {
  return (process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

async function internalPost(path: string, body: unknown): Promise<{ status: number; data: any }> {
  const key = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT || process.env.SCHEDULER_SECRET || '';
  if (!key) return { status: 500, data: { success: false, error: 'Service API key not configured' } };
  const response = await fetch(`${internalBase()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

/** The TMS class for a course on a start date. More than one is never guessed between. */
export async function findTmsClass(order: OrderClassInput, newRegistration = false): Promise<
  { status: 'found'; courseRunUuid: string; courseRunId: string } | { status: 'none' } | { status: 'review'; reason: string }
> {
  const courseId = await resolveCourseIdByCode(order.courseCode);
  if (!courseId) return { status: 'review', reason: `Course ${order.courseCode} is not in the TMS. Add the course, then retry the order.` };
  if (!order.startDate) return { status: 'review', reason: 'The order has no readable class date.' };
  const candidates = (await pool.query<{ id: string; course_run_id: string; cancelled: boolean; end_day: string | null }>(
    `SELECT cr.id, cr.course_run_id, cr.class_status = 'Cancelled' AS cancelled, to_char(cr.end_date::date, 'YYYY-MM-DD') AS end_day
       FROM course_run cr
      WHERE cr.course_id = $1 AND cr.start_date::date = $2::date
        AND COALESCE(cr.is_deleted, false) = false
        AND (cr.class_status IS DISTINCT FROM 'Cancelled' OR ($3 AND ${REOPENABLE_RUN_SQL}))
        AND cr.course_run_id NOT LIKE 'STAGED-%'
      ORDER BY cr.created_at, cr.id`,
    [courseId, order.startDate, newRegistration],
  )).rows;
  if (candidates.length === 0) return { status: 'none' };
  const named = order.externalRunId ? candidates.find((r) => r.course_run_id === order.externalRunId) : undefined;
  if (named) return { status: 'found', courseRunUuid: named.id, courseRunId: named.course_run_id };
  // A cancelled sibling must not displace a live match for an unpinned booking.
  const live = candidates.filter(r => !r.cancelled);
  // A one-day and a two-day run can start the same day: the order's end date tells them apart.
  const rows = pickByEndDate(live.length ? live : candidates, order.endDate);
  if (rows.length > 1) {
    return { status: 'review', reason: `${rows.length} classes of ${order.courseCode} start on ${order.startDate} (runs ${rows.map((r) => r.course_run_id).join(', ')}). Choose the class for this order.` };
  }
  return { status: 'found', courseRunUuid: rows[0].id, courseRunId: rows[0].course_run_id };
}

const toIso = (d: unknown): string | null => {
  const v = String(d ?? '').trim();
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
};

/** TPGateway's run id for the course on these dates, if it has one. Read only. */
export async function findSsgRunId(order: OrderClassInput): Promise<{ ok: true; runIds: string[] } | { ok: false; error: string }> {
  const credentials = await getSSGCredentialsService().getSSGCredentials();
  if (!credentials) return { ok: false, error: 'SSG credentials not configured' };
  const api = createSSGCourseAPI(credentials.ssgApiBaseUrl || process.env.SSG_API_URL || 'https://api.ssg-wsg.sg', credentials);
  let result: { data?: any; error?: any; status?: number };
  try {
    result = await api.searchCourseRunsByCode(order.courseCode, { pageSize: 100, includeExpired: false, uen: (credentials as any).uen });
  } catch (e: any) {
    return { ok: false, error: `Could not read ${order.courseCode}'s runs from SSG: ${e?.message || e}` };
  }
  // A failed read is never "no run": that would create a second course run for the same dates.
  if (result.error?.code || result.error?.message || (result.status && result.status !== 200) || result.data == null) {
    const why = result.error?.message || result.error?.code || (result.status ? `SSG returned status ${result.status}` : 'no answer');
    return { ok: false, error: `Could not read ${order.courseCode}'s runs from SSG: ${why}` };
  }
  const data: any = (result.data as any)?.data ?? result.data;
  const runs: any[] = data?.course?.runs ?? data?.runs ?? [];
  const ids: string[] = [];
  for (const run of runs) {
    const start = toIso(run?.courseStartDate ?? run?.courseDates?.start);
    const end = toIso(run?.courseEndDate ?? run?.courseDates?.end);
    const id = run?.runId ?? run?.id;
    if (id == null || start !== order.startDate) continue;
    if (order.endDate && end && end !== order.endDate) continue;
    ids.push(String(id));
  }
  return { ok: true, runIds: ids };
}

/**
 * SSG answers "Not Found" for a course whose funding period is over, so the order waits for the
 * renewal. In words staff can act on, or null when the funding period covers the class.
 */
async function lapsedFundingReason(order: OrderClassInput): Promise<string | null> {
  const courseId = await resolveCourseIdByCode(order.courseCode);
  const row = (await pool.query<{ ended: string; renewal: string | null }>(
    `SELECT to_char(ssg_wsq_support_to, 'YYYY-MM-DD') AS ended, renewed_status AS renewal
       FROM course WHERE id = $1 AND ssg_wsq_support_to::date < $2::date`, [courseId, order.startDate])).rows[0];
  return row ? waitingForRenewalReason(order.courseCode, order.startDate!, row.ended, row.renewal) : null;
}

export async function resolveOrderClass(
  order: OrderClassInput, options: { dryRun: boolean; autoCreateRun: boolean; newRegistration?: boolean; pendingRequest?: { jobId?: number | null; requestedAt?: string } | null },
): Promise<ClassResolution> {
  const local = await findTmsClass(order, options.newRegistration);
  if (local.status === 'found') return { ...local, how: 'tms' };
  if (local.status === 'review') return local;

  const ssg = await findSsgRunId(order);
  if (!ssg.ok) return { status: 'waiting', detail: (await lapsedFundingReason(order)) ?? ssg.error };
  const wanted = order.externalRunId && ssg.runIds.includes(order.externalRunId) ? [order.externalRunId] : ssg.runIds;
  if (wanted.length > 1) {
    return { status: 'review', reason: `TPGateway has ${wanted.length} runs of ${order.courseCode} starting ${order.startDate} (${wanted.join(', ')}). Import the right one (Upcoming Classes → Import Course Run), then retry the order.` };
  }
  if (wanted.length === 1) {
    if (options.dryRun) return { status: 'would_import', ssgRunId: wanted[0] };
    const imported = await internalPost('/api/admin/import-course-run', { course_run_id: wanted[0] });
    if (imported.status !== 200 || !imported.data?.success) {
      return { status: 'review', reason: `Could not import course run ${wanted[0]} from TPGateway: ${imported.data?.error || `HTTP ${imported.status}`}` };
    }
    const again = await findTmsClass({ ...order, externalRunId: wanted[0] });
    if (again.status !== 'found') return { status: 'review', reason: `Course run ${wanted[0]} was imported but is not on ${order.startDate} in the TMS.` };
    // Sessions give the class its days on the calendars; a failure here is repaired by the session sync.
    await fetchAndSyncRunSessions(again.courseRunUuid).catch(() => undefined);
    return { ...again, how: 'imported' };
  }

  // TPGateway has no run for these dates.
  if (!options.autoCreateRun) {
    return { status: 'review', reason: `TPGateway has no course run for ${order.courseCode} starting ${order.startDate}, and creating runs automatically is off.` };
  }
  if (!order.endDate) return { status: 'review', reason: 'The order has no class end date, so its course run cannot be created.' };
  const requestedAt = options.pendingRequest?.requestedAt ? Date.parse(options.pendingRequest.requestedAt) : NaN;
  if (Number.isFinite(requestedAt)) {
    // Asked already: the publish runs in the background, about 7 seconds a run.
    if (Date.now() - requestedAt < 6 * 60 * 60 * 1000) return { status: 'waiting', detail: 'Course run requested on TPGateway; waiting for it to be published.' };
    return { status: 'review', reason: `The course run for ${order.courseCode} starting ${order.startDate} was requested on TPGateway but is still not there. See Admin → WSQ Schedule Sync for the reason.` };
  }
  const item = { course_code: order.courseCode, start_date: order.startDate, end_date: order.endDate };
  const preview = await internalPost('/api/external/wsq-submit-runs', { items: [item] });
  if (preview.status !== 200 || !preview.data?.would_submit?.length) {
    const why = preview.data?.rejected?.[0]?.reason || preview.data?.error || `HTTP ${preview.status}`;
    return { status: 'review', reason: `TPGateway has no course run for ${order.courseCode} starting ${order.startDate}, and it cannot be created automatically: ${why}` };
  }
  const planned = preview.data.would_submit[0];
  const detail = `${planned.teaching_days} teaching day(s): ${(planned.sessions || []).map((s: any) => `${s.date} ${s.start_time}-${s.end_time}`).join(', ')}`;
  if (options.dryRun) return { status: 'would_request_run', detail };
  const submitted = await internalPost('/api/external/wsq-submit-runs', { items: [item], confirm: true });
  if (submitted.status === 409) return { status: 'waiting', detail: 'Another course run publish is in progress; this run is requested on the next pass.' };
  if (submitted.status !== 200 || !submitted.data?.success) {
    return { status: 'review', reason: `Could not create the course run on TPGateway: ${submitted.data?.error || `HTTP ${submitted.status}`}` };
  }
  return { status: 'run_requested', jobId: submitted.data.job_id ?? null, detail };
}
