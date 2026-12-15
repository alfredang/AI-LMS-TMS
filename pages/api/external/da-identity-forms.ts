import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { sendDaIdentityForms } from '../../../lib/directApplicationIdentityRequest';

/**
 * External API: email the SWDA form to learners whose Direct Application has no NRIC / ID.
 *
 * Runs on its own after every scheduled Fetch & Enrol Direct Applications run. This route lets
 * staff or an agent preview it or run it between runs. Rule: lib/directApplicationIdentityRule.ts.
 *
 * POST /api/external/da-identity-forms
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun         default true: list who would be emailed, send nothing
 *                applicationId  optional: one application only
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await sendDaIdentityForms({
      dryRun,
      applicationId: typeof input.applicationId === 'string' && input.applicationId.trim() ? input.applicationId.trim() : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ da-identity-forms error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
