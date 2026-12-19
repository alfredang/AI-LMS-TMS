import { NextApiRequest, NextApiResponse } from 'next';
import { requireRole } from '@lib/auth/requireRole';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { autoCreateFromAiMms } from '@lib/payroll/aiMmsAutoCreate';

/**
 * POST /api/payroll/ai-mms-auto-create   Body: { dryRun?: boolean }  (dryRun defaults to true)
 * Creates a pending payroll row for each ended non-WSQ ai-mms class that has attendance and
 * a trainer, once per class. Payroll still marks each one paid by hand.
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
  const priceKey = (process.env.AI_MMS_COURSE_PRICE_KEY || '').trim();
  if (!key || !priceKey) {
    return res.status(503).json({ success: false, error: 'AI_MMS_COMPLETED_CLASSES_KEY and AI_MMS_COURSE_PRICE_KEY must be set' });
  }

  const dryRun = (req.body || {}).dryRun !== false;
  try {
    const result = await autoCreateFromAiMms({ key, priceKey, dryRun, userId: authed.id });
    return res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    console.error('payroll/ai-mms-auto-create failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'ai-mms auto-create failed' });
  }
}
