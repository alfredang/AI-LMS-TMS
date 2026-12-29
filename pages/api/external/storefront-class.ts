import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { parseStorefrontClass, parseStorefrontKey, storefrontCalendarAction, storefrontGuests } from '@lib/storefrontClass/storefrontClassRule';
import { removeStorefrontClass, saveStorefrontClass } from '@lib/storefrontClass/storefrontClassStore';

/**
 * A non-WSQ (C-code) class of the storefront, for the Admin Calendar and then Google Calendar
 * (user request, 2026-12-28; rule: lib/storefrontClass/storefrontClassRule.ts).
 *
 * TRIGGER: ai-mms sends the class the moment it changes (a registration, a trainer who accepts, an
 * edit), and again later while `calendar.ok` is false. No scheduled job here.
 *
 * POST /api/external/storefront-class   (x-api-key: the LMS service key)
 *   Body: dryRun  default true: check the class and change nothing
 *         action  'save' (default): `class` is the whole class as it is now
 *                 'remove': the class is gone; `class` needs site, runId, classId, version, eventIds
 *   Answer: 200 { success, dryRun, stale, calendar: { ok, note, eventIds: { date: id }, meetLink, skipped? } }
 *               skipped = Google was not asked, so eventIds and meetLink say nothing
 *           400 { success: false, errors } for a class that cannot be read, or a funded (TGS-) one
 *   Safe to repeat. An older copy (`version`) than the one held changes nothing and answers stale.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const body = req.body || {};
  const dryRun = body.dryRun !== false;
  try {
    if (body.action === 'remove') {
      const key = parseStorefrontKey(body.class);
      const version = Number(body.class?.version);
      if (!key || !Number.isSafeInteger(version) || version <= 0) {
        return res.status(400).json({ success: false, errors: ['class.site, runId, classId and version are required'] });
      }
      if (dryRun) return res.status(200).json({ success: true, dryRun: true, action: 'remove', class: key });
      const eventIds = Object.values(body.class.eventIds || {}).map(String).filter(Boolean).slice(0, 100);
      return res.status(200).json({ success: true, dryRun: false, ...(await removeStorefrontClass({ ...key, version, eventIds })) });
    }
    const { value, errors } = parseStorefrontClass(body.class);
    if (!value) return res.status(400).json({ success: false, errors });
    if (dryRun) {
      return res.status(200).json({
        success: true, dryRun: true, action: 'save', classId: value.classId, days: value.days,
        learners: value.learners.length, guests: storefrontGuests(value).length, googleCalendar: storefrontCalendarAction(value),
      });
    }
    return res.status(200).json({ success: true, dryRun: false, ...(await saveStorefrontClass(value)) });
  } catch (e: any) {
    console.error('external/storefront-class failed', e);
    return res.status(500).json({ success: false, error: e?.message || 'The class could not be saved' });
  }
}

export default withServiceAuth(handler);
