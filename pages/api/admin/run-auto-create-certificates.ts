import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runAutomation } from '../../api/external/auto-create-certificates';

/**
 * POST /api/admin/run-auto-create-certificates
 * Admin "Run Now" trigger for the Auto Create Certificates cron.
 *
 * A run that finished (it has a runId) answers 200 with its full payload, also when some
 * learners failed: then `success` is false, `error` says how many failed and `stats` carries
 * the counts, so the page shows the message and the log holds each learner. A run skipped
 * because another is in progress answers 409; only a crash or a run that could not process
 * at all is 500.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const result: Record<string, unknown> & { success: boolean } = await runAutomation();
    if (result.success || 'runId' in result) return res.status(200).json(result);
    if (typeof result.message === 'string' && /already in progress/i.test(result.message)) {
      return res.status(409).json({ ...result, error: result.message });
    }
    return res.status(500).json(result);
  } catch (err) {
    console.error('run-auto-create-certificates error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Unknown error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
