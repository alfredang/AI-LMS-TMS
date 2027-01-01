import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { loadMyEvents } from '../../../lib/calendar/myEvents';
import { isUuid } from '../../../lib/calendar/myEventsQuery';
import { loadStorefrontClassDays } from '../../../lib/calendar/storefrontClassDays';

/**
 * GET /api/calendar/my-events?role=trainer|learner&start=YYYY-MM-DD&end=YYYY-MM-DD[&fresh=1][&storefront=1]
 *
 * Session-day events for the AUTHENTICATED user's own classes (Learner and Trainer
 * Calendars). One event per (course run, day with >=1 session), like the admin calendar,
 * but scoped to the caller:
 *   - trainer: runs assigned via course_run_trainer, the legacy scalars, or a
 *     per-session trainer override
 *   - learner: runs the user is a member of (classMemberSql, the one
 *     "who is in this class" rule)
 *
 * Both roles follow lib/calendar/myCalendarRule.ts: Confirmed classes only, past,
 * current and upcoming; a past class only when it really ran (calendarClassRanSql). Each
 * event carries the venue, Google Meet link and mode of training as well as the course run
 * ID, title and code.
 *
 * The query and its server cache live in lib/calendar/myEvents.ts (30 s per user and
 * window; `fresh=1` skips it). The answer's X-Calendar-Cache header says hit or miss.
 *
 * `storefront=1` (trainer only; off by default, so the calendars are unchanged) adds the
 * trainer's non-WSQ classes from the storefront, marked `source: 'mms'`, and
 * `data.storefront`: 'ok', or 'unavailable' when the storefront was not read, so a caller
 * never takes missing classes for cancelled ones. Rule: lib/calendar/storefrontClassDays.ts.
 */

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { start, end, role } = req.query;
  if (typeof start !== 'string' || !isoDateRegex.test(start)) {
    return res.status(400).json({ success: false, error: 'start must be YYYY-MM-DD' });
  }
  if (typeof end !== 'string' || !isoDateRegex.test(end)) {
    return res.status(400).json({ success: false, error: 'end must be YYYY-MM-DD' });
  }
  if (role !== 'trainer' && role !== 'learner') {
    return res.status(400).json({ success: false, error: "role must be 'trainer' or 'learner'" });
  }

  const authUser = (req as AuthedApiRequest).authUser;
  // Service callers (x-api-key) must say whose calendar they want; users get their own.
  const userId = authUser?.isService ? String(req.query.userId || '') : String(authUser?.id || '');
  if (!userId) {
    return res.status(400).json({ success: false, error: 'userId is required for service callers' });
  }
  if (!isUuid(userId)) {
    return res.status(400).json({ success: false, error: 'userId must be a user id (uuid)' });
  }

  try {
    const { events, cached } = await loadMyEvents({ userId, role, start, end }, { fresh: req.query.fresh === '1' });
    res.setHeader('X-Calendar-Cache', cached ? 'hit' : 'miss');
    if (role === 'trainer' && req.query.storefront === '1') {
      const days = await loadStorefrontClassDays(userId, start, end, { fresh: req.query.fresh === '1' });
      return res.status(200).json({
        success: true,
        data: { events: [...events, ...(days || [])], storefront: days ? 'ok' : 'unavailable' },
      });
    }
    return res.status(200).json({ success: true, data: { events } });
  } catch (error) {
    console.error('[my-events] Database error:', error);
    return res.status(500).json({ success: false, error: 'Failed to fetch calendar events' });
  }
}

export default withAuth(handler);
