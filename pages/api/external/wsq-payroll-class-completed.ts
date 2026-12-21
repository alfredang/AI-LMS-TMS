import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { runWsqPayrollClassCompleted } from '@lib/payroll/wsqPayoutCreate';

/**
 * POST /api/external/wsq-payroll-class-completed   (x-api-key: the TMS service key)
 * Body: { dryRun?: boolean, days?: number }
 *   dryRun defaults to true: it lists the payroll records it would make and writes nothing.
 *   days   how far back to look by class end date (default 7).
 * The run the class trigger makes when a class's last session ends (wsqClassCompletedTrigger.ts),
 * by hand: one Pending trainer payout per completed, Confirmed TMS class and trainer on it.
 * See lib/payroll/wsqPayoutCreate.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const body = req.body || {};
  const dryRun = body.dryRun !== false;
  const days = body.days === undefined || body.days === null ? undefined : Number(body.days);
  try {
    const outcome = await runWsqPayrollClassCompleted({ dryRun, days });
    return res.status(200).json({ success: true, data: outcome });
  } catch (err: any) {
    console.error('external/wsq-payroll-class-completed failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'payroll run failed' });
  }
}

export default withServiceAuth(handler);
