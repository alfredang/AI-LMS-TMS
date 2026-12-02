import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { restoreStrayAssessmentFiles, type RestoreSummary } from '../../../lib/google-drive/assessmentFileHome';

/**
 * External API: Restore Stray Assessment Files
 *
 * SCHEDULE: hourly (Task Scheduler → "Restore Stray Assessment Files").
 *
 * Every assessment record belongs in
 *   <course folder> / Assessment Records / <class folder> / <learner folder>.
 * When a trainer removes a learner's upload from that folder, Google Drive
 * drops the file in the root of the app account's My Drive (the trainer does
 * not own it, so Drive cannot trash it). This job moves such files back.
 *
 * POST /api/external/restore-stray-assessment-files
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query (all optional):
 *   mode    'root' (default): recorded files loose in My Drive
 *           'recent': every recorded file of the last `days` days, wherever it is
 *   days    'recent' mode window, default 30
 *   dryRun  true: report what would move, move nothing
 */

export async function runAutomation(): Promise<RestoreSummary> {
  const summary = await restoreStrayAssessmentFiles({ mode: 'root' });
  if (summary.failed > 0) {
    throw new Error(`Restore stray assessment files: ${summary.failed} file(s) could not be moved back (${summary.restored} restored)`);
  }
  return summary;
}

const isTrue = (v: unknown) => v === true || v === 'true' || v === '1';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  try {
    const summary = await restoreStrayAssessmentFiles({
      mode: input.mode === 'recent' ? 'recent' : 'root',
      days: Number(input.days) || undefined,
      dryRun: isTrue(input.dryRun),
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ restore-stray-assessment-files error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
