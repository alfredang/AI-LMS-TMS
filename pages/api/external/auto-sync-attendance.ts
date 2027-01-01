import { isServiceRequest } from '@lib/auth/serviceKey';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { createSsgSyncClients, syncRunSsgAttendance } from '../../../lib/ssg/syncRunSsgAttendance';
import { RUN_COURSE_CODE_SQL } from '../../../lib/courseCode';
import { runStopRequested } from '../../../lib/sop/workflowStop';

// Fail closed: accept server-side secrets only. NEXT_PUBLIC_* values are baked
// into the public JS bundle and must never act as an API key; with no key
// configured, a per-boot random UUID makes every comparison fail.
const SCHEDULER_SECRET =
  process.env.SCHEDULER_SECRET ||
  process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT ||
  globalThis.crypto.randomUUID();

const g = globalThis as unknown as { __autoSyncAttendanceRunning?: boolean };
if (g.__autoSyncAttendanceRunning === undefined) g.__autoSyncAttendanceRunning = false;

/**
 * Copies SSG e-attendance into Manual Attendance (rule: lib/attendance/ssgTickRule.ts).
 *   'daily' (job auto_sync_attendance, 6 PM): every class in progress or ended in the last 7 days.
 *   'live'  (job sync_ssg_attendance_live, hourly in class hours): every class in progress today.
 * Only sessions that have started are read; a manual mark is never changed.
 */
export async function runAutomation(mode: 'daily' | 'live' = 'daily') {
    if (g.__autoSyncAttendanceRunning) {
        console.warn('[auto-sync-attendance] Another run is already in progress — skipping.');
        return { success: false, message: 'Skipped — another run is already in progress' };
    }
    g.__autoSyncAttendanceRunning = true;

    try {
        console.log(`[auto-sync-attendance] Starting ${mode} run at ${new Date().toISOString()}`);

        const result = {
            mode,
            courseRunsProcessed: 0,
            sessionsFetched: 0,
            sessionsSynced: 0,
            attendanceFetched: 0,
            attendanceUpserted: 0,
            errors: [] as string[],
            // Classes SSG has no sessions for (2026-12-22): a note for staff, not a failure of the whole run.
            staffNotes: [] as string[],
        };

        // A multi-day class is synced while it runs, not only after its last day (2026-12-09).
        const runsQuery = await pool.query(`
            SELECT cr.id AS uuid, cr.course_run_id AS ssg_run_id, ${RUN_COURSE_CODE_SQL} AS course_code, cr.digital_attendance_id,
                   (cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date) AS in_progress
            FROM course_run cr
            JOIN course c ON c.id = cr.course_id
            WHERE cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date
              AND cr.end_date >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
                                 - (CASE WHEN $1 = 'live' THEN INTERVAL '0 days' ELSE INTERVAL '7 days' END)
              AND (cr.class_status IS NULL OR cr.class_status::text NOT ILIKE 'cancelled')
              AND cr.course_run_id IS NOT NULL
              AND c.course_code IS NOT NULL
        `, [mode]);

        if (runsQuery.rows.length === 0) {
            console.log(`[auto-sync-attendance] No eligible course runs (${mode}).`);
            return { success: true, ...result, message: 'No eligible course runs found' };
        }

        const clients = await createSsgSyncClients('app1');

        for (const run of runsQuery.rows) {
            if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
            result.courseRunsProcessed++;
            try {
                const r = await syncRunSsgAttendance({
                    uuid: run.uuid,
                    ssgRunId: run.ssg_run_id,
                    courseCode: run.course_code,
                    digitalAttendanceId: run.digital_attendance_id,
                    inProgress: !!run.in_progress,
                }, clients);
                result.sessionsFetched += r.sessionsFetched;
                result.sessionsSynced += r.sessionsSynced;
                result.attendanceFetched += r.attendanceFetched;
                result.attendanceUpserted += r.attendanceUpserted;
                // "Not Found" for a class's sessions means SSG has none for that run (a data question for staff).
                // It is reported once, as a note; the other classes are still synced and the run is not a failure.
                for (const e of r.errors) {
                    if (/fetch sessions: not found/i.test(e)) result.staffNotes.push(`${e} (check this class on TPGateway)`);
                    else result.errors.push(e);
                }
            } catch (runErr) {
                result.errors.push(`CourseRun ${run.ssg_run_id} unexpected error: ${runErr instanceof Error ? runErr.message : 'unknown'}`);
            }
        }

        console.log(`[auto-sync-attendance] Run completed. Stats:`, result);
        return { success: true, ...result };
    } catch (error: any) {
        console.error('[auto-sync-attendance] Fatal Error:', error);
        return { success: false, message: 'Internal processing error', error: error.message };
    } finally {
        g.__autoSyncAttendanceRunning = false;
    }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, message: 'Method not allowed' });
    }

    const { authKey } = req.body;
    if (authKey !== SCHEDULER_SECRET && !isServiceRequest(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    const mode = (req.body?.mode ?? req.query?.mode) === 'live' ? 'live' : 'daily';
    const result = await runAutomation(mode);
    if (result.success) {
        return res.status(200).json(result);
    } else {
        return res.status(500).json(result);
    }
}
