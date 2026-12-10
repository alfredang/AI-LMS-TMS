import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import { classDuplicateGroups, type ClassAccount } from '@lib/account/autoMergeDuplicateLearners';
import { ensureAccountMergeTable, mergeLearnerAccounts } from '@lib/account/mergeAccounts';
import type { NextApiRequest, NextApiResponse } from 'next';

/**
 * POST /api/trainer/auto-merge-learners — Auto Merge on the grading roster (user rule, 2026-12-10).
 *
 * The system checks the class for one learner's duplicate accounts (lib/account/samePersonRule.ts,
 * the same rule as the hourly `auto_merge_duplicate_learners` job), the trainer confirms, and the
 * ticked ones are merged (lib/account/mergeAccounts.ts).
 *
 * Body: { courseRunId: <class UUID>, dryRun?: boolean, confirm?: { keepUserId, mergeUserId }[] }
 *  - dryRun (default when `confirm` is absent): lists every duplicate group with the account to keep,
 *    the accounts to merge into it, why they match, and a refusal reason for a pair that needs staff.
 *  - confirm: merges only those pairs, and only when the scan still finds them, so the call cannot
 *    merge accounts the same-person rule does not pair.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const person = (a: ClassAccount) => ({ userId: a.userId, name: a.name, email: a.email, ssgEnrolled: a.ssgEnrolled });

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const user = (req as AuthedApiRequest).authUser!;
  const { courseRunId, confirm } = (req.body || {}) as Record<string, unknown>;
  if (typeof courseRunId !== 'string' || !UUID.test(courseRunId)) {
    return res.status(400).json({ success: false, error: 'courseRunId (class UUID) is required' });
  }
  const pairs = Array.isArray(confirm)
    ? confirm.filter((p: any) => p && UUID.test(String(p.keepUserId)) && UUID.test(String(p.mergeUserId)))
        .map((p: any) => ({ keepUserId: String(p.keepUserId), mergeUserId: String(p.mergeUserId) }))
    : null;
  if (pairs && pairs.length === 0) {
    return res.status(400).json({ success: false, error: 'Tick at least one learner to merge.' });
  }
  if (!(await requireCourseRunTrainer(user, res, courseRunId))) return;

  try {
    await ensureAccountMergeTable();
    const groups = await classDuplicateGroups(courseRunId);
    const actorUserId = user.isService ? null : user.id;

    if (!pairs) {
      // The scan: a dry run of every pair, so a pair the merge would refuse shows its reason now.
      const out = [];
      for (const g of groups) {
        const merge = [];
        for (const m of g.merge) {
          const r = await mergeLearnerAccounts({
            keepUserId: g.keep.userId, mergeUserId: m.account.userId, mode: 'manual',
            matchKind: m.match, courseRunId, actorUserId, dryRun: true,
          });
          merge.push({ ...person(m.account as ClassAccount), match: m.match, refused: r.ok ? null : (r.refused || 'Cannot be merged here') });
        }
        out.push({ keep: person(g.keep as ClassAccount), merge });
      }
      return res.status(200).json({ success: true, dryRun: true, groups: out });
    }

    const merged: { keep: string | null; merged: string | null }[] = [];
    const failed: { name: string | null; reason: string }[] = [];
    for (const p of pairs) {
      const g = groups.find(x => x.keep.userId === p.keepUserId);
      const m = g?.merge.find(x => x.account.userId === p.mergeUserId);
      if (!g || !m) {
        failed.push({ name: null, reason: 'These accounts are not a duplicate pair in this class (or were already merged). Run Auto Merge again.' });
        continue;
      }
      const r = await mergeLearnerAccounts({
        keepUserId: g.keep.userId, mergeUserId: m.account.userId, mode: 'manual',
        matchKind: m.match, courseRunId, actorUserId, dryRun: false,
      });
      if (r.ok) merged.push({ keep: g.keep.name, merged: (m.account as ClassAccount).email || m.account.name });
      else failed.push({ name: m.account.name, reason: r.refused || 'Cannot be merged here' });
    }
    return res.status(200).json({ success: failed.length === 0, dryRun: false, merged, failed });
  } catch (err) {
    console.error('auto-merge-learners error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
