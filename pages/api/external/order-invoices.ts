import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { billStorefrontOrders } from '../../../lib/orderIntake/orderInvoice';
import { alertOrdersInReview } from '../../../lib/orderIntake/orderReviewAlert';

/**
 * External API: the QuickBooks invoices of a website order's self-sponsored learners after their
 * TPGateway enrolment (learner tax invoice, SWDA grant invoice, SkillsFuture Credit invoice) and the
 * two invoice emails, made with the Direct Application invoice code. Rule: lib/orderIntake/orderInvoiceRule.ts.
 *
 * The order flow bills an order itself after its enrolment, and tries a waiting invoice again by itself
 * (billOrderAgainSoon, then every scheduled Direct Application run); this route previews it, or moves
 * on the orders waiting for a grant or a SkillsFuture Credit claim ID at once.
 *
 * POST /api/external/order-invoices
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun    default true: read the TMS only and say what would be made or sent
 *                intakeId  optional: this order only
 * Nothing is made or sent while the Order invoices switch (Order Enrolment Emails) is off.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  const intakeId = typeof input.intakeId === 'string' ? input.intakeId.trim() : '';
  if (intakeId && !/^[0-9a-f-]{36}$/i.test(intakeId)) return res.status(400).json({ success: false, error: 'intakeId must be an order id' });
  const dryRun = !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0');
  try {
    const report = await billStorefrontOrders({ dryRun, intakeId: intakeId || undefined });
    const reviewAlert = !dryRun && report.orders.some((o) => o.reviewReason)
      ? await alertOrdersInReview({ dryRun: false }).then((r) => r.email).catch((e: unknown) => `failed: ${e instanceof Error ? e.message : e}`)
      : null;
    return res.status(200).json({ success: true, ...report, reviewAlert });
  } catch (err) {
    console.error('❌ order-invoices error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
