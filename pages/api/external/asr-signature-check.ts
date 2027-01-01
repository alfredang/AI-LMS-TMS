import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { runAsrSignatureCheck } from '../../../lib/assessment/asrSignatureCheck';

/**
 * External API: who has not signed the Assessment Summary Record on the class's last day (user request, 2027-01-01).
 *
 * SCHEDULE: 5 PM and 9 PM SGT (Scheduler → "Assessment Summary Record Signature Check", tenant opt-in); each
 * class is checked once, before its last session ends. Rule: lib/assessment/asrSignatureRule.ts.
 *
 * POST /api/external/asr-signature-check
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun       default true: report who has not signed, send nothing
 *                courseRunId  optional: one class only, whatever its date
 *                previewTo    optional: send to this address only (with dryRun false)
 */
export const runAutomation = () => runAsrSignatureCheck({ dryRun: false });

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  try {
    return res.status(200).json(await runAsrSignatureCheck({ dryRun, courseRunId: text(input.courseRunId), previewTo: text(input.previewTo) }));
  } catch (err) {
    console.error('❌ asr-signature-check error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
