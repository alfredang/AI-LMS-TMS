import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import {
  backfillSummaryRecordFolders,
  listSplitRenewedCourses,
  mergeRenewedCourseFolder,
} from '../../../lib/google-drive/classSummaryFolders';

export const config = { maxDuration: 600 };

/**
 * Class folder fixes (rule: lib/google-drive/classFolderRule.ts). Machine
 * callers only (x-api-key). Every action takes `dryRun`.
 *
 * POST { action: 'backfill', fromDate?: 'YYYY-MM-DD', courseRunIds?: string[] }
 *   Each class from fromDate onwards (and the named runs) gets its Assessment
 *   Summary Records folder; its signed ASRs and combined PDF move into it.
 * POST { action: 'merge-course-folder', courseCode, scope?: 'assessment-records' | 'all' }
 *   A renewed course's old-code Assessment Records (scope 'all': the whole
 *   folder) is merged into its new-code folder, or the old folder is renamed
 *   to the new code when there is none.
 * POST { action: 'list-split-courses' }
 *   Renewed courses that still have a folder under their old code.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const body = req.body || {};
  const dryRun = body.dryRun === true;
  try {
    if (body.action === 'backfill') {
      const fromDate = typeof body.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.fromDate) ? body.fromDate : undefined;
      const courseRunIds = Array.isArray(body.courseRunIds) ? body.courseRunIds.map(String) : [];
      if (!fromDate && courseRunIds.length === 0) return res.status(400).json({ success: false, error: 'fromDate or courseRunIds required' });
      const results = await backfillSummaryRecordFolders({ fromDate, courseRunIds, dryRun });
      const errors = results.reduce((n, r) => n + r.errors.length, 0);
      return res.status(200).json({ success: errors === 0, dryRun, classes: results.length, errors, results });
    }
    if (body.action === 'merge-course-folder') {
      if (typeof body.courseCode !== 'string' || !body.courseCode.trim()) return res.status(400).json({ success: false, error: 'courseCode required' });
      const scope = body.scope === 'all' ? 'all' : 'assessment-records';
      const result = await mergeRenewedCourseFolder(body.courseCode.trim(), { dryRun, scope });
      return res.status(200).json({ success: result.errors.length === 0, dryRun, result });
    }
    if (body.action === 'list-split-courses') {
      return res.status(200).json({ success: true, courses: await listSplitRenewedCourses() });
    }
    return res.status(400).json({ success: false, error: 'Unknown action' });
  } catch (e) {
    console.error('[class-summary-folders]', e);
    return res.status(500).json({ success: false, error: (e as Error).message });
  }
}

export default withServiceAuth(handler);
