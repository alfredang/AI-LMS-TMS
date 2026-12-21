import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { listClassChanges } from '@lib/reschedule/storefrontClassChange';

/**
 * Admin → Reschedule & Cancel → Learner requests (lib/reschedule/storefrontClassChangeRule.ts).
 *
 * GET  /api/admin/storefront-class-changes?kind=reschedule|withdrawal&limit=200
 *      → { success, requests: [...] } newest first.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      const kind = req.query.kind === 'reschedule' || req.query.kind === 'withdrawal' ? req.query.kind : null;
      const limit = Number(req.query.limit) || 200;
      return res.status(200).json({ success: true, requests: await listClassChanges({ kind, limit }) });
    }
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err: any) {
    console.error('admin/storefront-class-changes failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'failed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
