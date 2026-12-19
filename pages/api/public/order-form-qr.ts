import type { NextApiRequest, NextApiResponse } from 'next';
import QRCode from 'qrcode';
import pool from '../../../lib/db';
import { orderFormLink, type OrderFormKind } from '../../../lib/orderIntake/orderIntakeRule';
import { siteUrl } from '../../../lib/orderIntake/orderIntakeEmail';
import { isIbfCourseType } from '../../../lib/forms/ibfFormRule';
import { sfecClaimFormLink } from '../../../lib/finance/sfecClaimFormRule';

/**
 * PUBLIC: the QR picture in the Personal and Company SWDA form emails of a website order
 * (Option 1 of the email; the website link is Option 2, user rule 2026-12-17).
 *
 * GET ?t=<order token>&k=personal|company → a PNG of the QR code that opens the order's form.
 * GET ?t=<order token>&k=sfec → the QR code of the order's Enhanced SFEC Claim form (the how-to-claim
 *   email, user rule 2026-12-19).
 *
 * Draws a code only for a token the TMS itself issued (order_intake.token, order not cancelled), so it
 * is not an open QR generator, and returns nothing about the buyer or the order.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const token = String(req.query.t || '').trim();
    const sfec = req.query.k === 'sfec';
    const kind: OrderFormKind = req.query.k === 'company' ? 'company' : 'personal';
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return res.status(404).end();
    const row = (await pool.query<{ course_run_uuid: string | null; course_type: string | null }>(
      `SELECT oi.course_run_uuid::text AS course_run_uuid, c.course_type::text AS course_type
         FROM order_intake oi
         LEFT JOIN course_run cr ON cr.id = oi.course_run_uuid
         LEFT JOIN course c ON c.id = cr.course_id
        WHERE oi.token = $1 AND oi.cancelled_at IS NULL LIMIT 1`, [token])).rows[0];
    const link = !row ? null : sfec ? sfecClaimFormLink(siteUrl(), token)
      : orderFormLink(siteUrl(), token, kind, row.course_run_uuid, isIbfCourseType(row.course_type));
    if (!link) return res.status(404).end();
    const png = await QRCode.toBuffer(link, { type: 'png', width: 400, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).send(png);
  } catch (err: any) {
    console.error('[order-form-qr] failed:', err?.message);
    return res.status(500).end();
  }
}
