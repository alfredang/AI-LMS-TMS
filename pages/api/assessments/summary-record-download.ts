import { withAuth, AuthedApiRequest } from '@lib/auth/withAuth';
import { requireCourseRunTrainer } from '@lib/auth/courseRunAccess';
import type { NextApiRequest, NextApiResponse } from 'next';
import { buildCombinedSummaryPdf, saveCombinedToClassFolder } from '@lib/assessment/summaryRecordBundle';
import { parseCourseRunId } from '@lib/assessment/signOnPhoneRule';

// Refreshing out-of-date PDFs and reading every record from Drive takes a while on a big class.
export const config = { api: { responseLimit: false }, maxDuration: 300 };

/**
 * GET ?courseRunId=<class uuid>
 *
 * Every signed Assessment Summary Record of the class in one PDF, for the
 * class's assessor (assigned trainer) and back-office staff. The same file is
 * saved in the class's Assessment Summary Records folder on Drive (best effort; the
 * download does not wait on a Drive failure there). 404 when nothing is signed.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const courseRunId = parseCourseRunId(req.query.courseRunId);
  if (!courseRunId) return res.status(400).json({ success: false, error: 'courseRunId must be the class UUID' });

  const auth = (req as AuthedApiRequest).authUser!;
  if (!(await requireCourseRunTrainer(auth, res, courseRunId))) return;

  try {
    const pdf = await buildCombinedSummaryPdf(courseRunId);
    if (!pdf) {
      return res.status(404).json({ success: false, error: 'No signed Assessment Summary Record in this class yet' });
    }
    try {
      await saveCombinedToClassFolder(courseRunId, pdf);
    } catch (e) {
      console.warn(`ASR download: combined PDF not saved to the class folder (run ${courseRunId}):`, (e as Error).message);
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.fileName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Asr-Included', String(pdf.included.length));
    res.setHeader('X-Asr-Learners', String(pdf.learners.length));
    res.setHeader('X-Asr-Errors', String(pdf.errors.length));
    return res.status(200).send(pdf.buffer);
  } catch (error: any) {
    console.error('summary-record-download error:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer', 'trainer'] });
