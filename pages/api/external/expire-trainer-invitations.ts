import type { NextApiRequest, NextApiResponse } from 'next';
import { runInvitationExpiry } from '../../../lib/trainers/expireTrainerInvitations';

/**
 * External API — Expire Unanswered Trainer Invitations (user rule, 2026-12-17)
 *
 * SCHEDULE: daily 9:30 AM SGT (scheduler task `expire_trainer_invitations`).
 * A trainer who has not accepted or declined within a week (7 days after the day it was sent) loses
 * the invitation, and once nobody of the stage is left the next stage is invited at once
 * (lib/trainers/invitationStageRule.ts).
 *
 * POST /api/external/expire-trainer-invitations   { dryRun?: boolean }  (default false, as the job calls it)
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 */
export async function runAutomation() {
  return runInvitationExpiry();
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const validKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!validKey) return res.status(500).json({ success: false, error: 'API key not configured on server' });
  if (req.headers['x-api-key'] !== validKey) return res.status(401).json({ success: false, error: 'Invalid or missing API key' });
  try {
    const dryRun = req.body?.dryRun === true || req.body?.dryRun === 'true';
    return res.status(200).json({ success: true, ...(await runInvitationExpiry({ dryRun })) });
  } catch (err) {
    console.error('❌ expire-trainer-invitations error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}
