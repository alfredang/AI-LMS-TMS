import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';

// Older clients must refresh before performing a trainer reset.
async function handler(_req: NextApiRequest, res: NextApiResponse) {
  return res.status(410).json({ success: false, error: 'Refresh and use the shared class status control.' });
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
