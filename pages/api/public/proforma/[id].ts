import type { NextApiRequest, NextApiResponse } from 'next';
import { proformaSignatureValid, readProformaPdf } from '../../../../lib/proforma/proformaStore';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUBLIC: GET /api/public/proforma/<id>?k=<signature> → the proforma invoice PDF (lib/proforma).
 * The signed link is the authentication: it is shown on the SWDA / IBF Personal form, put on the
 * enrolment (pro_forma_url), in the proforma email and on the learner's Billing History. A wrong or
 * missing signature gets 404, never a hint that the proforma exists.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const id = String(req.query.id || '');
  if (!UUID_RE.test(id) || !proformaSignatureValid(id, req.query.k)) return res.status(404).json({ error: 'Not found' });
  try {
    const doc = await readProformaPdf(id);
    if (!doc) return res.status(404).json({ error: 'Not found' });
    const name = `${doc.number.replace(/[^A-Za-z0-9-]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(200).end(doc.pdf);
  } catch (e: any) {
    console.error('[public proforma] failed:', e?.message);
    return res.status(500).json({ error: 'Could not open the proforma' });
  }
}
