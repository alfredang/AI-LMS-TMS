import type { NextApiRequest, NextApiResponse } from 'next';
import { withServiceAuth } from '@lib/auth/withAuth';
import { normalizeAppeal } from '@lib/appeals/assessmentAppealRule';
import { listAssessmentAppeals, saveAssessmentAppeal } from '@lib/appeals/assessmentAppeals';

/**
 * Candidate assessment appeals from the storefront (user request 2026-12-20).
 *
 * TRIGGER: ai-mms (MMD_Appeal) POSTs each appeal the moment a candidate lodges it on
 * /appeal/ (the internal Candidate Appeal Form that replaced the Google Form), and
 * again from its hourly retry while this endpoint has not confirmed it. ai-mms also emails the
 * appeal To the Finance team, Cc the Operations team; nothing is emailed from here.
 *
 * POST /api/external/assessment-appeal   (x-api-key: the TMS service key)
 * Body: dryRun  default true: check the appeal and save nothing
 *       appeal  { sourceSite, sourceId, candidateName, nric, email, phone, courseCode, courseTitle,
 *                 classStartDate, classEndDate, assessmentDate (YYYY-MM-DD), assessmentTime (HH:MM),
 *                 assessorName, reasons, submittedAt }
 * Answer: { success, dryRun, id, created }. One row per (sourceSite, sourceId): a retry
 * updates it and keeps the status and outcome staff have set.
 *
 * GET /api/external/assessment-appeal?limit=50 → the latest appeals (no NRIC or reasons text).
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      const appeals = await listAssessmentAppeals(Number(req.query.limit) || 50);
      return res.status(200).json({ success: true, appeals });
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }
    const body = req.body || {};
    const checked = normalizeAppeal(body.appeal);
    if (!checked.ok) return res.status(400).json({ success: false, error: checked.error });
    if (body.dryRun !== false) return res.status(200).json({ success: true, dryRun: true, appeal: checked.appeal });
    const saved = await saveAssessmentAppeal(checked.appeal);
    return res.status(200).json({ success: true, dryRun: false, ...saved });
  } catch (err: any) {
    console.error('external/assessment-appeal failed', err);
    return res.status(500).json({ success: false, error: err?.message || 'save failed' });
  }
}

export default withServiceAuth(handler);
