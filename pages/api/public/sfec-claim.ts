import type { NextApiRequest, NextApiResponse } from 'next';
import formidable, { type File } from 'formidable';
import fs from 'node:fs';
import os from 'node:os';
import { limited } from '../../../lib/android/auth';
import { SFEC_SCREENSHOT_MAX_BYTES, sfecScreenshotAllowed } from '../../../lib/finance/sfecClaimFormRule';
import {
  SfecClaimFormError, publicSfecClaimView, sfecClaimContext, submitSfecClaim, type SfecScreenshot,
} from '../../../lib/orderIntake/sfecClaimSubmission';

export const config = { api: { bodyParser: false } };

/**
 * PUBLIC: the /sfec-claim/[token] Enhanced SFEC Claim form a company reaches from the Enhanced SFEC
 * how-to-claim email of its order (QR code or link, user rule 2026-12-19). The link carries the order's
 * unguessable token.
 *
 * GET  ?token=   → the course, the company and its enrolled learners (NRIC masked), and a claim already sent
 * POST multipart: token, payload (JSON: claimId, trainees[{ enrolmentId, amount }]), file `screenshot` (optional)
 *                → the claim recorded, emailed to Finance and Operations, then the invoice at the net fee
 *                  less the SFEC (lib/orderIntake/sfecClaimSubmission.ts).
 *
 * Never returns more than the order's own email said. Rate limited per IP.
 */
function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

const INVALID = 'This form link is not valid. Please use the link in our email, or contact us.';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const temp: string[] = [];
  try {
    if (req.method === 'GET') {
      const ctx = await sfecClaimContext(String(req.query.token || '').trim());
      if (!ctx) return res.status(404).json({ success: false, error: INVALID });
      return res.status(200).json({ success: true, ...publicSfecClaimView(ctx), maxFileBytes: SFEC_SCREENSHOT_MAX_BYTES });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    if (await limited(`sfec-claim:ip:${clientIp(req)}`, 20, 60)) {
      req.resume();
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later or contact us.' });
    }
    const form = formidable({
      multiples: false, uploadDir: os.tmpdir(), keepExtensions: true, maxFiles: 1,
      maxFileSize: SFEC_SCREENSHOT_MAX_BYTES, maxTotalFileSize: SFEC_SCREENSHOT_MAX_BYTES, maxFieldsSize: 256 * 1024,
    });
    let parsed: { fields: formidable.Fields; files: formidable.Files };
    try {
      parsed = await new Promise((resolve, reject) => {
        form.parse(req, (err, fields, files) => (err ? reject(err) : resolve({ fields, files })));
      });
    } catch {
      return res.status(400).json({ success: false, error: `The picture could not be received. It may be up to ${Math.round(SFEC_SCREENSHOT_MAX_BYTES / 1048576)} MB.` });
    }
    const one = (v: unknown) => String((Array.isArray(v) ? v[0] : v) ?? '');
    let screenshot: SfecScreenshot | null = null;
    for (const [field, value] of Object.entries(parsed.files)) {
      for (const file of ([] as File[]).concat((value as File | File[] | undefined) ?? [])) {
        temp.push(file.filepath);
        if (field !== 'screenshot' || !file.size) continue;
        const filename = file.originalFilename || 'screenshot.jpg';
        if (!sfecScreenshotAllowed(file.mimetype || '', filename)) {
          return res.status(400).json({ success: false, error: 'The screenshot must be a picture (JPG, PNG, HEIC) or a PDF.' });
        }
        screenshot = { path: file.filepath, filename, mimeType: file.mimetype || 'application/octet-stream', size: file.size };
      }
    }
    let body: any;
    try { body = JSON.parse(one(parsed.fields.payload) || '{}'); } catch { body = {}; }
    const result = await submitSfecClaim(one(parsed.fields.token).trim(), body, screenshot);
    return res.status(200).json({ success: true, claimId: result.claimId, total: result.total, learners: result.learners });
  } catch (err: any) {
    if (err instanceof SfecClaimFormError) return res.status(409).json({ success: false, error: err.message });
    console.error('[public sfec-claim] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  } finally {
    for (const file of temp) fs.promises.unlink(file).catch(() => undefined);
  }
}
