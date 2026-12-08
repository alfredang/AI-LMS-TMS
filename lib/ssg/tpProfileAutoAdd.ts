import pool from '../db';
import { TrainerType } from './models/course-runs';
import type { RunTrainerEditInfo } from './models/edit-delete-course-run';

/**
 * Auto-add a trainer to the training provider's SSG TP Profile when a TPG push finds them missing
 * (user rule, 2026-12-08: "When the trainer profile is missing in TPG, auto submit to TPG").
 *
 * SSG has no standalone "add trainer" API. A trainer is added by linking them to a course run as
 * trainer type "New" with full details and `inTrainingProviderProfile: true`; SSG then creates the
 * TP Profile record and every later push links them as "Existing". So a push that SSG rejects with
 * `Existing_Trainer_NotFound` is retried once with the missing trainer(s) sent as New, built from
 * the LMS trainer profile. Every writer that links trainers to a run must go through
 * `editRunTrainersWithAutoAdd` instead of calling `editCourseRunTrainerOnly` directly.
 *
 * Kill switch: SSG_AUTO_ADD_TRAINER_TO_TP_PROFILE=false.
 */

/** Everything SSG said about an error, message plus field details, as one lower-cased string. */
export function ssgErrorText(error: any): string {
  if (!error) return '';
  const parts: string[] = [String(error.message || '')];
  const details = Array.isArray(error.details) ? error.details : [];
  for (const d of details) parts.push(`${d?.field || ''}: ${d?.message || ''}`);
  return parts.join(' | ');
}

/**
 * 1-based positions (in the linkCourseRunTrainer list) of trainers SSG could not find in the TP
 * Profile, from details such as `CourseRun_1362797 Trainer_SeqNo_1:Existing_Trainer_NotFound`.
 * Returns [] when none; returns [0] when SSG named the problem but no position (caller treats
 * that as "every Existing trainer is suspect").
 */
export function missingTrainerSeqNos(error: any): number[] {
  const details = Array.isArray(error?.details) ? error.details : [];
  const seq = new Set<number>();
  let unnumbered = false;
  for (const d of details) {
    const text = `${d?.field || ''} ${d?.message || ''}`;
    if (!/existing_trainer_notfound|does not exists? in the tp profile/i.test(text)) continue;
    const m = text.match(/Trainer_SeqNo_(\d+)/i);
    if (m) seq.add(parseInt(m[1], 10)); else unnumbered = true;
  }
  if (!seq.size && unnumbered) return [0];
  return [...seq].sort((a, b) => a - b);
}

const asList = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x?.name || x?.title || '')).map((s) => String(s).trim()).filter(Boolean);
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).filter((x) => typeof x === 'string').map((s) => String(s).trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
};

/** SSEC-EQA code for the highest qualification named in free text (null when none recognised). */
export function ssecEqaFromEducation(text: string): string | null {
  const t = text.toLowerCase();
  if (/\bph\.?\s?d\b|doctor(ate|al)?\b|\bd\.?phil\b/.test(t)) return '92';
  if (/\bmaster|\bmba\b|\bm\.?\s?sc\b|\bm\.?\s?eng\b|\bma\b/.test(t)) return '81';
  if (/\bbachelor|\bdegree\b|\bb\.?\s?sc\b|\bb\.?\s?eng\b|\bb\.?\s?a\b|\bbba\b|\bhonours\b/.test(t)) return '71';
  if (/\bdiploma\b/.test(t)) return /polytechnic|\bpoly\b/.test(t) ? '51' : '62';
  return null;
}

/** SSG ID type from the ID number and nationality: SP pink IC, SB blue IC, SO FIN. */
export function ssgIdType(idNumber: string, nationality?: string | null): string {
  const first = idNumber.trim().toUpperCase()[0];
  if (first === 'S' || first === 'T') return /permanent|\bpr\b/i.test(nationality || '') ? 'SB' : 'SP';
  if (first === 'F' || first === 'G' || first === 'M') return 'SO';
  return 'OT';
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * The "New" trainer payload SSG needs to create a TP Profile record, built from the LMS trainer
 * profile. Returns null when the LMS has no usable ID number for the trainer.
 */
export async function buildNewTrainerPayload(
  idNumber: string,
  courseRunUuid: string
): Promise<{ payload: RunTrainerEditInfo; name: string } | null> {
  const id = (idNumber || '').trim();
  if (!id || id.toUpperCase() === 'NA') return null;

  const r = await pool.query<{
    full_name: string; email: string; gender: string | null; trainer_type: string | null;
    nationality: string | null; linkedin_url: string | null; education: string | null;
    qualifications: unknown; areas_of_expertise: unknown; certification_tags: unknown;
  }>(
    `SELECT au.full_name, au.email, tp.gender::text AS gender, tp.trainer_type::text AS trainer_type,
            tp.nationality, tp.linkedin_url, tp.education, tp.qualifications, tp.areas_of_expertise,
            tp.certification_tags
       FROM trainer_profile tp JOIN app_user au ON au.id = tp.user_id
      WHERE UPPER(TRIM(tp.nric)) = UPPER($1)
      ORDER BY (au.account_status = 'active') DESC, au.updated_at DESC
      LIMIT 1`,
    [id]
  );
  const t = r.rows[0];
  if (!t) return null;

  const course = (await pool.query<{ title: string | null }>(
    `SELECT c.title FROM course_run cr JOIN course c ON c.id = cr.course_id WHERE cr.id = $1`,
    [courseRunUuid]
  )).rows[0];
  const courseTitle = (course?.title || '').trim();

  const expertise = asList(t.areas_of_expertise);
  const certs = [...new Set([...asList(t.qualifications), ...asList(t.certification_tags)])];
  const domain = clip(expertise.length ? expertise.join(', ') : courseTitle || 'Training and assessment', 250);
  const experience = clip(
    [
      courseTitle ? `Trainer and assessor for ${courseTitle}.` : 'Trainer and assessor.',
      expertise.length ? `Areas of expertise: ${expertise.join(', ')}.` : '',
      certs.length ? `Certifications: ${certs.join(', ')}.` : '',
    ].filter(Boolean).join(' '),
    1000
  );

  // Qualifications: ACLP when the LMS says so, plus the highest education on file. With no
  // education on file SSG still needs one: First Degree is the house default (the TPG manual
  // steps in the class grid say "Education: if unknown, put First Degree").
  const quals: { description: string; ssecEQA: { code: string } }[] = [];
  if ((t.trainer_type || '').toUpperCase() === 'ACLP') {
    quals.push({ description: 'WSQ Advanced Certificate in Learning and Performance (ACLP)', ssecEQA: { code: '47' } });
  }
  const edu = (t.education || '').trim();
  const eduCode = edu ? ssecEqaFromEducation(edu) : null;
  quals.push(eduCode ? { description: clip(edu, 250), ssecEQA: { code: eduCode } } : { description: 'First Degree', ssecEQA: { code: '71' } });

  const linkedIn = (t.linkedin_url || '').trim();
  const payload: any = {
    trainerTypeCode: TrainerType.NEW,
    trainerTypeDescription: 'New',
    trainerName: t.full_name.trim().toUpperCase(),
    trainerEmail: t.email,
    idType: ssgIdType(id, t.nationality),
    trainerIdNumber: id,
    trainerRoles: ['1', '2'],
    inTrainingProviderProfile: true,
    salutationId: /^female$/i.test(t.gender || '') ? 2 : 1,
    domainAreaOfPractice: domain,
    experience,
    ...(/^https?:\/\//i.test(linkedIn) ? { linkedInURL: linkedIn } : {}),
    linkedSSECEQAs: quals,
  };
  return { payload: payload as RunTrainerEditInfo, name: t.full_name };
}

export interface EditWithAutoAddResult {
  editRes: any;
  /** Trainers SSG did not have and this call added to the TP Profile. */
  addedToTpProfile: string[];
}

/**
 * `editCourseRunTrainerOnly`, plus: when SSG answers that an Existing trainer is not in the TP
 * Profile, resend those trainers as New (which adds them to the TP Profile) and try once more.
 */
export async function editRunTrainersWithAutoAdd(
  courseApi: { editCourseRunTrainerOnly: (runId: string, info: any) => Promise<any> },
  args: { ssgRunId: string; courseReferenceNumber: string; trainers: RunTrainerEditInfo[]; courseRunUuid: string }
): Promise<EditWithAutoAddResult> {
  const { ssgRunId, courseReferenceNumber, trainers, courseRunUuid } = args;
  const first = await courseApi.editCourseRunTrainerOnly(ssgRunId, { courseReferenceNumber, linkCourseRunTrainer: trainers });
  const failed = first?.error && (first.error.code || first.error.message);
  if (!failed || process.env.SSG_AUTO_ADD_TRAINER_TO_TP_PROFILE === 'false') return { editRes: first, addedToTpProfile: [] };

  const seq = missingTrainerSeqNos(first.error);
  if (!seq.length) return { editRes: first, addedToTpProfile: [] };

  const targets = seq[0] === 0 ? trainers.map((_, i) => i) : seq.map((n) => n - 1).filter((i) => i >= 0 && i < trainers.length);
  const retry = [...trainers];
  const added: string[] = [];
  for (const i of targets) {
    const t = retry[i];
    if (t.trainerTypeCode !== TrainerType.EXISTING || !t.trainerIdNumber) continue;
    const built = await buildNewTrainerPayload(t.trainerIdNumber, courseRunUuid);
    if (!built) continue;
    retry[i] = built.payload;
    added.push(built.name);
  }
  if (!added.length) return { editRes: first, addedToTpProfile: [] };

  console.log(`[tp-profile-auto-add] run ${ssgRunId}: ${added.join(', ')} not in the TP Profile, submitting as New`);
  const second = await courseApi.editCourseRunTrainerOnly(ssgRunId, { courseReferenceNumber, linkCourseRunTrainer: retry });
  const secondFailed = second?.error && (second.error.code || second.error.message);
  if (secondFailed) {
    console.error(`[tp-profile-auto-add] run ${ssgRunId}: SSG rejected the New trainer submission: ${ssgErrorText(second.error)}`);
    return { editRes: second, addedToTpProfile: [] };
  }
  return { editRes: second, addedToTpProfile: added };
}
