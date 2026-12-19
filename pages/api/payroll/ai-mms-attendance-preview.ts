import { NextApiRequest, NextApiResponse } from 'next';
import { requireRole } from '@lib/auth/requireRole';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';
import { previewAiMmsAttendance } from '@lib/payroll/aiMmsAttendancePreview';

/**
 * GET /api/payroll/ai-mms-attendance-preview — what the non-WSQ attendance pull WOULD
 * change in pending payroll rows. Read only: it writes nothing and changes no payout.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const authed = await requireRole(req, res, ['payroll', 'admin']);
  if (!authed) return;
  if (!(await requirePayrollEnabled(res))) return;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const key = (process.env.AI_MMS_COMPLETED_CLASSES_KEY || '').trim();
  if (!key) {
    return res.status(503).json({ success: false, error: 'AI_MMS_COMPLETED_CLASSES_KEY is not set' });
  }

  try {
    const preview = await previewAiMmsAttendance(key);
    return res.status(200).json({ success: true, data: preview });
  } catch (err: any) {
    console.error('payroll/ai-mms-attendance-preview failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'ai-mms preview failed' });
  }
}
