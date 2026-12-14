import type { NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '../../../lib/auth/withAuth';
import { confirmExistingMmsCalendarApplications, markManualMmsCalendarCancellation, mmsCalendarStatus, runMmsRegistrationCalendar } from '../../../lib/calendar/mmsCalendarService';

const timestamp = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value.replace(' ', 'T') + 'Z')) && new Date(value.replace(' ', 'T') + 'Z').toISOString().slice(0, 19).replace('T', ' ') === value;
const itemId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** POST {dryRun:true|false}. Preview is the default; execution also requires server ownership gates. */
async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    try { return res.json({success:true,...await mmsCalendarStatus()}); }
    catch { return res.status(503).json({success:false,error:'MMS Calendar status unavailable'}); }
  }
  if (req.method === 'PUT') {
    if (!req.authUser || req.authUser.isService) return res.status(403).json({ success: false, error: 'Staff session required' });
    if (req.body?.action === 'confirm-existing-applications') {
      const { placedBefore, after, through, throughItemId, applyItemIds } = req.body;
      if (!timestamp(placedBefore) || placedBefore >= new Date().toISOString().slice(0, 19).replace('T', ' ')
        || !timestamp(after?.modifiedAt) || !itemId(after?.itemId)
        || (through !== undefined || throughItemId !== undefined) && (!timestamp(through) || !itemId(throughItemId) || throughItemId < after.itemId)
        || applyItemIds !== undefined && (!timestamp(through) || !Array.isArray(applyItemIds) || applyItemIds.length < 1 || applyItemIds.length > 20
          || applyItemIds.some(id => !itemId(id) || id <= after.itemId || id > throughItemId) || new Set(applyItemIds).size !== applyItemIds.length)) {
        return res.status(400).json({ success: false, error: 'Invalid application confirmation scope' });
      }
      try {
        const result = await confirmExistingMmsCalendarApplications({ placedBefore, after, through, throughItemId, applyItemIds });
        return res.status(result.success ? 200 : 409).json(result);
      } catch { return res.status(503).json({ success: false, error: 'Application confirmation unavailable' }); }
    }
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
