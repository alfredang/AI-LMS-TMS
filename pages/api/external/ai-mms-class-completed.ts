import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { createPayrollRowsFor } from '@lib/payroll/aiMmsAutoCreate';
import type { AiMmsClass } from '@lib/payroll/aiMmsAttendanceRule';
import { requirePayrollEnabled } from '@lib/payroll/requireEnabled';

/**
 * POST /api/external/ai-mms-class-completed   (x-api-key: the TMS service key)
 * Event trigger: ai-mms calls this once when a non-WSQ class is done, with that class's facts.
 * Body: { dryRun?: boolean (default true), class: { class_code, course_code, course_title,
 *         start_date, end_date, trainer_name, learners_attended } }
 * Creates one pending payroll row for the class, by the same rules as the list pull
 * (lib/payroll/aiMmsAutoCreateRule.ts). Idempotent: a class already in payroll is skipped.
 * Price key: AI_MMS_COURSE_PRICE_KEY. Payroll still marks the row paid by hand.
 * Payroll switch: while payroll is switched off it answers 403 and creates nothing; ai-mms
 * keeps the class and sends it again on a later run once payroll is back on.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  if (!(await requirePayrollEnabled(res))) return;

  const priceKey = (process.env.AI_MMS_COURSE_PRICE_KEY || '').trim();
  if (!priceKey) return res.status(503).json({ success: false, error: 'AI_MMS_COURSE_PRICE_KEY is not set' });

  const body = req.body || {};
  const c = body.class;
  if (!c || typeof c !== 'object' || typeof c.class_code !== 'string' || !c.class_code.trim()) {
    return res.status(400).json({ success: false, error: 'class.class_code is required' });
  }
  const learners = Number(c.learners_attended);
  if (!Number.isFinite(learners) || learners < 0) {
    return res.status(400).json({ success: false, error: 'class.learners_attended must be a number of 0 or more' });
  }

  const cls: AiMmsClass = {
    classCode: String(c.class_code).trim(),
    courseCode: String(c.course_code ?? '').trim(),
    courseTitle: String(c.course_title ?? ''),
    startDate: c.start_date ? String(c.start_date).slice(0, 10) : null,
    endDate: c.end_date ? String(c.end_date).slice(0, 10) : null,
    trainerName: String(c.trainer_name ?? ''),
    learnersAttended: learners,
  };
  const dryRun = body.dryRun !== false;

  try {
    // No signed-in user on a machine push: created_by / updated_by stay empty.
    const result = await createPayrollRowsFor([cls], { priceKey, dryRun, userId: null });
    return res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    console.error('external/ai-mms-class-completed failed', err);
    return res.status(502).json({ success: false, error: err?.message || 'create failed' });
  }
}

export default withServiceAuth(handler);
