import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer, isStaff } from '@lib/auth/courseRunAccess';
import { loadClassAccounts } from '@lib/account/autoMergeDuplicateLearners';
import { mergeLearnerAccounts, type MergeResult } from '@lib/account/mergeAccounts';
import { manualMergeRefusal, pairMatch, pickKeep } from '@lib/account/samePersonRule';
import type { NextApiRequest, NextApiResponse } from 'next';

/**
 * POST /api/trainer/merge-learners — the trainer merges a learner's duplicate accounts on the
 * grading roster (user rule, 2026-12-10).
 *
 * Body: { courseRunId: <class UUID>, userIds: string[] (2–3 accounts in this class),
 *         keepUserId?: string, dryRun?: boolean, force?: boolean (staff only) }
 *
 * Every account must be a learner in this class. The kept account is the SSG-enrolled one unless
 * keepUserId names another. Refused when the NRICs differ, or (unless staff force it) the names are not close
 * (two shared words) and the emails do not match: lib/account/samePersonRule.ts. A dry run reports the
 * plan and changes nothing.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const user = (req as AuthedApiRequest).authUser!;
  const { courseRunId, userIds, keepUserId, dryRun, force } = (req.body || {}) as Record<string, unknown>;
  if (typeof courseRunId !== 'string' || !UUID.test(courseRunId)) {
    return res.status(400).json({ success: false, error: 'courseRunId (class UUID) is required' });
  }
  const ids = Array.isArray(userIds) ? Array.from(new Set(userIds.filter((x): x is string => typeof x === 'string' && UUID.test(x)))) : [];
  if (ids.length < 2 || ids.length > 3) {
    return res.status(400).json({ success: false, error: 'Select 2 or 3 rows of the same learner to merge.' });
  }
  if (!(await requireCourseRunTrainer(user, res, courseRunId))) return;

  try {
    const inClass = await loadClassAccounts(courseRunId);
    const picked = ids.map(id => inClass.find(a => a.userId === id));
    if (picked.some(a => !a)) {
      return res.status(400).json({ success: false, error: 'Every selected account must be a learner in this class.' });
    }
    const accounts = picked as NonNullable<(typeof picked)[number]>[];
    const staffAccount = accounts.find(a => a.isStaff);
    if (staffAccount) {
      return res.status(400).json({ success: false, error: `${staffAccount.name} has a staff or trainer role. Only learner accounts can be merged here.` });
    }
    const refusal = manualMergeRefusal(accounts);
    if (refusal && !(force === true && isStaff(user))) {
      return res.status(400).json({ success: false, error: refusal });
    }
    const keep = typeof keepUserId === 'string' && accounts.some(a => a.userId === keepUserId)
      ? accounts.find(a => a.userId === keepUserId)!
      : pickKeep(accounts);
    const others = accounts.filter(a => a.userId !== keep.userId);

    const results: MergeResult[] = [];
    for (const other of others) {
      const r = await mergeLearnerAccounts({
        keepUserId: keep.userId, mergeUserId: other.userId, mode: 'manual',
        matchKind: pairMatch(keep, other), courseRunId, actorUserId: user.isService ? null : user.id,
        dryRun: dryRun === true,
      });
      results.push(r);
      if (!r.ok) break;
    }
    const refused = results.find(r => !r.ok);
    return res.status(refused ? 409 : 200).json({
      success: !refused,
      dryRun: dryRun === true,
      error: refused?.refused,
      keep: { userId: keep.userId, name: keep.name, email: keep.email },
      merged: others.map(o => ({ userId: o.userId, name: o.name, email: o.email })),
      results,
    });
  } catch (err) {
    console.error('merge-learners error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
