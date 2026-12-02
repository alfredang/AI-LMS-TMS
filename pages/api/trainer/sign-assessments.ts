import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import {
  getAssessorRecord,
  signLearnerSubmissions,
  unsignLearnerSubmissions,
} from '@lib/assessment/signSubmissions';
import { alsoSignSummaryRecord } from '@lib/assessment/assessorSignOff';

// Stamping downloads, edits and re-uploads each file; a learner with several
// large submissions can take a while.
export const config = { api: { responseLimit: false }, maxDuration: 120 };

/**
 * POST { courseRunId, learnerUserId | learnerUserIds, signed: boolean }
 *
 * learnerUserIds covers a learner with several accounts in the run (e.g. a
 * personal-email signup plus the work-email one) — the roster merges them into
 * one row, and their files can sit under either account.
 *
 * signed=true  → stamp the caller's assessor block (name/NRIC/date/signature)
 *                onto every unsigned PDF/DOCX/ODT/Pages file the learner submitted
 *                for the run (Pages is converted to PDF first).
 * signed=false → restore the learner's original files.
 *
 * Signing also signs the Assessor block of the learner's Assessment Summary
 * Record (one assessor sign-off, lib/assessment/assessorSignOff.ts); the
 * outcome comes back as `asr`. Unsigning leaves the record alone.
 *
 * The "SIG" checkbox on the Student Grading Roster drives this.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const auth = (req as AuthedApiRequest).authUser!;
  const { courseRunId, learnerUserId, signed } = req.body || {};
  const rawIds: unknown[] = Array.isArray(req.body?.learnerUserIds) ? req.body.learnerUserIds : [learnerUserId];
  const learnerUserIds = Array.from(new Set(rawIds.filter((v): v is string => typeof v === 'string' && !!v)));
  if (typeof courseRunId !== 'string' || !courseRunId || learnerUserIds.length === 0 || typeof signed !== 'boolean') {
    return res.status(400).json({ success: false, error: 'courseRunId, learnerUserId(s) and signed (boolean) are required' });
  }

  // Trainers may only sign for classes they are assigned to.
  if (!(await requireCourseRunTrainer(auth, res, courseRunId))) return;

  // Machine callers must say whose assessor details to stamp.
  const trainerUserId = auth.isService
    ? (typeof req.body?.trainerUserId === 'string' ? req.body.trainerUserId : '')
    : auth.id;

  try {
    if (!signed) {
      const results = await unsignLearnerSubmissions({ learnerUserIds, courseRunId });
      return res.status(200).json({ success: true, signed: false, results });
    }

    if (!trainerUserId) {
      return res.status(400).json({ success: false, error: 'trainerUserId is required for machine callers' });
    }
    const assessor = await getAssessorRecord(trainerUserId);
    if (!assessor) {
      return res.status(409).json({
        success: false,
        code: 'NO_ASSESSOR_PROFILE',
        error: 'Set up your assessor name, NRIC, date and signature first.',
      });
    }
    if (!assessor.signature_png) {
      return res.status(409).json({
        success: false,
        code: 'NO_SIGNATURE',
        error: 'Draw and save your signature before signing assessments.',
      });
    }

    // The record is signed even when the files cannot be stamped (e.g. Drive is down).
    let results: Awaited<ReturnType<typeof signLearnerSubmissions>>;
    try {
      results = await signLearnerSubmissions({ trainerUserId, learnerUserIds, courseRunId, assessor });
    } catch (e) {
      const asr = await alsoSignSummaryRecord({ courseRunId, learnerUserIds, trainerUserId, assessor });
      throw Object.assign(e as Error, { asr });
    }
    const asr = await alsoSignSummaryRecord({ courseRunId, learnerUserIds, trainerUserId, assessor });
    const anySigned = results.some(r => r.status === 'signed');
    const allSignedOrSkipped = results.length > 0 && results.every(r => r.status === 'signed' || (r.status === 'skipped' && r.reason === 'Already signed'));
    return res.status(200).json({
      success: true,
      signed: anySigned || allSignedOrSkipped,
      results,
      asr,
    });
  } catch (error: any) {
    console.error('sign-assessments error:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Internal server error', asr: error?.asr });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
