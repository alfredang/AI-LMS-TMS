import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { runPayrollSanityCheck } from '@lib/payroll/payrollSanityCheck';

/**
 * POST /api/external/payroll-sanity-check   (x-api-key: the TMS service key)
 * Body: { dryRun?: boolean, days?: number }
 *   dryRun defaults to true: it lists the completed classes that are not in payroll and
 *          writes nothing.
 *   days   how far back to look by class end date (default 7).
 * The same run as Scheduler job payroll_sanity_check: every class that completed in the last
 * days, funded (TMS) and non-WSQ (ai-mms), is checked against payroll and the missing ones
 * are added. See lib/payroll/payrollSanityCheck.ts.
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
    const outcome = await runPayrollSanityCheck({ dryRun, days });
    return res.status(200).json({ success: true, data: outcome });
  } catch (err: any) {
    console.error('external/payroll-sanity-check failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'payroll sanity check failed' });
  }
}

export default withServiceAuth(handler);
