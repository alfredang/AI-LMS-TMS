import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { googleGuestAnswers, type GuestQuestion } from '../../../lib/enrolment/enrolmentTicks';

const MAX_ROWS = 100;

/**
 * POST /api/admin/enrolment-google-guests { rows: [{ key, run, email }], fresh? }
 * The GC tick of Upcoming and New Enrolment: is the learner a guest of the class's Google Calendar event?
 * `run` is the class's id or course run ID; answers { [key]: { state, missing } }
 * (lib/enrolment/enrolmentTicksRule.ts). Only reads Google, changes nothing, and returns no guest's email.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input: unknown[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (input.length > MAX_ROWS) return res.status(400).json({ success: false, error: `At most ${MAX_ROWS} rows at a time` });
  const rows: GuestQuestion[] = input
    .map((r: any) => ({ key: String(r?.key || '').slice(0, 64), run: String(r?.run || '').trim().slice(0, 64), email: String(r?.email || '').trim().slice(0, 254) }))
    .filter((r) => r.key && r.run);
  try {
    return res.status(200).json({ success: true, guests: await googleGuestAnswers(rows, req.body?.fresh === true) });
  } catch (error) {
    console.error('[enrolment-google-guests]', error);
    return res.status(500).json({ success: false, error: 'Google Calendar could not be read' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
