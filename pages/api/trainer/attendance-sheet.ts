import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { buildAttendanceWorkbook, buildSignedSheetPdf, loadSheetData, pdfFileName, xlsxFileName } from '../../../lib/attendance/attendanceSheet';
import { saveAttendanceSheetsToDrive } from '../../../lib/attendance/attendanceSheetDrive';
import { refreshRunSsgAttendanceForSheet } from '../../../lib/ssg/syncRunSsgAttendance';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Manual Attendance sheets of a class (E-Attendance page), for the class's trainers and staff.
 *
 * GET  ?courseRunId=&format=pdf|xlsx[&sessionId=]
 *      pdf:  the signed attendance sheet (ai-mms layout), every session or one session
 *      xlsx: one session's sheet, or every session (Summary + one sheet per session)
 *      Both first copy the class's SSG e-attendance into Manual Attendance (in progress or ended ≤ 7 days).
 * POST { courseRunId, force? } → save the per-session sheets, the combined sheet and the workbook
 *      to the class's Assessment Summary Records folder on Google Drive → { folderUrl, uploaded, unchanged, errors }
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  const courseRunId = String((req.method === 'GET' ? req.query.courseRunId : req.body?.courseRunId) || '').trim();
  if (!UUID_RE.test(courseRunId)) return res.status(400).json({ success: false, error: 'courseRunId is required' });
  if (!(await requireCourseRunTrainer(user, res, courseRunId))) return;

  try {
    if (req.method === 'GET') {
      const format = String(req.query.format || 'pdf');
      const sessionId = String(req.query.sessionId || '').trim() || null;
      if (sessionId && !UUID_RE.test(sessionId)) return res.status(400).json({ success: false, error: 'Invalid sessionId' });
      // Copy the class's SSG e-attendance first, so a learner SSG has is not printed Absent
      // (best effort, time-capped; lib/attendance/ssgTickRule.ts)
      await refreshRunSsgAttendanceForSheet(courseRunId);
      const d = await loadSheetData(courseRunId);
      if (!d) return res.status(404).json({ success: false, error: 'Class not found' });
      const session = sessionId ? d.sessions.find(s => s.id === sessionId) || null : null;
      if (sessionId && !session) return res.status(404).json({ success: false, error: 'Session not found' });

      let bytes: Buffer;
      let name: string;
      let mime: string;
      if (format === 'xlsx') {
        bytes = await buildAttendanceWorkbook(d, sessionId);
        name = xlsxFileName(d, session);
        mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      } else if (format === 'pdf') {
        bytes = await buildSignedSheetPdf(d, sessionId ? [sessionId] : null);
        name = pdfFileName(d, session);
        mime = 'application/pdf';
      } else {
        return res.status(400).json({ success: false, error: 'format must be pdf or xlsx' });
      }
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(bytes);
    }

    if (req.method === 'POST') {
      const r = await saveAttendanceSheetsToDrive(courseRunId, { force: req.body?.force === true });
      return res.status(r.errors.length && !r.uploaded.length && !r.unchanged.length ? 502 : 200).json({ success: r.errors.length === 0, ...r });
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err: any) {
    console.error('[attendance-sheet] failed:', err?.message);
    return res.status(500).json({ success: false, error: err?.message || 'Could not build the attendance sheet' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
