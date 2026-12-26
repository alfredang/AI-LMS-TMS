import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { ensureZoomColumns, getZoomCredentials, getZoomRedirectUri, getZoomScopes } from '../../../../../lib/zoom/client';
import { newOauthState } from '../../../../../lib/auth/oauthState';

const ZOOM_AUTHORIZE_URL = 'https://zoom.us/oauth/authorize';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // POST answers { url } for the popup of Company Settings (a popup of its own carries no sign-in); GET redirects.
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    await ensureZoomColumns();
    const credentials = await getZoomCredentials();
    const redirectUri = await getZoomRedirectUri();
    if (!redirectUri.startsWith('http')) {
      return res.status(400).json({ error: 'Redirect URI could not be resolved. Set it in Company Setting → Zoom (or ensure NEXT_PUBLIC_BASE_URL is set) before connecting.' });
    }

    const scopes = await getZoomScopes();
    const state = await newOauthState('zoom_');
    const authUrl = `${ZOOM_AUTHORIZE_URL}?response_type=code&client_id=${encodeURIComponent(credentials.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scopes)}&state=${encodeURIComponent(state)}`;
    if (req.method === 'POST') return res.status(200).json({ success: true, url: authUrl });
    return res.redirect(authUrl);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to start Zoom OAuth' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider'] });
