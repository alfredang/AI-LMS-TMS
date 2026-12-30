import type { NextApiRequest, NextApiResponse } from 'next';
import { startWebGoogleSignIn } from '../../../lib/auth/webGoogleSignIn';

// PUBLIC: starts staff sign-in with Google from the login page. See lib/auth/webGoogleSignIn.ts.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  return startWebGoogleSignIn(req, res);
}
