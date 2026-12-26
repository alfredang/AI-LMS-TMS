import type { NextApiRequest, NextApiResponse } from 'next';
import { exchangeZoomAuthorizationCode, getZoomCurrentUser, saveZoomConnectedUser } from '../../../../../lib/zoom/client';
import { redeemOauthState } from '../../../../../lib/auth/oauthState';
import { oauthResultPage } from '../../../../../lib/oauthResultPage';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { code, state, error: oauthError } = req.query;

  if (oauthError) {
    return res.status(400).send(oauthResultPage('Zoom Authorization Failed', `Zoom returned: ${oauthError}`, false));
  }

  if (!code || typeof code !== 'string') {
    return res.status(400).send(oauthResultPage('Missing Authorization Code', 'Zoom did not return an authorization code.', false));
  }

  try {
    if (!(await redeemOauthState(state, ['zoom_']))) {
      return res.status(400).send(oauthResultPage('Connection Expired', 'This connection link is invalid or expired. Please click Connect Zoom in Company Settings again.', false));
    }
    await exchangeZoomAuthorizationCode(code);
    const user = await getZoomCurrentUser();
    await saveZoomConnectedUser(user);

    return res.status(200).send(oauthResultPage(
      'Zoom Connected',
      `Connected ${user.email || 'Zoom account'}. You can close this window and return to Company Settings.`,
      true
    ));
  } catch (error) {
    return res.status(500).send(oauthResultPage('Zoom Connection Failed', error instanceof Error ? error.message : 'Unexpected error', false));
  }
}
