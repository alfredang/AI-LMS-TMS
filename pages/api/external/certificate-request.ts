import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { normalizeCertificateRequest } from '@lib/certificates/certificateRequestRule';
import { previewCertificateRequest, processCertificateRequestSoon, saveCertificateRequest } from '@lib/certificates/certificateRequests';

/**
 * A Certificate Request form from the storefront (user request, 2026-12-29; ai-mms MMD_Certificate,
 * /certificate/request/), sent the moment it is submitted and again every hour until this answers with an id.
 *
 * POST /api/external/certificate-request   (x-api-key: the TMS service key)
 * Body: dryRun   default true: says what would happen; saves, makes and sends nothing
 *       request  { sourceSite, sourceId, learnerName, email, courseTitle, courseCode, startDate, endDate, submittedAt }
 * Answer: { success, dryRun, id, created }: the request is saved, and the certificate is made and emailed after the
 * answer. The result is on Agentic Workflows → Certificate Request → Execution. Rule: lib/certificates/certificateRequestRule.ts.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  try {
    const checked = normalizeCertificateRequest(req.body?.request);
    if (checked.ok === false) return res.status(400).json({ success: false, error: checked.error });
    if (req.body?.dryRun !== false) return res.status(200).json({ success: true, dryRun: true, outcome: await previewCertificateRequest(checked.request) });
    const saved = await saveCertificateRequest(checked.request);
    if (saved.created) processCertificateRequestSoon(saved.id);
    return res.status(200).json({ success: true, dryRun: false, ...saved });
  } catch (e) {
    console.error('external/certificate-request failed', e);
    return res.status(500).json({ success: false, error: 'The request could not be saved' });
  }
}

export default withServiceAuth(handler);
