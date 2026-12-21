import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { classesNeedingSheetSync, saveAttendanceSheetsToDrive } from '../../../lib/attendance/attendanceSheetDrive';
import { runStopRequested } from '../../../lib/sop/workflowStop';

/**
 * External API: Save Attendance Sheets to Google Drive
 *
 * SCHEDULE: hourly (Task Scheduler → "Save Attendance Sheets to Drive").
 *
 * For every class with attendance marked on a session today or yesterday, or a check-in, mark or
 * signature in the last few hours, saves the signed attendance sheet of each session, the combined
 * sheet and the workbook to the class's Assessment Summary Records folder
 * (lib/attendance/attendanceSheetDrive.ts). Unchanged files are skipped.
 *
 * POST /api/external/sync-attendance-sheets
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body (optional): { courseRunId?: uuid (one class), force?: true, hours?: number (default 3) }
 */

export interface SheetSyncSummary { classes: number; uploaded: number; unchanged: number; failed: string[] }

export async function runAutomation(opts: { courseRunId?: string; force?: boolean; hours?: number } = {}): Promise<SheetSyncSummary> {
  const ids = opts.courseRunId ? [opts.courseRunId] : await classesNeedingSheetSync(opts.hours || 3);
  const summary: SheetSyncSummary = { classes: ids.length, uploaded: 0, unchanged: 0, failed: [] };
  for (const id of ids) {
    if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
    try {
      const r = await saveAttendanceSheetsToDrive(id, { force: opts.force });
      summary.uploaded += r.uploaded.length;
      summary.unchanged += r.unchanged.length;
      for (const e of r.errors) summary.failed.push(`${id}: ${e}`);
    } catch (e) {
      summary.failed.push(`${id}: ${(e as Error).message}`);
    }
  }
  if (summary.failed.length > 0 && summary.uploaded === 0 && summary.unchanged === 0) {
    throw new Error(`Attendance sheets: ${summary.failed.length} failure(s): ${summary.failed.slice(0, 3).join('; ')}`);
  }
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  try {
    const summary = await runAutomation({
      courseRunId: typeof body.courseRunId === 'string' ? body.courseRunId : undefined,
      force: body.force === true,
      hours: Number(body.hours) || undefined,
    });
    return res.status(200).json({ success: summary.failed.length === 0, ...summary });
  } catch (err) {
    console.error('❌ sync-attendance-sheets error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
