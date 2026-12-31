import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { recalculatePendingPayoutPax } from '@lib/payroll/recalculatePendingPax';

/**
 * POST /api/payroll/recalculate-pax  { dryRun?: boolean }  (default dryRun: true)
 *
 * Puts every pending trainer payout on the payroll pax: the attendees per session of the
 * class, after copying its SSG e-attendance (lib/payroll/payrollPaxRule.ts). Paid, cancelled and billed payouts
 * are left alone; see lib/payroll/recalculatePendingPax.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed' });
  if (!(await requirePayrollEnabled(res))) return;
  try {
    const dryRun = req.body?.dryRun !== false;
    // sync: copy each pending class's SSG e-attendance first (lib/payroll/payrollPaxSync.ts).
    // month (YYYY-MM, optional): only the classes that ended in that month.
    const month = typeof req.body?.month === 'string' ? req.body.month : undefined;
    const result = await recalculatePendingPayoutPax({ dryRun, sync: true, month });
    return res.status(200).json({ success: true, ...result });
  } catch (e: any) {
    console.error('[payroll] recalculate-pax failed:', e);
    return res.status(500).json({ success: false, error: e?.message || 'Recalculation failed' });
  }
}

export default withAuth(handler, { roles: ['payroll', 'admin'] });
