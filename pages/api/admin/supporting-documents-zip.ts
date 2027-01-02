import type { NextApiRequest, NextApiResponse } from 'next';
import JSZip from 'jszip';
import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { getDriveClient } from '@lib/google-drive/drive-helpers';
import { safeFileName, learnerEnrolState, submissionReviewAccess } from '@lib/orderIntake/orderIntakeRule';
import { completedFormHtml, enrolAllLearners, isStaffTeamMember, loadSubmissionReview } from '@lib/orderIntake/companySubmissionReview';

/**
 * Review of one submitted company enrolment form (user rule, 2026-12-16): the link in the
 * submitted-form email opens /supporting-documents/<submission id>, which calls this route.
 *
 * GET  ?id=<submission id>            → the completed form, its learners and the list of documents
 * GET  ?id=<submission id>&download=1 → one ZIP: the completed form and every supporting document
 * POST { id, action: 'enrol-all' }    → every waiting learner is verified and enrolled (background)
 *
 * A session is always needed: the documents are personal (CPF statements, payslips). View and
 * download: staff roles and every Finance or Operations team member. Enrol: Admin, Training
 * Provider, Developer (submissionReviewAccess in lib/orderIntake/orderIntakeRule.ts).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Each name once inside the ZIP: "a.pdf", "a (2).pdf", … */
function uniqueName(name: string, used: Set<string>): string {
  const clean = safeFileName(name);
  const dot = clean.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  let candidate = clean;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const id = String((req.method === 'POST' ? req.body?.id : req.query.id) || '').trim();
  if (!UUID_RE.test(id)) return res.status(400).json({ success: false, error: 'This link is not valid.' });

  try {
    const user = (req as AuthedApiRequest).authUser!;
    const access = submissionReviewAccess(user.roles, user.isService ? false : await isStaffTeamMember(user.id), !!user.isService);
    if (!access.view) return res.status(403).json({ success: false, error: 'Forbidden' });

    const review = await loadSubmissionReview(id);
    if (!review) return res.status(404).json({ success: false, error: 'This form was not found.' });

    if (req.method === 'POST') {
      if (String(req.body?.action || '') !== 'enrol-all') return res.status(400).json({ success: false, error: 'Unknown action' });
      if (!access.enrol) return res.status(403).json({ success: false, error: 'Only an Admin or Training Provider can enrol the learners.' });
      const result = await enrolAllLearners(review, user.isService ? 'service' : user.id);
      return res.status(200).json({ success: true, ...result });
    }

    if (!req.query.download) {
      return res.status(200).json({
        success: true, canEnrol: access.enrol,
        submission: {
          companyName: review.companyName, uen: review.uen, contactName: review.contactName, contactDesignation: review.contactDesignation,
          contactPhone: review.contactPhone, contactEmail: review.contactEmail, submittedAt: review.submittedAt,
          orderNumber: review.orderNumber, courseCode: review.courseCode, driveFolderLink: review.driveFolderLink,
        },
        learners: review.learners.map((l) => ({ ...l, state: learnerEnrolState(l) })),
        documents: review.documents.map((d) => ({ name: d.name, bytes: d.bytes, forLearner: d.forLearner })),
        otherFiles: review.otherFiles,
      });
    }

    const zip = new JSZip();
    const used = new Set<string>();
    zip.file(uniqueName('Completed form.html', used), completedFormHtml(review));
    if (review.documents.length) {
      const drive = await getDriveClient();
      for (const doc of review.documents) {
        // Opened before the response starts, so a file that cannot be read is an error, not a broken ZIP.
        const file = await drive.files.get({ fileId: doc.driveFileId, alt: 'media', supportsAllDrives: true }, { responseType: 'stream' });
        zip.file(uniqueName(doc.name, used), file.data as NodeJS.ReadableStream, { binary: true });
      }
    }
    const zipName = safeFileName(`Company form - ${review.companyName} - ${review.submittedAt.slice(0, 10)}.zip`).replace(/[^\x20-\x7e]+/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    await new Promise<void>((resolve, reject) => {
      zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true })
        .on('error', reject).pipe(res).on('finish', resolve).on('error', reject);
    });
  } catch (err: any) {
    console.error('[supporting-documents-zip] failed:', err?.message);
    if (res.headersSent) return res.end();
    return res.status(500).json({ success: false, error: 'The form or its documents could not be read. Open the Drive folder in the email, or try again.' });
  }
}

export const config = { api: { responseLimit: false } };

// Any signed-in account reaches the handler; it then lets in staff roles and team members only.
export default withAuth(handler);
