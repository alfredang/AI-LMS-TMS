import type { NextApiRequest, NextApiResponse } from 'next';
import formidable, { type File } from 'formidable';
import fs from 'node:fs';
import os from 'node:os';
import { withServiceAuth } from '@lib/auth/withAuth';
import type { UploadedDoc } from '@lib/orderIntake/companySubmission';
import { SUPPORTING_DOC_MAX_BYTES, SUPPORTING_DOC_MAX_FILES, SUPPORTING_DOC_FORMATS, supportingDocAllowed } from '@lib/orderIntake/orderIntakeRule';
import { submitSwdaCompanyForm, submitSwdaFormClaim, submitSwdaPersonalForm } from '@lib/orderIntake/swdaFormSubmission';

export const config = { api: { bodyParser: false } };

/**
 * SWDA Personal Form Submission and SWDA Company Form Submission (user request, 2026-12-21).
 *
 * TRIGGER: the storefront (ai-mms MMD_SwdaForm) calls this the moment a learner submits
 * /swda-personal-form/ or a company contact submits /swda-company-form/, after its own field checks and
 * spam check. No scheduled job. The form then runs the Website Registration - Personal or - Company flow
 * (lib/orderIntake/swdaFormSubmission.ts): class, TPGateway enrolment, the result to Finance and
 * Operations, the class and its trainer, proforma and Claim ID (Personal, SkillsFuture Credit), supporting
 * document check and Enhanced SFEC (Company), and the invoice for the net fee.
 *
 * POST /api/external/swda-form-submission   (x-api-key: the TMS service key; multipart/form-data)
 *   Fields: kind     'personal' | 'company' | 'claim'
 *           payload  JSON
 *             personal: courseCode, courseTitle, startDate, orderNumber?, traineeName, nric, dateOfBirth,
 *                       nationality, email, contactNumber, sponsorshipType ('Individual' | 'Employer'),
 *                       usesSfc, employerName?, employerUen?, employerContactName?, employerContactEmail?,
 *                       employerContactNumber?
 *             company:  courseCode, courseTitle, startDate, orderNumber?, companyName, uen, contactName,
 *                       contactDesignation, contactPhone, contactEmail, plansSfec, consentTerms,
 *                       declarationTrue, declarationDocuments, documentTypes[], declarationVisible,
 *                       documentsByEmail? (true: no file, the company sends the documents after the form, into its
 *                       Google Drive folder or by email; its learners wait),
 *                       consentMarketing, learners[{ fullName, identityType, idType, nric, dateOfBirth,
 *                       email, mobile, qualification, fundedBefore }]
 *             claim:    claimRef (from the personal answer), nric, claimId
 *   Files:  `doc` or `doc[n]` (company: the supporting documents), or `doc:<NRIC>` (for one learner)
 *   Answer: 200 { success: true, accepted: true, reference, classFound, class?, usesSfc?, proforma?,
 *                 mySkillsFutureUrl?, claimRef?, learners?, documents?, autoEnrolled?, alreadyEnrolled?,
 *                 uploadFolder? }  (company: { name, url, emailed }, its own folder that anyone with the link
 *                 can edit; url null = made by an earlier form, so the link goes by email only)
 *           200 { success: true, accepted: false, reason } when the TMS does not take the form (the flow
 *               is off, no documents folder, a company form whose class is not in the TMS, an IBF class):
 *               the storefront emails the form to the Finance and Operations teams itself
 *           400 { success: false, error, fieldErrors } when a field fails the form's own checks
 *           claim: 200 { success: true, claim: { claimId, verified, status, amount } }, 400 with
 *               fieldErrors.claimId, 404 when the form is not open for a claim
 *   Safe to repeat: the same learner or company for the same class updates the same order row.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }
  const temp: string[] = [];
  try {
    const form = formidable({
      multiples: true, uploadDir: os.tmpdir(), keepExtensions: true,
      maxFiles: SUPPORTING_DOC_MAX_FILES, maxFileSize: SUPPORTING_DOC_MAX_BYTES,
      maxTotalFileSize: SUPPORTING_DOC_MAX_BYTES * 6, maxFieldsSize: 2 * 1024 * 1024,
    });
    let parsed: { fields: formidable.Fields; files: formidable.Files };
    try {
      parsed = await new Promise((resolve, reject) => {
        form.parse(req, (err, fields, files) => (err ? reject(err) : resolve({ fields, files })));
      });
    } catch {
      return res.status(400).json({ success: false, error: 'The form could not be received.', fieldErrors: { documents: 'The documents could not be received.' } });
    }
    const one = (v: unknown) => String((Array.isArray(v) ? v[0] : v) ?? '');
    const docs: UploadedDoc[] = [];
    const fileErrors: string[] = [];
    for (const [field, value] of Object.entries(parsed.files)) {
      for (const file of ([] as File[]).concat((value as File | File[] | undefined) ?? [])) {
        temp.push(file.filepath);
        const filename = file.originalFilename || 'document';
        if (!/^doc(\[\d+\])?(:[A-Za-z0-9]{5,20})?$/.test(field) || !file.size) continue;
        if (!supportingDocAllowed(filename)) { fileErrors.push(`${filename}: this file type is not accepted. Upload ${SUPPORTING_DOC_FORMATS}`); continue; }
        docs.push({
          path: file.filepath, filename, mimeType: file.mimetype || 'application/octet-stream', size: file.size,
          learnerNric: field.includes(':') ? field.split(':')[1].toUpperCase() : undefined,
        });
      }
    }
    let body: any;
    try { body = JSON.parse(one(parsed.fields.payload) || '{}'); } catch { body = {}; }
    const kind = one(parsed.fields.kind).trim();

    if (kind === 'claim') {
      const out = await submitSwdaFormClaim(body);
      return res.status(out.status).json(out.body);
    }
    if (kind !== 'personal' && kind !== 'company') return res.status(400).json({ success: false, error: 'kind: personal, company or claim' });
    const answer = kind === 'personal' ? await submitSwdaPersonalForm(body) : await submitSwdaCompanyForm(body, docs, fileErrors);
    if (answer.fieldErrors) return res.status(400).json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors: answer.fieldErrors });
    return res.status(200).json({ success: true, ...answer });
  } catch (err: any) {
    console.error('❌ swda-form-submission error:', err?.message);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  } finally {
    for (const file of temp) fs.promises.unlink(file).catch(() => undefined);
  }
}

export default withServiceAuth(handler);
