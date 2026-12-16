import type { NextApiRequest, NextApiResponse } from 'next';
import { CALENDAR_FEED_MODES, buildClassCalendarIcs, feedSignatureValid, type CalendarFeedMode } from '../../../lib/calendar/calendarFeedRule';
import { adminCalendarFeedDays, calendarFeedAllowed, calendarFeedSecret, calendarFeedTenantName } from '../../../lib/calendar/calendarFeed';

/**
 * PUBLIC: GET /api/public/calendar-feed?u=<user id>&m=admin&k=<signature>
 *
 * The Admin Calendar's subscription feed (iCalendar), behind its "Add all to Google
 * Calendar", "Apple or Outlook" and "Copy ICS link" buttons. Calendar apps fetch it with
 * no session, so the signature is the authentication (lib/calendar/calendarFeedRule.ts),
 * and the feed is served only while that user is still active staff. Class facts only,
 * no learner details. One way: TMS to the calendar app.
 */
const NAMES: Record<CalendarFeedMode, string> = { admin: 'Admin Calendar' };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end('Method not allowed');
  }
  const notFound = () => res.status(404).setHeader('Content-Type', 'text/plain; charset=utf-8').end('Calendar feed not found.');

  const { u, m, k } = req.query;
  const key = calendarFeedSecret();
  if (!key || !feedSignatureValid(key, u, m, k)) return notFound();
  const userId = u as string;
  const mode = m as CalendarFeedMode;
  if (!CALENDAR_FEED_MODES.includes(mode)) return notFound();

  try {
    if (!(await calendarFeedAllowed(userId, mode))) return notFound();
    const [days, tenant] = await Promise.all([adminCalendarFeedDays(), calendarFeedTenantName()]);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'tms').split(',')[0].trim().replace(/[^A-Za-z0-9.:-]/g, '');
    const ics = buildClassCalendarIcs({ calendarName: `${tenant ? `${tenant} ` : ''}${NAMES[mode]}`, host, days });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="classes.ics"');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(200).send(ics);
  } catch (error) {
    console.error('[calendar-feed] failed:', error instanceof Error ? error.message : error);
    return res.status(500).setHeader('Content-Type', 'text/plain; charset=utf-8').end('Calendar feed unavailable.');
  }
}
