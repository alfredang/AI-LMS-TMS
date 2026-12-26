import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../../lib/db';
import { newOauthState } from '../../../../lib/auth/oauthState';
import { getQboRedirectUri } from '../../../../lib/quickbooks/qboRedirect';

/**
 * POST /api/quickbooks/oauth/connect?app=app1 answers { url }: Intuit's authorization page, which
 * Company Settings opens in a popup (a popup of its own carries no sign-in). GET redirects there.
 */

const QBO_AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const SCOPES = 'com.intuit.quickbooks.accounting';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const app = req.query.app === 'app2' ? 'app2' : 'app1';

  // Get client ID from DB
  const keyName = app === 'app2' ? 'QUICKBOOKS_APP2_CLIENT_ID' : 'QUICKBOOKS_APP1_CLIENT_ID';
  const result = await pool.query(
    `SELECT key_value FROM training_provider_api WHERE key_name = $1 LIMIT 1`,
    [keyName]
  );

  const clientId = result.rows[0]?.key_value || process.env.QBO_CLIENT_ID;
  if (!clientId) {
    return res.status(400).json({ error: 'QuickBooks Client ID not configured.' });
  }

  // Must match the redirect URI registered in Intuit Developer portal.
  // Resolved from Company Setting → QuickBooks (DB), env, or computed default.
  const redirectUri = await getQboRedirectUri();

  const state = await newOauthState(`${app}_`);

  const authUrl = `${QBO_AUTH_URL}?client_id=${encodeURIComponent(clientId)}&response_type=code&scope=${encodeURIComponent(SCOPES)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;

  if (req.method === 'POST') return res.status(200).json({ success: true, url: authUrl });
  res.redirect(authUrl);
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
