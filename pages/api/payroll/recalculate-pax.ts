import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { recalculatePendingPayoutPax } from '@lib/payroll/recalculatePendingPax';

/**
 * POST /api/payroll/recalculate-pax  { dryRun?: boolean }  (default dryRun: true)
 *
 * Puts every pending trainer payout on the actual pax: SSG-enrolled learners who
 * took e-attendance (lib/class/actualPaxRule.ts). Paid, cancelled and billed payouts
 * are left alone; see lib/payroll/recalculatePendingPax.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
  if (!(await requirePayrollEnabled(res))) return;
  try {
    const dryRun = req.body?.dryRun !== false;
    const result = await recalculatePendingPayoutPax({ dryRun });
    return res.status(200).json({ success: true, ...result });
  } catch (e: any) {
    console.error('[payroll] recalculate-pax failed:', e);
    return res.status(500).json({ success: false, error: e?.message || 'Recalculation failed' });
  }
}

export default withAuth(handler, { roles: ['payroll', 'admin'] });
