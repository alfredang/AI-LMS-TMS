import type { NextApiRequest, NextApiResponse } from 'next';
import QRCode from 'qrcode';
import { daIdFormLinkForToken } from '../../../lib/directApplicationIdentityRequest';

/**
 * PUBLIC: the QR picture in the "SWDA form (Direct Application, no NRIC)" email.
 *
 * GET ?t=<token>  → a PNG of the QR code that opens the learner's enrolment form.
 *
 * Draws a code only for a token the TMS itself issued (da_identity_request.token), so it is not
 * an open QR generator, and returns nothing about the learner or the application.
 * Rule: lib/directApplicationIdentityRule.ts.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const link = await daIdFormLinkForToken(String(req.query.t || '').trim());
    if (!link) return res.status(404).end();
    const png = await QRCode.toBuffer(link, { type: 'png', width: 400, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).send(png);
  } catch (err: any) {
    console.error('[da-form-qr] failed:', err?.message);
    return res.status(500).end();
  }
}
