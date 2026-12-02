import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '../../../lib/auth/withAuth';
import { mmsCalendarStatus, runMmsRegistrationCalendar } from '../../../lib/calendar/mmsCalendarService';

/** POST {dryRun:true|false}. Preview is the default; execution also requires server ownership gates. */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    try { return res.json({success:true,...await mmsCalendarStatus()}); }
    catch { return res.status(503).json({success:false,error:'MMS Calendar status unavailable'}); }
  }
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'GET or POST required' });
  if (req.body?.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') return res.status(400).json({ success: false, error: 'dryRun must be boolean' });
  try {
    const report = await runMmsRegistrationCalendar({ dryRun: req.body?.dryRun !== false });
    return res.status(report.status === 'error' ? 503 : 200).json({ success: report.status !== 'error', ...report });
  } catch { return res.status(503).json({ success: false, error: 'MMS Calendar configuration or source unavailable' }); }
}
export default withAuth(handler, { roles: ['admin', 'developer'] });
