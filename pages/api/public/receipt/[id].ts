import type { NextApiRequest, NextApiResponse } from 'next';
import { readReceiptPdf, receiptSignatureValid } from '../../../../lib/finance/paymentReceipts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUBLIC: GET /api/public/receipt/<id>?k=<signature> → the payment receipt PDF (lib/finance/paymentReceipts.ts),
 * QuickBooks' own PDF of the payment. The signed link is the authentication, as for a proforma: it is given
 * only on the learner's Billing History and on Finance → Invoices → Receipt. A wrong or missing signature
 * gets 404, never a hint that the receipt exists.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const id = String(req.query.id || '');
  if (!UUID_RE.test(id) || !receiptSignatureValid(id, req.query.k)) return res.status(404).json({ error: 'Not found' });
  try {
    const doc = await readReceiptPdf(id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${doc.name}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(200).end(doc.pdf);
  } catch (e: any) {
    console.error('[public receipt] failed:', e?.message);
    return res.status(500).json({ error: 'Could not open the receipt' });
  }
}
