import type { NextApiRequest, NextApiResponse } from 'next';
import QRCode from 'qrcode';
import { getTrainingPartnerIdentifiers } from '../../../lib/trainingPartnerIdentifiers';
import { payNowQrText } from '../../../lib/finance/payNowQrRule';
import { siteUrl } from '../../../lib/orderIntake/orderIntakeEmail';
import {
  classRequestEntryUrl, isOrderItemId, isStorefrontLinkKind, orderFormEntryUrl, payNowSubject,
} from '../../../lib/orderIntake/storefrontLinkRule';
import { orderFormDestinationFor, storefrontLinkOk } from '../../../lib/orderIntake/storefrontLinks';

/**
 * PUBLIC: the links and QR pictures of the storefront's course registration email
 * (user rule, 2026-12-17). Every request carries a signature made by the storefront with the
 * API key both systems hold (lib/orderIntake/storefrontLinkRule.ts), so this is not an open QR
 * generator and it says nothing about an order to someone without the email.
 *
 * GET ?t=form&i=<order item>&k=<sig>              → { success, destination }: where the form link leads now
 * GET ?t=form&i=<order item>&k=<sig>&format=png   → QR of /order-form/<item>?k=<sig>
 * GET ?t=change&i=<order item>&k=<sig>&format=png → QR of /class-request?i=<item>&k=<sig>
 * GET ?t=paynow&o=<order number>&k=<sig>&format=png → PayNow QR to the company's UEN, reference = order
 *                                                     number, amount left for the payer to enter
 */
const ORDER_NUMBER_RE = /^[A-Za-z0-9-]{1,25}$/;

async function png(res: NextApiResponse, text: string) {
  const image = await QRCode.toBuffer(text, { type: 'png', width: 400, margin: 2, errorCorrectionLevel: 'M' });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send(image);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).end();
  const kind = String(req.query.t || '');
  const signature = String(req.query.k || '');
  const wantsPng = req.query.format === 'png';
  if (!isStorefrontLinkKind(kind)) return res.status(400).json({ success: false, error: 'Unknown link' });
  try {
    if (kind === 'paynow') {
      const order = String(req.query.o || '').trim();
      if (!ORDER_NUMBER_RE.test(order) || !storefrontLinkOk('paynow', payNowSubject(order, 0), signature)) return res.status(404).end();
      const tp = await getTrainingPartnerIdentifiers();
      const text = payNowQrText({ uen: tp.uen, payeeName: tp.name || tp.companyShortname, amount: 0, reference: order });
      if (!text) return res.status(404).end();
      return png(res, text);
    }
    const item = String(req.query.i || '').trim();
    if (!isOrderItemId(item) || !storefrontLinkOk(kind, item, signature)) {
      return wantsPng ? res.status(404).end() : res.status(404).json({ success: false, error: 'This link is not valid.' });
    }
    const site = siteUrl();
    if (wantsPng) {
      if (!site) return res.status(503).end();
      return png(res, kind === 'form' ? orderFormEntryUrl(site, item, signature) : classRequestEntryUrl(site, item, signature));
    }
    if (kind !== 'form') return res.status(400).json({ success: false, error: 'Unknown link' });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, destination: await orderFormDestinationFor(item) });
  } catch (err: any) {
    console.error('[storefront-link] failed:', err?.message);
    return wantsPng ? res.status(500).end() : res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
}
