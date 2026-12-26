import type { NextApiRequest, NextApiResponse } from 'next';
import { withAuth } from '@lib/auth/withAuth';
import { netFeeBalances } from '../../../lib/enrolment/netFeePayments';

/**
 * POST /api/admin/enrolment-net-fees { invoiceIds: string[], fresh? }
 * The Net Fee Payment column of Upcoming and New Enrolment: total and balance of each net fee invoice
 * (QuickBooks IDs, at most 500), null for one QuickBooks does not have or could not give. Reads only.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const ids: unknown = req.body?.invoiceIds;
  if (!Array.isArray(ids) || ids.length > 500) return res.status(400).json({ success: false, error: 'invoiceIds must be a list of at most 500 IDs' });
  try {
    return res.status(200).json({ success: true, invoices: await netFeeBalances(ids.map(String), req.body?.fresh === true) });
  } catch (error) {
    console.error('[enrolment-net-fees]', error);
    return res.status(500).json({ success: false, error: 'QuickBooks could not be read' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
