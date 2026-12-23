import type { NextApiRequest, NextApiResponse } from 'next';
import { runDataSanitisation, type SanitiseSummary } from '../../../lib/security/dataSanitisation';

/**
 * POST /api/external/auto-sanitise-data (x-api-key) — the Data Sanitisation Agentic Flow
 * (Agentic Workflows → Security; lib/security/dataSanitisation.ts).
 *
 * Body `{ dryRun }`, default true: counts, per table, the learner rows older than the window that may still
 * hold a full NRIC or phone number, and changes nothing. `{ dryRun: false }` masks them (cannot be undone).
 * The Scheduler job `auto_sanitise_data` (Sunday 2 AM SGT) and the admin Run Once call runAutomation().
 */
export async function runAutomation(): Promise<SanitiseSummary> {
  return runDataSanitisation({ dryRun: false });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

  const apiKey = req.headers['x-api-key'];
  const validKey = process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT;
  if (!validKey) {
    console.error('❌ EXTERNAL_API_KEY_FOR_CLAWDBOT is not configured');
    return res.status(500).json({ success: false, error: 'API key not configured on server' });
  }
  if (!apiKey || apiKey !== validKey) return res.status(401).json({ success: false, error: 'Invalid or missing API key' });

  try {
    const dryRun = req.body?.dryRun !== false;
    const budgetMinutes = Number(req.body?.budgetMinutes) > 0 ? Math.min(Number(req.body.budgetMinutes), 40) : undefined;
    return res.status(200).json(await runDataSanitisation({ dryRun, budgetMinutes }));
  } catch (err) {
    console.error('❌ auto-sanitise-data error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}
