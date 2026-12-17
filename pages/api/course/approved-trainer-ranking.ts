import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { isStaff } from '../../../lib/auth/courseRunAccess';
import { loadApprovedTrainerRanking, setTrainerStar } from '../../../lib/trainers/approvedTrainerStats';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Course editor → Approved Trainers (user rule, 2026-12-17): each approved trainer with the number of
 * times they conducted the course and their average Course Feedback score, ranked: default trainer,
 * starred trainers (at most 3), then by score (lib/trainers/approvedTrainerRankRule.ts). The Trainer Assignment
 * Subflow invites in this order. Staff only.
 *
 * GET  ?courseId=                          → { trainers: [{ rank, name, starred, isDefault, classesConducted, averageScore, responses }] }
 * POST { courseId, trainerName, starred }  → star or unstar a trainer; answers the new ranking
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  if (!isStaff(user)) return res.status(403).json({ success: false, error: 'Forbidden' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
  if (!UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });
  try {
    if (req.method === 'GET') return res.status(200).json({ success: true, trainers: await loadApprovedTrainerRanking(courseId) });
    const trainerName = String(req.body?.trainerName || '').trim();
    if (!trainerName || typeof req.body?.starred !== 'boolean') {
      return res.status(400).json({ success: false, error: 'trainerName and starred are required' });
    }
    return res.status(200).json({ success: true, trainers: await setTrainerStar(courseId, trainerName, req.body.starred) });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not load the trainer ranking';
    const known = /not an approved trainer|Course not found|starred trainers/.test(message);
    if (!known) console.error('[approved-trainer-ranking] failed:', message);
    return res.status(known ? 400 : 500).json({ success: false, error: known ? message : 'Could not load the trainer ranking' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
