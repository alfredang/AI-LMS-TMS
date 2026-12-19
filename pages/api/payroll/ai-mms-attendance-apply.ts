import { NextApiRequest, NextApiResponse } from 'next';
import { requireRole } from '@lib/auth/requireRole';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { applyAiMmsAttendance } from '@lib/payroll/aiMmsAttendanceApply';

/**
 * POST /api/payroll/ai-mms-attendance-apply
 * Body: { manualIds: string[], dryRun?: boolean }   (dryRun defaults to true)
 * Applies the ai-mms learner count to the chosen pending non-WSQ payouts only.
 * The server recomputes every figure; the browser sends IDs, never numbers.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const authed = await requireRole(req, res, ['payroll', 'admin']);
  if (!authed) return;
  if (!(await requirePayrollEnabled(res))) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const key = (process.env.AI_MMS_COMPLETED_CLASSES_KEY || '').trim();
  if (!key) {
    return res.status(503).json({ success: false, error: 'AI_MMS_COMPLETED_CLASSES_KEY is not set' });
  }

  const body = req.body || {};
  const manualIds: unknown = body.manualIds;
  if (!Array.isArray(manualIds) || manualIds.some((x) => typeof x !== 'string')) {
    return res.status(400).json({ success: false, error: 'manualIds must be a list of payout IDs' });
  }
  const dryRun = body.dryRun !== false;

  try {
    const result = await applyAiMmsAttendance({ key, manualIds: manualIds as string[], dryRun, userId: authed.id });
    return res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    console.error('payroll/ai-mms-attendance-apply failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'ai-mms apply failed' });
  }
}
