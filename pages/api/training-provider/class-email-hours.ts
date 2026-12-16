import { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { cors } from '../../../lib/cors';
import { loadTenantClassHours, saveTenantClassHours } from '../../../lib/email/classEmailHours';

/** Class hours shown in the class emails (lib/email/classEmailHoursRule.ts). GET reads, PUT { startTime, endTime } saves. */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  await cors(req, res);
  try {
    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: await loadTenantClassHours() });
    }
    if (req.method === 'PUT') {
      const { startTime, endTime } = req.body || {};
      return res.status(200).json({ success: true, data: await saveTenantClassHours(String(startTime ?? ''), String(endTime ?? '')) });
    }
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (error) {
    return res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Failed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
