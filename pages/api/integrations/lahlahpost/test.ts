import { withAuth } from '@lib/auth/withAuth';
import { SECRET_MASK } from '@lib/security/companySecrets';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getLahLahPostConfig, testLahLahPost } from '../../../../lib/lahlahPost/lahlahPostApi';
import { lahlahPostBaseUrl } from '../../../../lib/lahlahPost/lahlahPostRule';

/**
 * POST /api/integrations/lahlahpost/test   Company Settings → Integrations → LahLah Post → Test connection
 * Body: { config?: { baseUrl, apiKey } } tests what is typed before saving; without it, what is saved.
 * It registers nobody.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  const saved = await getLahLahPostConfig();
  let cfg = saved;
  const typed = req.body?.config;
  if (typed && typeof typed === 'object') {
    const baseUrl = lahlahPostBaseUrl(typed.baseUrl);
    let apiKey = String(typed.apiKey || '').trim();
    // The page shows dots for the stored key. It is only ever sent to the stored address.
    if (apiKey === SECRET_MASK) {
      if (baseUrl !== saved.baseUrl) return res.status(400).json({ ok: false, error: 'Type the API key to test a new site URL.' });
      apiKey = saved.apiKey;
    }
    cfg = { baseUrl, apiKey };
  }
  try {
    await testLahLahPost(cfg);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'LahLah Post could not be reached' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
