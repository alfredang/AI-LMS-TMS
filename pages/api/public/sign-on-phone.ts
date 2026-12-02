import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@lib/db';
import { signatureDataUrlToPng } from '@lib/assessment/assessorStamp';
import { getAssessorDefaults, getAssessorRecord, saveAssessorRecord } from '@lib/assessment/signSubmissions';
import {
  getLearnerSignature,
  getLearnerSignatureDefaults,
  getSummaryRecord,
  getSummaryRunInfo,
  isLearnerEnrolled,
  listSummaryRecords,
  saveLearnerSignature,
  signSummaryRecord,
} from '@lib/assessment/summaryRecord';
import { markRecordSigned, markSignatureSaved, readSignTicket, type SignTicket } from '@lib/assessment/signOnPhone';
import { defaultSignDate, parseSignDate, signatureDataUrlOrNull, UUID_RE } from '@lib/assessment/signOnPhoneRule';
import { alsoSignSubmissions } from '@lib/assessment/assessorSignOff';

// Signing regenerates the record's PDF from the course template on Drive.
export const config = { api: { bodyParser: { sizeLimit: '2mb' } }, maxDuration: 120 };

const MAX_SIGNATURE_BYTES = 512 * 1024;
const EXPIRED = 'This QR code has expired or is not valid. Show a new QR code on your computer and scan it again.';

const sgToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

/**
 * The phone side of "sign on your phone" (rule: lib/assessment/signOnPhoneRule.ts).
 * Public by design: the ticket token in the QR code is the credential, it stands
 * for one person (issued to them while signed in) for 30 minutes, and every
 * read or write here acts only on that person's own signature and records.
 *
 * GET  ?t=<token>
 *   Who is signing, their saved name / NRIC / signature, and with a class the
 *   class details plus their record (learner) or every learner's record state
 *   (assessor).
 *
 * POST { t, action: 'save', name, nric, signaturePng? }
 *   Saves the signature (no signaturePng = keep the saved one).
 *
 * POST { t, action: 'sign', signDate?, learnerUserId? }
 *   With a class: a learner signs their own Candidate block; an assessor signs
 *   the Assessor block of learnerUserId's record. The PDF is regenerated.
 */
async function signerOf(ticket: SignTicket) {
  if (ticket.kind === 'assessor') {
    const rec = await getAssessorRecord(ticket.userId);
    if (rec) return { name: rec.assessor_name, nric: rec.nric, signaturePng: rec.signature_png };
    const d = await getAssessorDefaults(ticket.userId);
    return { name: d.name, nric: d.nric, signaturePng: null as string | null };
  }
  const rec = await getLearnerSignature(ticket.userId);
  if (rec) return { name: rec.learner_name, nric: rec.nric, signaturePng: rec.signature_png };
  const d = await getLearnerSignatureDefaults(ticket.userId);
  return { name: d.name, nric: d.nric, signaturePng: null as string | null };
}

async function classOf(courseRunId: string) {
  const run = await getSummaryRunInfo(courseRunId);
  if (!run) return null;
  const code = await pool.query(`SELECT course_run_id FROM course_run WHERE id = $1`, [courseRunId]);
  return {
    courseRunId,
    runCode: code.rows[0]?.course_run_id ? String(code.rows[0].course_run_id) : null,
    courseTitle: run.courseTitle,
    courseCode: run.courseCode,
    startDate: run.startDate,
    endDate: run.endDate,
    hasTemplate: !!run.templateUrl,
    defaultSignDate: defaultSignDate(run.endDate, sgToday()),
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const token = req.method === 'GET' ? req.query.t : req.body?.t;
    const ticket = await readSignTicket(token);
    if (!ticket) return res.status(404).json({ success: false, error: EXPIRED });

    if (req.method === 'GET') {
      const klass = ticket.courseRunId ? await classOf(ticket.courseRunId) : null;
      let record = null;
      let learners: unknown[] | undefined;
      if (klass && ticket.kind === 'learner') {
        record = await getSummaryRecord(ticket.courseRunId!, ticket.userId);
      } else if (klass && ticket.kind === 'assessor') {
        learners = (await listSummaryRecords(ticket.courseRunId!)).map(l => ({
          learnerUserId: l.learnerUserId,
          name: l.learnerName,
          learnerSignDate: l.record?.learner?.signDate || null,
          trainerSignDate: l.record?.trainer?.signDate || null,
        }));
      }
      return res.status(200).json({
        success: true,
        kind: ticket.kind,
        expiresAt: ticket.expiresAt,
        signer: await signerOf(ticket),
        class: klass,
        record,
        learners,
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const body = req.body || {};

    if (body.action === 'save') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const nric = typeof body.nric === 'string' ? body.nric.trim().toUpperCase() : '';
      if (!name) return res.status(400).json({ success: false, error: 'Name is required' });
      if (name.length > 120 || nric.length > 20) return res.status(400).json({ success: false, error: 'Name or NRIC is too long' });

      let signaturePng: string | undefined;
      if (body.signaturePng !== undefined && body.signaturePng !== null && body.signaturePng !== '') {
        const dataUrl = signatureDataUrlOrNull(body.signaturePng);
        let png: Buffer | null = null;
        try { png = dataUrl ? signatureDataUrlToPng(dataUrl) : null; } catch { png = null; }
        if (!dataUrl || !png || png.length > MAX_SIGNATURE_BYTES) {
          return res.status(400).json({ success: false, error: 'Signature image is invalid or too large' });
        }
        signaturePng = dataUrl;
      }
      const current = await signerOf(ticket);
      if (!signaturePng && !current.signaturePng) {
        return res.status(400).json({ success: false, error: 'Please draw your signature.' });
      }

      if (ticket.kind === 'assessor') {
        const rec = await saveAssessorRecord(ticket.userId, { name, nric, signDate: sgToday(), signaturePng });
        await markSignatureSaved(ticket.id);
        return res.status(200).json({ success: true, signer: { name: rec.assessor_name, nric: rec.nric, signaturePng: rec.signature_png } });
      }
      const rec = await saveLearnerSignature(ticket.userId, { name, nric, signaturePng });
      await markSignatureSaved(ticket.id);
      return res.status(200).json({ success: true, signer: { name: rec.learner_name, nric: rec.nric, signaturePng: rec.signature_png } });
    }

    if (body.action === 'sign') {
      const courseRunId = ticket.courseRunId;
      if (!courseRunId) return res.status(400).json({ success: false, error: 'This QR code only saves your signature' });
      const signDate = parseSignDate(body.signDate) || defaultSignDate((await getSummaryRunInfo(courseRunId))?.endDate, sgToday());

      if (ticket.kind === 'learner') {
        if (!(await isLearnerEnrolled(ticket.userId, courseRunId))) {
          return res.status(403).json({ success: false, error: 'You are not enrolled in this class' });
        }
        const sig = await getLearnerSignature(ticket.userId);
        if (!sig?.signature_png) return res.status(409).json({ success: false, error: 'Draw and save your signature first.' });
        const out = await signSummaryRecord({
          courseRunId, learnerUserId: ticket.userId, party: 'learner', signDate,
          signer: { userId: ticket.userId, name: sig.learner_name, nric: sig.nric, signaturePng: sig.signature_png },
        });
        await markRecordSigned(ticket.id);
        return res.status(200).json({ success: true, record: out.record, generationError: out.generationError });
      }

      const learnerUserId = typeof body.learnerUserId === 'string' ? body.learnerUserId.trim() : '';
      if (!UUID_RE.test(learnerUserId)) return res.status(400).json({ success: false, error: 'learnerUserId is required' });
      if (!(await isLearnerEnrolled(learnerUserId, courseRunId))) {
        return res.status(404).json({ success: false, error: 'Learner is not enrolled in this class' });
      }
      const assessor = await getAssessorRecord(ticket.userId);
      if (!assessor?.signature_png) return res.status(409).json({ success: false, error: 'Draw and save your signature first.' });
      const out = await signSummaryRecord({
        courseRunId, learnerUserId, party: 'trainer', signDate,
        signer: { userId: ticket.userId, name: assessor.assessor_name, nric: assessor.nric, signaturePng: assessor.signature_png },
      });
      await markRecordSigned(ticket.id);
      // One assessor sign-off: stamp the learner's submitted assessments too. In the
      // background, so the phone moves on to the next learner without waiting on Drive.
      void alsoSignSubmissions({ courseRunId, learnerUserIds: [learnerUserId], trainerUserId: ticket.userId, assessor });
      return res.status(200).json({
        success: true,
        trainerSignDate: out.record.trainer?.signDate || null,
        generationError: out.generationError,
      });
    }

    return res.status(400).json({ success: false, error: "action must be 'save' or 'sign'" });
  } catch (error: any) {
    console.error('public sign-on-phone error:', error);
    return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
}
