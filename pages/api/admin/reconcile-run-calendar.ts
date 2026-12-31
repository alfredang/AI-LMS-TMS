import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { reconcileRunCalendar } from '../../../lib/calendar/reconcileRunCalendar';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const { courseRunId } = req.body || {};
  if (!courseRunId) return res.status(400).json({ success: false, error: 'courseRunId is required' });
  return res.status(200).json({ success: true, resolutionApplied: null, ...await reconcileRunCalendar(courseRunId) });
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
