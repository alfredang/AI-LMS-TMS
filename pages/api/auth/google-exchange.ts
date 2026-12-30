import type { NextApiRequest, NextApiResponse } from 'next';
import { exchangeWebGoogleSignIn } from '../../../lib/auth/webGoogleSignIn';

// PUBLIC: the login page trades this browser's finished Google sign-in for the session, once.
// Needs the HttpOnly cookie google-start gave this browser. See lib/auth/webGoogleSignIn.ts.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  return exchangeWebGoogleSignIn(req, res);
}
