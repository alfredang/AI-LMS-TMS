import type { NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { changeManualClassStatus } from '@lib/class/classStatusService';

async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed' });
  if (!req.authUser || req.authUser.isService) return res.status(403).json({ error: 'Staff sign-in required' });
  try {
    const result = await changeManualClassStatus(req.body, req.authUser.id);
    return res.status(result.code).json(result);
  } catch (error) {
    console.error('[manual-class-status] Save failed', error);
    return res.status(500).json({ error: 'Unable to verify the change. Refresh the class before retrying.' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
