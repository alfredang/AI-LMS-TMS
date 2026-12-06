import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { decodeSignature, listSignatures, saveSignature } from '../../../lib/attendance/signatures';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

const isPngDataUrl = (v: unknown) => /^data:image\/png;base64,/.test(String(v ?? ''));

/** ASR signatures for present learners who did not sign at check-in, and the trainer's. */
async function asrFallback(courseRunId: string, sessionId: string, signed: Array<{ attendanceKey: string | null; userId: string | null; email: string | null }>) {
  const rows = (await pool.query(
    `SELECT ca.nric, COALESCE(ca.user_id, plp.user_id) AS user_id, LOWER(au.email) AS email, au.full_name,
            a.learner_signature_png, a.learner_signed_at
       FROM course_attendance ca
       LEFT JOIN LATERAL (SELECT x.user_id FROM learner_profile x
                           WHERE ca.user_id IS NULL AND UPPER(TRIM(x.nric)) = UPPER(ca.nric) LIMIT 1) plp ON true
       JOIN assessment_summary_record a
         ON a.course_run_id = $2 AND a.learner_user_id = COALESCE(ca.user_id, plp.user_id)
        AND a.learner_signed_at IS NOT NULL
       LEFT JOIN app_user au ON au.id = COALESCE(ca.user_id, plp.user_id)
      WHERE ca.session_id = $1 AND ca.is_present`,
    [sessionId, courseRunId]
  )).rows;
  const has = (r: any) => signed.some(x => (x.attendanceKey && x.attendanceKey === r.nric) || (x.userId && x.userId === r.user_id)
    || (x.email && r.email && x.email === r.email));
  const learners = rows.filter(r => isPngDataUrl(r.learner_signature_png) && !has(r)).map(r => ({
    attendanceKey: r.nric, userId: r.user_id, email: r.email, name: r.full_name || '',
    signedAt: new Date(r.learner_signed_at).toISOString(), image: r.learner_signature_png, source: 'asr',
  }));
  const t = (await pool.query(
    `SELECT trainer_name, trainer_signature_png, trainer_signed_at FROM assessment_summary_record
      WHERE course_run_id = $1 AND trainer_signed_at IS NOT NULL
      ORDER BY trainer_signed_at DESC LIMIT 1`,
    [courseRunId]
  )).rows[0];
  const trainer = t && isPngDataUrl(t.trainer_signature_png)
    ? { name: t.trainer_name || '', signedAt: new Date(t.trainer_signed_at).toISOString(), image: t.trainer_signature_png, source: 'asr' }
    : null;
  return { learners, trainer };
}

/**
 * Manual Attendance signatures of one session (E-Attendance page).
 *
 * GET  ?sessionId=           → { trainer: { name, signedAt, image, source } | null,
 *                                learners: [{ attendanceKey, userId, email, name, signedAt, image, source }] }
 *      source 'checkin' = signed at check-in / Sign as Trainer; 'asr' = filled from the class's
 *      signed Assessment Summary Record because no check-in signature exists (never replaces one).
 * POST { sessionId, signature } → the signed-in trainer signs the session as its trainer
 *                                 ("Sign as Trainer"; replaces an earlier trainer signature).
 *
 * The class's assigned trainers and staff only. Signatures print on the signed attendance sheet.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  const sessionId = String((req.method === 'GET' ? req.query.sessionId : req.body?.sessionId) || '').trim();
  if (!UUID_RE.test(sessionId)) return res.status(400).json({ success: false, error: 'sessionId is required' });

  try {
    const s = (await pool.query(
      `SELECT course_run_id FROM course_session WHERE id = $1 AND COALESCE(deleted, false) = false`,
      [sessionId]
    )).rows[0];
    if (!s) return res.status(404).json({ success: false, error: 'Session not found' });
    if (!(await requireCourseRunTrainer(user, res, s.course_run_id))) return;

    if (req.method === 'GET') {
      const sigs = await listSignatures(s.course_run_id, sessionId);
      const t = sigs.filter(x => x.role === 'trainer').pop() || null;
      const learners: any[] = sigs.filter(x => x.role === 'learner').map(x => ({
        attendanceKey: x.attendanceKey, userId: x.userId, email: x.email, name: x.name, signedAt: x.signedAt,
        image: dataUrl(x.png), source: 'checkin',
      }));
      // Missing signatures are filled from this class's signed Assessment Summary Records, as on the
      // signed attendance sheet (lib/attendance/attendanceSheet.ts): a present learner without a
      // check-in signature, and the trainer when they have not signed this session.
      const asr = await asrFallback(s.course_run_id, sessionId, learners).catch((e) => {
        console.warn('[attendance-signature] ASR signatures unavailable:', e?.message);
        return { learners: [], trainer: null };
      });
      return res.status(200).json({
        success: true,
        trainer: t ? { name: t.name, signedAt: t.signedAt, image: dataUrl(t.png), source: 'checkin' } : asr.trainer,
        learners: [...learners, ...asr.learners],
      });
    }

    if (req.method === 'POST') {
      if (user.isService) return res.status(403).json({ success: false, error: 'A person must sign' });
      const png = decodeSignature(req.body?.signature);
      if (!png) return res.status(400).json({ success: false, error: 'Please sign in the box first.' });
      const me = (await pool.query(`SELECT full_name, email FROM app_user WHERE id = $1`, [user.id])).rows[0];
      if (!me) return res.status(404).json({ success: false, error: 'Account not found' });
      await saveSignature({
        courseRunId: s.course_run_id, sessionId, role: 'trainer', userId: user.id,
        name: String(me.full_name || me.email || '').trim(), email: me.email, png, via: 'e-attendance',
      });
      return res.status(200).json({ success: true, message: 'Your trainer signature is saved for this session.' });
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err: any) {
    console.error('[attendance-signature] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Could not load or save the signature' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });

export const config = { api: { bodyParser: { sizeLimit: '1mb' } } };
