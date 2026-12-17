import type { NextApiRequest, NextApiResponse } from 'next';
import { releaseUnacceptedDefaultTrainers } from '../../../lib/trainers/releaseUnacceptedDefaultTrainers';

/**
 * External API — Release default trainers who never accepted (user rule, 2026-12-18)
 *
 * The default trainer is listed on a class only after accepting its invitation. Takes the course's
 * default trainer off every class that has not started and that they were put on without accepting
 * (TPGateway, TMS, Google Calendar guest list with no notice), then invites them, so the class stays
 * vacant until they accept. Rule: lib/trainers/defaultTrainerAcceptRule.ts.
 *
 * POST /api/external/release-default-trainers
 *   { dryRun?: boolean (default true), courseRunId?: string, fromDate?: 'YYYY-MM-DD', limit?: number }
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const validKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!validKey) return res.status(500).json({ success: false, error: 'API key not configured on server' });
  if (req.headers['x-api-key'] !== validKey) return res.status(401).json({ success: false, error: 'Invalid or missing API key' });
  try {
    const b = req.body || {};
    const dryRun = !(b.dryRun === false || b.dryRun === 'false');
    const result = await releaseUnacceptedDefaultTrainers({
      dryRun,
      courseRunId: b.courseRunId ? String(b.courseRunId) : undefined,
      fromDate: b.fromDate ? String(b.fromDate) : undefined,
      limit: b.limit ? Number(b.limit) : undefined,
    });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    console.error('❌ release-default-trainers error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}
