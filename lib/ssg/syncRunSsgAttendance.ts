import pool from '../db';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { createSSGCourseAPI, SSGCourseAPI } from './api/course-api';
import { createSSGAttendanceAPI, SSGAttendanceAPI } from './api/attendance-api';
import { getSSGCredentialsService, SSGCredentials } from './services/credentials-service';
import { extractRecordsFromViewAttendance, normalizeAttendanceRecord } from './utils/attendance-decrypt';
import { upsertSsgAttendanceRecord } from './utils/upsertSsgAttendance';
import type { MarkClaims } from '../attendance/maskedMark';
import { loadLiveAttendanceForRun, mergeLiveAttendance } from './liveAttendance';
import { isTrainerAttendee, sessionHasStarted, sgtTodayYmd } from '../attendance/ssgTickRule';

/**
 * Copies one class's SSG e-attendance into Manual Attendance (the automated SSG tick, rule in
 * lib/attendance/ssgTickRule.ts): refreshes the class's sessions from SSG, then for every session
 * that has started upserts each learner's SSG record. A manual mark is never changed
 * (SSG_MARK_UPSERT_SQL); the trainer's own sign-in is skipped (upsertSsgAttendanceRecord).
 */

export interface SsgRunRef {
  uuid: string;
  ssgRunId: string;
  /**
   * The run's code on SSG (RUN_COURSE_CODE_SQL), never bare c.course_code: for a renewed course SSG
   * answers the retired code with 404 "Not Found" and the whole class is skipped (2026-12-31, run 1460107).
   */
  courseCode: string;
  digitalAttendanceId?: string | null;
  /** Merge SSG's live E-Attendance List (ahead of the TPG API) for the session running now. */
  inProgress?: boolean;
}

export interface SsgRunSyncResult {
  sessionsFetched: number;
  sessionsSynced: number;
  attendanceFetched: number;
  attendanceUpserted: number;
  /** Learners SSG has present, per local session id (NRICs; the trainer's own sign-in left out). */
  ssgPresentBySession: Record<string, string[]>;
  errors: string[];
}

export interface SsgSyncClients {
  credentials: SSGCredentials;
  courseAPI: SSGCourseAPI;
  attendanceAPI: SSGAttendanceAPI;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function createSsgSyncClients(ssgApp = 'app1'): Promise<SsgSyncClients> {
  const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, ssgApp);
  if (!credentials) throw new Error(`SSG credentials not found for app: ${ssgApp}`);
  const ssgBaseUrl = process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
  return {
    credentials,
    courseAPI: createSSGCourseAPI(ssgBaseUrl, credentials),
    attendanceAPI: createSSGAttendanceAPI(ssgBaseUrl, credentials),
  };
}

export async function syncRunSsgAttendance(
  run: SsgRunRef,
  clients: SsgSyncClients,
  opts: { pauseMs?: number; todayYmd?: string } = {},
): Promise<SsgRunSyncResult> {
  const pauseMs = opts.pauseMs ?? 1500;
  const today = opts.todayYmd ?? sgtTodayYmd();
  const { credentials, courseAPI, attendanceAPI } = clients;
  const result: SsgRunSyncResult = { sessionsFetched: 0, sessionsSynced: 0, attendanceFetched: 0, attendanceUpserted: 0, ssgPresentBySession: {}, errors: [] };

  const liveFeed = run.inProgress
    ? await loadLiveAttendanceForRun(pool, run.uuid, run.digitalAttendanceId).catch(() => null)
    : null;

  const sessionsResult = await courseAPI.viewCourseSessions(run.courseCode, run.ssgRunId, 'Y' as any, undefined, undefined);
  if (sessionsResult.error && Object.keys(sessionsResult.error).length > 0 && sessionsResult.error.message) {
    result.errors.push(`CourseRun ${run.ssgRunId} fetch sessions: ${sessionsResult.error.message}`);
    return result;
  }
  if (!sessionsResult.data) return result;

  const sessions: any[] = Array.isArray(sessionsResult.data)
    ? sessionsResult.data
    : ((sessionsResult.data as any)?.sessions || []);
  result.sessionsFetched = sessions.length;

  for (const session of sessions) {
    const sessionId = session?.id || session?.sessionId;
    if (!sessionId) continue;

    const sessionStartDate = session?.startDate || session?.modeOfTraining?.startDate || null;
    const sessionEndDate = session?.endDate || session?.modeOfTraining?.endDate || null;
    const sessionStartTime = session?.startTime || null;
    const sessionEndTime = session?.endTime || null;
    const modeOfTraining = session?.modeOfTraining?.code || session?.modeOfTraining || null;
    const sessionTitle = session?.title || null;

    const local = await pool.query(
      `INSERT INTO course_session (course_run_id, ssg_session_id, title, start_date, end_date, start_time, end_time, mode_of_training)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (course_run_id, ssg_session_id) DO UPDATE SET
         title = COALESCE(EXCLUDED.title, course_session.title),
         start_date = COALESCE(EXCLUDED.start_date, course_session.start_date),
         end_date = COALESCE(EXCLUDED.end_date, course_session.end_date),
         start_time = COALESCE(EXCLUDED.start_time, course_session.start_time),
         end_time = COALESCE(EXCLUDED.end_time, course_session.end_time),
         mode_of_training = COALESCE(EXCLUDED.mode_of_training, course_session.mode_of_training),
         updated_at = NOW()
       RETURNING id`,
      [run.uuid, sessionId, sessionTitle, sessionStartDate, sessionEndDate, sessionStartTime, sessionEndTime, modeOfTraining]
    );
    result.sessionsSynced++;
    const localSessionUuid: string | undefined = local.rows[0]?.id;

    // A session that has not started has no e-attendance yet: save the API call
    if (!localSessionUuid || !sessionHasStarted(sessionStartDate, today)) continue;

    try {
      const attResult = await attendanceAPI.viewAttendance(run.ssgRunId, run.courseCode, sessionId);
      if (attResult.error && Object.keys(attResult.error).length > 0 && attResult.error.message) {
        result.errors.push(`Session ${sessionId}: ${attResult.error.message}`);
      } else if (attResult.data) {
        let records: any[] = [];
        try {
          records = extractRecordsFromViewAttendance(attResult.data, credentials.encryptionKey, sessionId);
        } catch (decErr) {
          result.errors.push(`Session ${sessionId}: decrypt failed — ${decErr instanceof Error ? decErr.message : 'unknown'}`);
        }
        if (liveFeed) {
          records = mergeLiveAttendance(records, liveFeed.live, sessionId, liveFeed.roster).records;
        }
        result.attendanceFetched += records.length;
        const present = new Set<string>();
        for (const att of records) {
          const n = isTrainerAttendee(att) ? null : normalizeAttendanceRecord(att);
          if (n?.isPresent && n.nric) present.add(String(n.nric).trim().toUpperCase());
        }
        result.ssgPresentBySession[localSessionUuid] = [...present];
        const claims: MarkClaims = new Map();
        for (const att of records) {
          if (await upsertSsgAttendanceRecord(run.uuid, localSessionUuid, att, claims)) result.attendanceUpserted++;
        }
      }
    } catch (attErr) {
      result.errors.push(`Session ${sessionId}: ${attErr instanceof Error ? attErr.message : 'unknown'}`);
    }

    if (pauseMs > 0) await sleep(pauseMs);
  }
  return result;
}

/**
 * Before an attendance sheet is built: copy the class's SSG e-attendance first, so the sheet shows
 * every learner SSG has (rule 2026-12-09). Only for a class in progress or ended in the last 7 days,
 * best effort and time-capped: the sheet is still built from what is saved if SSG is slow or down.
 */
export async function refreshRunSsgAttendanceForSheet(courseRunUuid: string, timeoutMs = 20000): Promise<void> {
  try {
    await refreshRun(courseRunUuid, timeoutMs);
  } catch (e: any) {
    console.warn('[attendance-sheet] SSG refresh skipped:', e?.message);
  }
}

async function refreshRun(courseRunUuid: string, timeoutMs: number): Promise<void> {
  const q = await pool.query(
    `SELECT cr.id AS uuid, cr.course_run_id AS ssg_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, cr.digital_attendance_id,
            (cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date) AS in_progress
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id = $1
        AND cr.course_run_id IS NOT NULL AND c.course_code IS NOT NULL
        AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date
        AND cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date - INTERVAL '7 days'
        AND (cr.class_status IS NULL OR cr.class_status::text NOT ILIKE 'cancelled')`,
    [courseRunUuid]
  );
  const r = q.rows[0];
  if (!r) return;
  const work = (async () => {
    const clients = await createSsgSyncClients();
    const res = await syncRunSsgAttendance(
      { uuid: r.uuid, ssgRunId: r.ssg_run_id, courseCode: r.course_code, digitalAttendanceId: r.digital_attendance_id, inProgress: !!r.in_progress },
      clients,
      { pauseMs: 200 },
    );
    if (res.errors.length) console.warn('[attendance-sheet] SSG refresh:', res.errors.slice(0, 3).join('; '));
  })();
  await Promise.race([work.catch(e => console.warn('[attendance-sheet] SSG refresh failed:', e?.message)), sleep(timeoutMs)]);
}
