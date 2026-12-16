import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { calendarFeedPathFor } from '../../../lib/calendar/calendarFeed';
import { CALENDAR_FEED_ROLES } from '../../../lib/calendar/calendarFeedRule';

/**
 * GET /api/calendar/feed-link
 *
 * The signed-in staff member's own Admin Calendar feed link (a path on this site), for the
 * Admin Calendar's "Add all to Google Calendar", "Apple or Outlook" and "Copy ICS link"
 * buttons. `path` is null when the server has no signing secret: the buttons are hidden.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const authUser = (req as AuthedApiRequest).authUser;
  if (!authUser || authUser.isService) {
    return res.status(400).json({ success: false, error: 'A calendar feed belongs to a signed-in user' });
  }
  return res.status(200).json({ success: true, path: calendarFeedPathFor(String(authUser.id), 'admin') });
}

export default withAuth(handler, { roles: CALENDAR_FEED_ROLES.admin });
