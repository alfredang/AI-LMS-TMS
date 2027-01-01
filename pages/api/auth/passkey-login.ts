import type { NextApiRequest, NextApiResponse } from 'next';
import { attemptsUsedUp, countAttempt } from '../../../lib/auth/attemptLimit';
import { SIGN_IN_LIMITS, clientAddress } from '../../../lib/auth/attemptLimitRule';
import { completeSignIn } from '../../../lib/auth/completeSignIn';
import { checkSignIn, passkeysOffered } from '../../../lib/auth/passkey';
import { PASSKEY_MESSAGES } from '../../../lib/auth/passkeyRule';

// PUBLIC: a passkey's signed answer → the session. Checked against the stored public key, this site's
// address and a single-use challenge; active accounts only; wrong answers are limited per address.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  try {
    if (!(await passkeysOffered())) return res.status(403).json({ success: false, error: PASSKEY_MESSAGES.unavailable });
    const key = `sign-in-wrong:${clientAddress(req.headers, req.socket?.remoteAddress)}`;
    if (await attemptsUsedUp(key, SIGN_IN_LIMITS.wrongPerIp)) {
      return res.status(429).json({ success: false, error: PASSKEY_MESSAGES.too_many });
    }
    const checked = await checkSignIn(req.body?.response);
    if (checked.ok === false) {
      await countAttempt(key, SIGN_IN_LIMITS.wrongPerIp);
      return res.status(checked.problem === 'disabled' ? 403 : 401)
        .json({ success: false, problem: checked.problem, error: PASSKEY_MESSAGES[checked.problem] });
    }
    return res.status(200).json(await completeSignIn(checked.user));
  } catch (e) {
    console.error('Passkey sign-in failed:', (e as Error)?.message);
    return res.status(500).json({ success: false, error: PASSKEY_MESSAGES.failed });
  }
}
