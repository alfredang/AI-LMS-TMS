import type { NextApiRequest, NextApiResponse } from 'next';
import { countAttempt } from '../../../lib/auth/attemptLimit';
import { SIGN_IN_LIMITS, clientAddress } from '../../../lib/auth/attemptLimitRule';
import { passkeysOffered, signInOptions } from '../../../lib/auth/passkey';
import { PASSKEY_MESSAGES } from '../../../lib/auth/passkeyRule';

// PUBLIC: starts a passkey sign-in. Stores a single-use challenge and names no account.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  try {
    if (!(await passkeysOffered())) return res.status(403).json({ success: false, error: PASSKEY_MESSAGES.unavailable });
    const address = clientAddress(req.headers, req.socket?.remoteAddress);
    if (await countAttempt(`passkey-start:${address}`, SIGN_IN_LIMITS.passkeyStartPerIp)) {
      return res.status(429).json({ success: false, error: PASSKEY_MESSAGES.too_many });
    }
    return res.status(200).json({ success: true, options: await signInOptions() });
  } catch (e) {
    console.error('Passkey sign-in could not start:', (e as Error)?.message);
    return res.status(500).json({ success: false, error: PASSKEY_MESSAGES.failed });
  }
}
