import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { readCalendarCheck, requestCalendarRecheck } from '@lib/calendar/calendarRecheck';

/**
 * Admin Calendar → class → Check Google Calendar. One class at a time.
 * GET  ?courseRunUuid=  how the class's last Google Calendar update went
 * POST { courseRunUuid } compare the class with Google again; the calendar worker writes what differs
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const id = String((req.method === 'GET' ? req.query.courseRunUuid : req.body?.courseRunUuid) || '');
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ success: false, error: 'courseRunUuid is required' });
  try {
    if (req.method === 'POST') {
      const user = (req as AuthedApiRequest).authUser;
      const answer = await requestCalendarRecheck(id.toLowerCase(), user?.isService ? 'service' : user?.id || 'staff');
      if (!answer.ok) return res.status(answer.status).json({ success: false, error: answer.error });
    }
    return res.status(200).json({ success: true, data: await readCalendarCheck(id.toLowerCase()) });
  } catch (error) {
    console.error('[calendar-recheck] failed', error instanceof Error ? error.message : 'unknown');
    return res.status(500).json({ success: false, error: 'The check could not be started. Try again' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
