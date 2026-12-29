import type { NextApiResponse } from 'next';
import pool from '@lib/db';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { isClassDay, parseStorefrontEdit } from '@lib/storefrontClass/storefrontClassRule';
import { applyStorefrontEdit } from '@lib/storefrontClass/storefrontClassEdit';
import { getStorefrontClass, listStorefrontClasses } from '@lib/storefrontClass/storefrontClassStore';

/**
 * Non-WSQ (C-code) classes on the Admin Calendar (rule: lib/storefrontClass/storefrontClassRule.ts).
 *   GET ?start=&end=      → { success, classes }  the classes with a day in the range (end not included)
 *   GET ?site=&runId=     → { success, class }
 *   POST { site, runId, action: 'update' | 'remove_learner' | 'remove_class', … }
 *        → { success, removed, notes, calendar }  the storefront applies it, then Google follows
 */
async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  const site = String((req.method === 'POST' ? req.body?.site : req.query.site) || '').trim().toLowerCase();
  const runId = Number(req.method === 'POST' ? req.body?.runId : req.query.runId);
  try {
    if (req.method === 'GET') {
      const { start, end } = req.query;
      if (isClassDay(start) && isClassDay(end)) return res.status(200).json({ success: true, classes: await listStorefrontClasses(start, end) });
      if (!site || !Number.isSafeInteger(runId)) return res.status(400).json({ success: false, error: 'start and end, or site and runId, are required' });
      const found = await getStorefrontClass(site, runId);
      return found ? res.status(200).json({ success: true, class: found }) : res.status(404).json({ success: false, error: 'This class is no longer on the Admin Calendar' });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }
    if (!site || !Number.isSafeInteger(runId) || runId <= 0) return res.status(400).json({ success: false, error: 'site and runId are required' });
    const { value, error } = parseStorefrontEdit(req.body);
    if (!value) return res.status(400).json({ success: false, error });
    const who = req.authUser?.isService ? null : (await pool.query(`SELECT email FROM app_user WHERE id = $1`, [req.authUser?.id])).rows[0]?.email;
    const done = await applyStorefrontEdit(site, runId, value, who || 'LMS');
    if (!done.ok) return res.status(done.status).json({ success: false, error: done.error });
    return res.status(200).json({ success: true, removed: done.removed, notes: done.notes, calendar: { ok: done.calendar.ok, note: done.calendar.note } });
  } catch (e: any) {
    console.error('admin/storefront-classes failed', e);
    return res.status(500).json({ success: false, error: 'The class could not be read or changed' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
