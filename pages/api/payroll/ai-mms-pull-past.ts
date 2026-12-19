import { NextApiRequest, NextApiResponse } from 'next';
import { requireRole } from '@lib/auth/requireRole';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { runAiMmsPayrollPull } from '@lib/payroll/aiMmsPayrollPull';

/**
 * POST /api/payroll/ai-mms-pull-past   Body: { dryRun?: boolean }  (dryRun defaults to true)
 * One-off back-fill: creates a pending payroll row for every ended non-WSQ ai-mms class with
 * no lower date limit (the nightly job looks back 7 days). Rows already in payroll are skipped.
 * Payroll still marks each one paid by hand.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const authed = await requireRole(req, res, ['payroll', 'admin']);
  if (!authed) return;
  if (!(await requirePayrollEnabled(res))) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const dryRun = (req.body || {}).dryRun !== false;
  try {
    const outcome = await runAiMmsPayrollPull({ dryRun, lookbackDays: null });
    return res.status(200).json({ success: true, data: outcome });
  } catch (err: any) {
    console.error('payroll/ai-mms-pull-past failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'ai-mms pull failed' });
  }
}
