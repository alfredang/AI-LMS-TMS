import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { isAssignedTrainer, isStaff, requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { alsoSignSubmissions } from '@lib/assessment/assessorSignOff';
import { getClassSummaryRecordsFolderLink } from '@lib/assessment/summaryRecordFolderLink';
import { getAssessorRecord } from '@lib/assessment/signSubmissions';
import {
  clearSummaryRecordSignature,
  getLearnerSignature,
  getSummaryRecord,
  getSummaryRunInfo,
  isLearnerEnrolled,
  listSummaryRecords,
  regenerateStaleSummaryRecordPdfs,
  signSummaryRecord,
} from '@lib/assessment/summaryRecord';
import type { Party } from '@lib/assessment/summaryRecordStamp';
import { listSummarySignatures } from '@lib/assessment/summaryRecordBundle';

// Generating the PDF downloads the template, stamps it and re-uploads it.
export const config = { api: { responseLimit: false }, maxDuration: 120 };

const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Assessment Summary Record e-signing.
 *
 * GET  ?courseRunId=&learnerUserId?
 *   Learner (enrolled, not the class trainer) or ?view=learner: their own
 *   signing state. Trainer of the class / staff: every learner's state (or
 *   one learner).
 *   Also returns the run's dates and template link for the UI, and the
 *   signature images of the records the caller may see (`signatures`, by
 *   learner user id) so the page can show who signed with what.
 *
 * GET ?courseRunId=<uuid>&folder=1
 *   Class trainer / staff: the link to the class's Assessment Summary Records
 *   folder on Drive (`folderUrl`, or null with a `reason`).
 *
 * POST { courseRunId, learnerUserId?, party?, signDate?, signed? }
 *   party 'learner' → the caller signs the Candidate block of their own
 *                     record (must be enrolled in the run).
 *   party 'trainer' → the caller signs the Assessor block of learnerUserId's
 *                     record with their saved assessor details (must be an
 *                     assigned trainer of the run, or staff).
 *   signed=false    → remove that party's signature instead.
 *   Each call regenerates the PDF from the course's template with every block
 *   signed so far and returns the Drive link. The signature is saved even if
 *   the PDF can't be built; the reason comes back as `generationError`.
 *
 * POST { courseRunId, action: 'regenerate', all? }
 *   Class trainer / staff: rebuild every missing or out-of-date PDF in the run
 *   (e.g. after the template was re-shared with the Drive account); with
 *   all=true, every signed record (e.g. after the stamped layout changed).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = (req as AuthedApiRequest).authUser!;

  try {
    if (req.method === 'GET') {
      const courseRunId = typeof req.query.courseRunId === 'string' ? req.query.courseRunId.trim() : '';
      const learnerUserId = typeof req.query.learnerUserId === 'string' ? req.query.learnerUserId.trim() : '';
      if (!courseRunId) return res.status(400).json({ success: false, error: 'courseRunId is required' });

      // folder=1: the class's Assessment Summary Records folder on Drive (ASR Folder Link)
      if (req.query.folder === '1') {
        if (!(await requireCourseRunTrainer(auth, res, courseRunId))) return;
        const link = await getClassSummaryRecordsFolderLink(courseRunId);
        return res.status(200).json({ success: true, folderUrl: link.url, reason: link.reason || null });
      }

      const run = await getSummaryRunInfo(courseRunId);
      if (!run) return res.status(404).json({ success: false, error: 'Course run not found' });
      const runInfo = { startDate: run.startDate, endDate: run.endDate, templateUrl: run.templateUrl, hasTemplate: !!run.templateUrl };

      // view=learner: the course page in Learner mode wants the caller's own
      // record even when they also hold a trainer/staff role.
      const asLearner = req.query.view === 'learner';
      const canSeeAll = !asLearner && (isStaff(auth) || (auth.roles.has('trainer') && (await isAssignedTrainer(auth.id, courseRunId))));
      if (canSeeAll) {
        const signatures = await listSummarySignatures(courseRunId);
        if (learnerUserId) {
          return res.status(200).json({
            success: true, run: runInfo, record: await getSummaryRecord(courseRunId, learnerUserId),
            signatures: signatures[learnerUserId] ? { [learnerUserId]: signatures[learnerUserId] } : {},
          });
        }
        return res.status(200).json({ success: true, run: runInfo, learners: await listSummaryRecords(courseRunId), signatures });
      }

      if (!(await isLearnerEnrolled(auth.id, courseRunId))) {
        return res.status(403).json({ success: false, error: 'You are not enrolled in this class' });
      }
      const signature = await getLearnerSignature(auth.id);
      const own = (await listSummarySignatures(courseRunId))[auth.id];
      return res.status(200).json({
        success: true,
        run: runInfo,
        record: await getSummaryRecord(courseRunId, auth.id),
        hasSignature: !!signature?.signature_png,
        signatures: own ? { [auth.id]: own } : {},
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const body = req.body || {};
    const courseRunId = typeof body.courseRunId === 'string' ? body.courseRunId.trim() : '';
    if (!courseRunId) return res.status(400).json({ success: false, error: 'courseRunId is required' });

    if (body.action === 'regenerate') {
      if (!(await requireCourseRunTrainer(auth, res, courseRunId))) return;
      const out = await regenerateStaleSummaryRecordPdfs(courseRunId, { all: body.all === true });
      return res.status(200).json({ success: true, ...out, learners: await listSummaryRecords(courseRunId) });
    }

    const signed = body.signed !== false;
    const signDate = typeof body.signDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.signDate) ? body.signDate : todayIso();

    // Which block is being signed: explicit, else the trainer block for anyone
    // who may act as the class trainer, else the learner block.
    let party: Party;
    if (body.party === 'learner' || body.party === 'trainer') {
      party = body.party;
    } else {
      const trainerish = isStaff(auth) || (auth.roles.has('trainer') && (await isAssignedTrainer(auth.id, courseRunId)));
      party = trainerish && typeof body.learnerUserId === 'string' && body.learnerUserId !== auth.id ? 'trainer' : 'learner';
    }

    if (party === 'learner') {
      // A learner signs only their own record; a machine key may name the learner.
      const learnerUserId = auth.isService
        ? (typeof body.learnerUserId === 'string' ? body.learnerUserId : '')
        : auth.id;
      if (!learnerUserId) return res.status(400).json({ success: false, error: 'learnerUserId is required for machine callers' });
      if (!(await isLearnerEnrolled(learnerUserId, courseRunId))) {
        return res.status(403).json({ success: false, error: 'You are not enrolled in this class' });
      }

      if (!signed) {
        const out = await clearSummaryRecordSignature({ courseRunId, learnerUserId, party });
        return res.status(200).json({ success: true, signed: false, party, ...out });
      }

      const sig = await getLearnerSignature(learnerUserId);
      if (!sig) {
        return res.status(409).json({ success: false, code: 'NO_LEARNER_SIGNATURE', error: 'Set up your name, NRIC and signature first.' });
      }
      if (!sig.signature_png) {
        return res.status(409).json({ success: false, code: 'NO_SIGNATURE', error: 'Draw and save your signature before signing.' });
      }
      const out = await signSummaryRecord({
        courseRunId, learnerUserId, party, signDate,
        signer: { userId: learnerUserId, name: sig.learner_name, nric: sig.nric, signaturePng: sig.signature_png },
      });
      return res.status(200).json({ success: true, signed: true, party, ...out });
    }

    // Trainer block
    const learnerUserId = typeof body.learnerUserId === 'string' ? body.learnerUserId.trim() : '';
    if (!learnerUserId) return res.status(400).json({ success: false, error: 'learnerUserId is required' });
    if (!(await requireCourseRunTrainer(auth, res, courseRunId))) return;
    if (!(await isLearnerEnrolled(learnerUserId, courseRunId))) {
      return res.status(404).json({ success: false, error: 'Learner is not enrolled in this class' });
    }

    if (!signed) {
      const out = await clearSummaryRecordSignature({ courseRunId, learnerUserId, party });
      return res.status(200).json({ success: true, signed: false, party, ...out });
    }

    const trainerUserId = auth.isService
      ? (typeof body.trainerUserId === 'string' ? body.trainerUserId : '')
      : auth.id;
    if (!trainerUserId) return res.status(400).json({ success: false, error: 'trainerUserId is required for machine callers' });
    const assessor = await getAssessorRecord(trainerUserId);
    if (!assessor) {
      return res.status(409).json({ success: false, code: 'NO_ASSESSOR_PROFILE', error: 'Set up your assessor name, NRIC, date and signature first.' });
    }
    if (!assessor.signature_png) {
      return res.status(409).json({ success: false, code: 'NO_SIGNATURE', error: 'Draw and save your signature before signing.' });
    }
    const out = await signSummaryRecord({
      courseRunId, learnerUserId, party, signDate,
      signer: { userId: trainerUserId, name: assessor.assessor_name, nric: assessor.nric, signaturePng: assessor.signature_png },
    });
    // One assessor sign-off: the same signature goes on the learner's submitted
    // assessments (every account of the learner the roster merged, when given).
    const extraIds: string[] = Array.isArray(body.learnerUserIds)
      ? body.learnerUserIds.filter((v: unknown): v is string => typeof v === 'string' && !!v)
      : [];
    const submissions = await alsoSignSubmissions({
      courseRunId, trainerUserId, assessor,
      learnerUserIds: Array.from(new Set([learnerUserId, ...extraIds])),
    });
    return res.status(200).json({ success: true, signed: true, party, ...out, submissions });
  } catch (error: any) {
    console.error('summary-record error:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer', 'learner'] });
