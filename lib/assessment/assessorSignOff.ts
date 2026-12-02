/**
 * One assessor sign-off (user rule, 2026-12-02).
 *
 * When the trainer signs a learner, the signature goes on BOTH the learner's
 * Assessment Summary Record (the Assessor block) AND every assessment file the
 * learner submitted for the class. Signing either one signs the other:
 *
 * - SIGN on the grading roster (/api/trainer/sign-assessments) stamps the
 *   submissions, then signs the Assessment Summary Record;
 * - TS on the roster, the Assessment Summary Record card and the trainer's
 *   phone (/api/assessments/summary-record, /api/public/sign-on-phone) sign the
 *   record, then stamp the submissions.
 *
 * Removing a signature removes only the one the trainer unticked.
 *
 * Both follow-ups are best effort: the signature the trainer asked for is
 * already saved, so a failure here is reported back, never thrown.
 */

import { defaultSignDate } from './signOnPhoneRule';
import { getSummaryRecord, getSummaryRunInfo, isLearnerEnrolled, signSummaryRecord } from './summaryRecord';
import { signLearnerSubmissions, type AssessorRecord, type SubmissionSignResult } from './signSubmissions';

const sgToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

export interface AlsoSignedRecord {
  /** The Assessor block is signed after this call (now or before) */
  signed: boolean;
  /** Why nothing was signed, e.g. the course has no Assessment Summary Record template */
  skipped?: string;
  generationError?: string;
  error?: string;
}

/**
 * After the submissions were stamped: sign the Assessor block of the learner's
 * Assessment Summary Record, unless the course has no ASR template or the block
 * is already signed. `learnerUserIds` are the learner's accounts in the run;
 * the one that already has a record (else the first enrolled one) is used.
 */
export async function alsoSignSummaryRecord(params: {
  courseRunId: string;
  learnerUserIds: string[];
  trainerUserId: string;
  assessor: AssessorRecord;
}): Promise<AlsoSignedRecord> {
  const { courseRunId, learnerUserIds, trainerUserId, assessor } = params;
  try {
    if (!assessor.signature_png) return { signed: false, skipped: 'No saved signature' };
    const run = await getSummaryRunInfo(courseRunId);
    if (!run?.templateUrl) return { signed: false, skipped: 'This course has no Assessment Summary Record template' };

    let learnerUserId: string | null = null;
    for (const id of learnerUserIds) {
      const rec = await getSummaryRecord(courseRunId, id);
      if (rec) {
        if (rec.trainer) return { signed: true };
        learnerUserId = id;
        break;
      }
    }
    if (!learnerUserId) {
      for (const id of learnerUserIds) {
        if (await isLearnerEnrolled(id, courseRunId)) { learnerUserId = id; break; }
      }
    }
    if (!learnerUserId) return { signed: false, skipped: 'Learner is not enrolled in this class' };

    const out = await signSummaryRecord({
      courseRunId,
      learnerUserId,
      party: 'trainer',
      signDate: defaultSignDate(run.endDate, sgToday()),
      signer: { userId: trainerUserId, name: assessor.assessor_name, nric: assessor.nric, signaturePng: assessor.signature_png },
    });
    return { signed: true, generationError: out.generationError };
  } catch (e) {
    console.warn(`assessor sign-off: Assessment Summary Record not signed (run ${courseRunId}):`, (e as Error).message);
    return { signed: false, error: (e as Error).message || 'Could not sign the Assessment Summary Record' };
  }
}

/** After the Assessment Summary Record was signed: stamp the learner's submitted files. */
export async function alsoSignSubmissions(params: {
  courseRunId: string;
  learnerUserIds: string[];
  trainerUserId: string;
  assessor: AssessorRecord;
}): Promise<{ results: SubmissionSignResult[]; error?: string }> {
  try {
    if (!params.assessor.signature_png) return { results: [] };
    return { results: await signLearnerSubmissions(params) };
  } catch (e) {
    console.warn(`assessor sign-off: submissions not stamped (run ${params.courseRunId}):`, (e as Error).message);
    return { results: [], error: (e as Error).message || 'Could not sign the submitted assessments' };
  }
}
