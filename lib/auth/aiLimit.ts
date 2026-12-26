import type { NextApiRequest, NextApiResponse } from 'next';
import type { AuthedApiRequest } from './withAuth';
import { countAttempt } from './attemptLimit';
import { SIGN_IN_LIMITS } from './attemptLimitRule';

/** Longest text one AI request may carry (prompt, or all messages together). */
export const AI_TEXT_MAX = 200_000;

/** Counts one AI request of the signed-in account; answers 429 and returns false when it has had too many. */
export async function withinAiLimit(req: NextApiRequest, res: NextApiResponse): Promise<boolean> {
  const user = (req as AuthedApiRequest).authUser;
  if (!user || user.isService) return true;
  const over =
    (await countAttempt(`ai:${user.id}`, SIGN_IN_LIMITS.aiPerUser)) ||
    (await countAttempt(`ai-day:${user.id}`, SIGN_IN_LIMITS.aiPerUserDay));
  if (over) {
    res.status(429).json({ error: 'You have sent many AI requests in a short time. Please wait a few minutes and try again.', providerLocked: true });
    return false;
  }
  return true;
}
