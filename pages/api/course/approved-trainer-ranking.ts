import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { isStaff } from '../../../lib/auth/courseRunAccess';
import { loadApprovedTrainerRanking, setTrainerGroup } from '../../../lib/trainers/approvedTrainerStats';
import { HAND_GROUP_LIMIT, type HandGroup } from '../../../lib/trainers/approvedTrainerRankRule';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Course editor → Approved Trainers (user rule, 2026-12-17): each approved trainer with the number of
 * times they conducted the course and their average Course Feedback score, ranked: default trainer,
 * starred trainers (at most 3), then by score (lib/trainers/approvedTrainerRankRule.ts). The Trainer Assignment
 * Subflow invites in this order. Staff only.
 *
 * GET  ?courseId=                          → { trainers: [{ rank, name, group, byHand, starred, isDefault, classesConducted, averageScore, responses }] }
 * GET  ?courseRunUuid=                     → the same for the course of that class
 * POST { courseId, trainerName, group }    → group star | unstarred | reserved places the trainer in that
 *                                            group of this course, null leaves them to the ranking
 * POST { courseId, trainerName, starred }  → the same for the star alone; each answers the new ranking
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = (req as AuthedApiRequest).authUser!;
  if (!isStaff(user)) return res.status(403).json({ success: false, error: 'Forbidden' });
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  let courseId = String((req.method === 'GET' ? req.query.courseId : req.body?.courseId) || '').trim();
  const runUuid = req.method === 'GET' ? String(req.query.courseRunUuid || '').trim() : '';
  if (!courseId && UUID_RE.test(runUuid)) {
    courseId = (await pool.query(`SELECT course_id::text AS id FROM course_run WHERE id = $1::uuid`, [runUuid]).catch(() => ({ rows: [] as any[] }))).rows[0]?.id || '';
  }
  if (!UUID_RE.test(courseId)) return res.status(400).json({ success: false, error: 'courseId is required' });
  try {
    if (req.method === 'GET') return res.status(200).json({ success: true, trainers: await loadApprovedTrainerRanking(courseId) });
    const trainerName = String(req.body?.trainerName || '').trim();
    const group: unknown = typeof req.body?.starred === 'boolean' ? (req.body.starred ? 'star' : null) : req.body?.group;
    if (!trainerName || !(group === null || (typeof group === 'string' && Object.hasOwn(HAND_GROUP_LIMIT, group)))) {
      return res.status(400).json({ success: false, error: 'trainerName and group (star, unstarred, reserved or null) are required' });
    }
    return res.status(200).json({ success: true, trainers: await setTrainerGroup(courseId, trainerName, group as HandGroup | null) });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not load the trainer ranking';
    const known = /not an approved trainer|Course not found|trainers: move one/.test(message);
    if (!known) console.error('[approved-trainer-ranking] failed:', message);
    return res.status(known ? 400 : 500).json({ success: false, error: known ? message : 'Could not load the trainer ranking' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
