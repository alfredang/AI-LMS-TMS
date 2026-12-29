import { withServiceAuth } from '@lib/auth/withAuth';
import pool from '@lib/db';
import { parseCertificateRequest, withinLimit } from '@lib/services/certificateRequestRules';
import { prepareCertificateReply } from '@lib/services/certificateRequest';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };

export default withServiceAuth(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const request = parseCertificateRequest(req.body);
  if (!request) return res.status(400).end();
  if (!await withinLimit(pool, 'source:' + request.source, 10)) return res.status(429).end();

  // Only the authenticated MMS controller sees its delivery instruction. It returns
  // a generic receipt to the browser and never receives TMS links or contact details.
  const plan = await prepareCertificateReply(request);
  res.status(202).json(plan.mmsDelivery ? { accepted: true, mmsDelivery: plan.mmsDelivery } : { accepted: true });
  try {
    await plan.deliver?.();
  } catch {
    console.error('[certificate-request] Certificate request processing failed');
  }
});
