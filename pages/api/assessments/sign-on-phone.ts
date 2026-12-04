import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { isStaff, requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { isLearnerEnrolled } from '@lib/assessment/summaryRecord';
import { issueSignTicket, readOwnSignTicket } from '@lib/assessment/signOnPhone';
import { parseCourseRunId, parseSignKind } from '@lib/assessment/signOnPhoneRule';

/**
 * Sign on a phone (rule: lib/assessment/signOnPhoneRule.ts).
 *
 * POST { kind: 'assessor' | 'learner', courseRunId? }
 *   Issues a ticket for the CALLER, shown as a QR code that opens /sign/<t> on
 *   their phone. 'assessor' needs a trainer or back-office role, and with a
 *   class the caller must be its trainer (or staff). 'learner' with a class
 *   needs the caller to be in that class.
 *
 * GET ?t=<token>
 *   The caller's own ticket: when the phone saved a signature or signed a
 *   record, so the computer can pick the result up.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = (req as AuthedApiRequest).authUser!;
  if (auth.isService) {
    return res.status(400).json({ success: false, error: 'Sign-on-phone tickets are for signed-in people' });
  }

  try {
    if (req.method === 'GET') {
      const ticket = await readOwnSignTicket(req.query.t, auth.id);
      if (!ticket) return res.status(404).json({ success: false, error: 'QR code not found' });
      return res.status(200).json({
        success: true,
        ticket: {
          kind: ticket.kind,
          courseRunId: ticket.courseRunId,
          expiresAt: ticket.expiresAt,
          expired: ticket.expired,
          signatureSavedAt: ticket.signatureSavedAt,
          lastSignedAt: ticket.lastSignedAt,
          signedCount: ticket.signedCount,
        },
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    const kind = parseSignKind(req.body?.kind);
    if (!kind) return res.status(400).json({ success: false, error: "kind must be 'assessor' or 'learner'" });
    const rawRun = req.body?.courseRunId;
    const courseRunId = rawRun === undefined || rawRun === null || rawRun === '' ? null : parseCourseRunId(rawRun);
    if (rawRun && !courseRunId) return res.status(400).json({ success: false, error: 'courseRunId must be the class UUID' });

    if (kind === 'assessor') {
      if (!isStaff(auth) && !auth.roles.has('trainer')) {
        return res.status(403).json({ success: false, error: 'Only trainers sign the Assessor block' });
      }
      if (courseRunId && !(await requireCourseRunTrainer(auth, res, courseRunId))) return;
    } else if (courseRunId && !(await isLearnerEnrolled(auth.id, courseRunId))) {
      return res.status(403).json({ success: false, error: 'You are not enrolled in this class' });
    }

    const { token, ticket } = await issueSignTicket({ userId: auth.id, kind, courseRunId });
    return res.status(200).json({ success: true, t: token, expiresAt: ticket.expiresAt });
  } catch (error: any) {
    console.error('sign-on-phone error:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Internal server error' });
  }
}

export default withAuth(handler);
