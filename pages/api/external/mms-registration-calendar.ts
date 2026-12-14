import type { NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '../../../lib/auth/withAuth';
import { markManualMmsCalendarCancellation, mmsCalendarStatus, runMmsRegistrationCalendar } from '../../../lib/calendar/mmsCalendarService';

/** POST {dryRun:true|false}. Preview is the default; execution also requires server ownership gates. */
async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    try { return res.json({success:true,...await mmsCalendarStatus()}); }
    catch { return res.status(503).json({success:false,error:'MMS Calendar status unavailable'}); }
  }
  if (req.method === 'PUT') {
    if (!req.authUser || req.authUser.isService) return res.status(403).json({ success: false, error: 'Staff session required' });
    const ids = req.body?.eventIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100
      || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
      || new Set(ids).size !== ids.length) {
      return res.status(400).json({ success: false, error: 'Invalid mapped event IDs' });
    }
    try {
      const result = await markManualMmsCalendarCancellation(ids);
      return res.status(result.success ? 200 : 409).json(result);
    } catch { return res.status(503).json({ success: false, error: 'Calendar cancellation markers unavailable' }); }
  }
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'GET, POST or PUT required' });
  if (req.body?.dryRun !== undefined && typeof req.body.dryRun !== 'boolean') return res.status(400).json({ success: false, error: 'dryRun must be boolean' });
  try {
    const report = await runMmsRegistrationCalendar({ dryRun: req.body?.dryRun !== false });
    return res.status(report.status === 'error' ? 503 : 200).json({ success: report.status !== 'error', ...report });
  } catch { return res.status(503).json({ success: false, error: 'MMS Calendar configuration or source unavailable' }); }
}
export default withAuth(handler, { roles: ['admin', 'developer'] });
