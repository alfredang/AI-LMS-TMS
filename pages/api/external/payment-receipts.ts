import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { checkQuickBooksPayments } from '../../../lib/finance/paymentReceipts';

/**
 * External API: the Receipt Agentic Flow's payment check (rule: lib/finance/paymentReceiptRule.ts).
 * Reads the Payments QuickBooks changed lately; each one applied to a learner's invoice gets its QuickBooks
 * receipt PDF emailed to the learner once (template payment_receipt_learner, Cc the Finance team) and added to
 * the learner's Billing History. Never records a payment and never changes QuickBooks.
 * Scheduler job check_invoice_payments runs it every night, hourly from 1 AM to 6 AM SGT (tenant opt-in).
 *
 * POST /api/external/payment-receipts
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun  default true: list what would be sent, send nothing, save nothing
 *                days    how far back to read QuickBooks' changed payments (default 7, at most 60)
 *                limit   receipts to send at most in this run (default 40)
 */
export async function runAutomation(options: { dryRun?: boolean; days?: number; limit?: number } = { dryRun: false }) {
  return checkQuickBooksPayments(options);
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  try {
    const summary = await checkQuickBooksPayments({
      dryRun: !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0'),
      days: Number(input.days) || undefined,
      limit: Number(input.limit) || undefined,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ payment-receipts error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
