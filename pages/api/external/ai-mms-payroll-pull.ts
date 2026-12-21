import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { runAiMmsPayrollPull } from '@lib/payroll/aiMmsPayrollPull';

/**
 * POST /api/external/ai-mms-payroll-pull   (x-api-key: the TMS service key)
 * Body: { dryRun?: boolean }  (default true: reports what it would create, writes nothing)
 * The pull job payroll_sanity_check makes for non-WSQ classes, by hand. See lib/payroll/aiMmsPayrollPull.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const dryRun = (req.body || {}).dryRun !== false;
  try {
    const outcome = await runAiMmsPayrollPull({ dryRun });
    return res.status(200).json({ success: true, data: outcome });
  } catch (err: any) {
    console.error('external/ai-mms-payroll-pull failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'ai-mms payroll pull failed' });
  }
}

export default withServiceAuth(handler);
