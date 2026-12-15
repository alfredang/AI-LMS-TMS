import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { checkSopFlowStatuses, type SopFlowCheckSummary } from '../../../lib/sop/sopFlowStatus';

/**
 * External API: SOP workflow status check.
 *
 * SCHEDULE: every hour (Task Scheduler → "Workflow Status Check", tenant opt-in).
 * Reads whether each SOP workflow is Active, Inactive or Stopped (lib/sop/sopFlowStatusRule.ts) and,
 * for a Stopped one, emails the admin once a day for the same cause. Wording, To and Cc: Training
 * Provider → Templates → Order Enrolment Emails → Workflow stopped alert. Changes nothing.
 *
 * POST /api/external/sop-flow-status
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun     default true: report the statuses, send nothing
 *                previewTo  optional: send the alert wording to this address only (with dryRun false)
 */
export async function runAutomation(): Promise<SopFlowCheckSummary> {
  return checkSopFlowStatuses({ dryRun: false });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const summary = await checkSopFlowStatuses({
      dryRun,
      previewTo: typeof input.previewTo === 'string' && input.previewTo.trim() ? input.previewTo.trim() : undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ sop-flow-status error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
