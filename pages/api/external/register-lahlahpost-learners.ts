import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { registerLahLahPostClassLearners } from '../../../lib/lahlahPost/registerLearners';

/**
 * External API: free LahLah Post accounts for the learners of current and upcoming classes of courses that
 * use LahLah Post (rule: lib/lahlahPost/lahlahPostRule.ts). The scheduler job `register_lahlahpost_learners`
 * runs it four times a day.
 *
 * POST /api/external/register-lahlahpost-learners
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun  default true: count the learners not registered yet, send nothing
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const dryRun = req.body?.dryRun ?? req.query.dryRun;
  try {
    const summary = await registerLahLahPostClassLearners({ dryRun: !(dryRun === false || dryRun === 'false' || dryRun === '0') });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ register-lahlahpost-learners error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
