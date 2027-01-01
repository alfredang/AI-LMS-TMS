import type { NextApiResponse } from 'next';
import { withAuth, type AuthedApiRequest } from '../../../lib/auth/withAuth';
import { addOptions, listPasskeys, passkeysOffered, removePasskey, savePasskey } from '../../../lib/auth/passkey';
import { PASSKEY_MESSAGES, type PasskeyProblem } from '../../../lib/auth/passkeyRule';

/** The signed-in person's own passkeys: list (GET), add (POST options, then save), remove (DELETE). */
async function handler(req: AuthedApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const user = req.authUser!;
  // A machine key is nobody's account.
  if (user.isService) return res.status(403).json({ success: false, error: 'Forbidden' });
  const refuse = (problem: PasskeyProblem) =>
    res.status(problem === 'reauth' || problem === 'unavailable' ? 403 : 400)
      .json({ success: false, problem, error: PASSKEY_MESSAGES[problem] });
  try {
    if (req.method === 'GET') return res.status(200).json({ success: true, passkeys: await listPasskeys(user.id) });
    if (req.method === 'DELETE') {
      const removed = await removePasskey(user.id, String(req.body?.id || ''));
      return res.status(removed ? 200 : 404).json({ success: removed });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    if (!(await passkeysOffered())) return refuse('unavailable');
    if (req.body?.action === 'options') {
      const made = await addOptions(req, user.id);
      return made.problem ? refuse(made.problem) : res.status(200).json({ success: true, options: made.options });
    }
    if (req.body?.action === 'save') {
      const problem = await savePasskey(req, user.id, req.body?.response);
      return problem ? refuse(problem) : res.status(200).json({ success: true });
    }
    return res.status(400).json({ success: false, error: 'Unknown action' });
  } catch (e) {
    console.error('Passkeys:', (e as Error)?.message);
    return res.status(500).json({ success: false, error: 'Passkeys are not available right now. Please try again.' });
  }
}

export default withAuth(handler);
