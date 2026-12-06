import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { decodeSignature, listSignatures, saveSignature } from '../../../lib/attendance/signatures';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

/**
 * Manual Attendance signatures of one session (E-Attendance page).
 *
 * GET  ?sessionId=           → { trainer: { name, signedAt, image } | null,
 *                                learners: [{ attendanceKey, userId, email, name, signedAt, image }] }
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
      return res.status(200).json({
        success: true,
        trainer: t ? { name: t.name, signedAt: t.signedAt, image: dataUrl(t.png) } : null,
        learners: sigs.filter(x => x.role === 'learner').map(x => ({
          attendanceKey: x.attendanceKey, userId: x.userId, email: x.email, name: x.name, signedAt: x.signedAt, image: dataUrl(x.png),
        })),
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
