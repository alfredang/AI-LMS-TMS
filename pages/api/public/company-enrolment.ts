import type { NextApiRequest, NextApiResponse } from 'next';
import formidable, { type File } from 'formidable';
import fs from 'node:fs';
import os from 'node:os';
import pool from '../../../lib/db';
import { limited } from '../../../lib/android/auth';
import { getEnrolmentRunContext } from '../../../lib/learner/enrolmentDetailRequest';
import { validateIbfCompany } from '../../../lib/forms/ibfFormRule';
import { loadIntake, processOrderIntake } from '../../../lib/orderIntake/orderIntake';
import { pendingClassFor } from '../../../lib/orderIntake/heldCompanyForm';
import { CompanyFormError, submitCompanyForm, type UploadedDoc } from '../../../lib/orderIntake/companySubmission';
import {
  CLASS_PENDING_TEXT, COMPANY_FORM_MAX_LEARNERS, CONTACT_DESIGNATIONS, QUALIFICATIONS, SUPPORTING_DOC_MAX_BYTES, SUPPORTING_DOC_MAX_FILES,
  TRAINEE_IDENTITY_TYPES, TRAINEE_ID_TYPES, companyDocumentsError, SUPPORTING_DOC_FORMATS, supportingDocAllowed, validateCompanySubmission,
} from '../../../lib/orderIntake/orderIntakeRule';

export const config = { api: { bodyParser: false } };

/**
 * PUBLIC: the /company-enrol/[token] form a company reaches from the email sent for its
 * company-sponsored storefront order (lib/orderIntake). The link carries the order's
 * unguessable token. It replaces the Employer-Sponsored Excel template.
 *
 * GET  ?token=                         → the course and class of the order, the option lists
 * POST multipart: token, payload (JSON: company, contact, declarations, learners[]),
 *      files `doc` (for the whole company) or `doc:<NRIC>` (for one learner); no file when the payload
 *      says documentsByEmail (the company sends them after the form, into its Drive folder or by email): its learners then wait for staff
 *                                      → documents to Google Drive, learners saved as company
 *                                        applications waiting for verification, form data emailed
 *                                        to staff. Nothing goes to TPGateway from here.
 * While the class is not in the TMS yet the form still opens and is kept until it is (classPending).
 *
 * Never returns stored personal details: a GET answers only what the order's own email said.
 * Rate limited per IP.
 */
function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

const TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;
const INVALID = 'This form link is not valid. Please use the link in our email, or contact us.';

async function orderFor(token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const intake = await loadIntake({ token });
  if (!intake || intake.state === 'cancelled' || intake.state === 'skipped') return null;
  // The order is real but its class is not in the TMS yet: the form is taken and kept (heldCompanyForm.ts).
  if (!intake.course_run_uuid) {
    const pending = await pendingClassFor(intake);
    return pending ? { intake, run: pending, pending } : 'class_pending' as const;
  }
  const run = await getEnrolmentRunContext(intake.course_run_uuid);
  return run ? { intake, run, pending: null } : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const temp: string[] = [];
  try {
    if (req.method === 'GET') {
      const found = await orderFor(String(req.query.token || '').trim());
      if (!found) return res.status(404).json({ success: false, error: INVALID });
      if (found === 'class_pending') return res.status(409).json({ success: false, error: CLASS_PENDING_TEXT });
      const { intake, run } = found;
      const previous = (await pool.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM order_intake_company_submission WHERE order_intake_id = $1`, [intake.id])).rows[0].n;
      return res.status(200).json({
        success: true,
        order: { orderNumber: intake.order_number, seats: intake.quantity, submittedBefore: previous > 0 },
        // An IBF class: the page is the IBF Company Form, with the IBF-STS section.
        ibf: run.ibf,
        classPending: !!found.pending,
        course: { title: run.title, code: intake.course_code, courseRunId: run.course_run_id, startDate: run.start_date, endDate: run.end_date },
        prefill: {
          companyName: intake.company?.name || '', uen: intake.company?.uen || '',
          contactName: intake.company?.contactName || intake.buyer_name || '',
          contactEmail: intake.company?.contactEmail || intake.buyer_email || '',
          contactPhone: String(intake.company?.contactPhone || intake.buyer_phone || '').replace(/\D/g, ''),
          // Enhanced SFEC chosen as the payment option at checkout sets the form's switch (user rules, 2026-12-19 and 2026-12-20).
          plansSfec: intake.enhanced_sfec === true,
        },
        options: {
          identityTypes: TRAINEE_IDENTITY_TYPES, idTypes: TRAINEE_ID_TYPES, qualifications: QUALIFICATIONS, designations: CONTACT_DESIGNATIONS,
          maxLearners: COMPANY_FORM_MAX_LEARNERS, maxFiles: SUPPORTING_DOC_MAX_FILES, maxFileBytes: SUPPORTING_DOC_MAX_BYTES,
        },
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });

    if (await limited(`company-enrol:ip:${clientIp(req)}`, 30, 60)) {
      req.resume();
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later or contact us.' });
    }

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
    } catch (e: any) {
      return res.status(400).json({
        success: false,
        error: `The documents could not be received. Each file may be up to ${Math.round(SUPPORTING_DOC_MAX_BYTES / 1048576)} MB, at most ${SUPPORTING_DOC_MAX_FILES} files.`,
      });
    }
    const one = (v: unknown) => String((Array.isArray(v) ? v[0] : v) ?? '');
    const docs: UploadedDoc[] = [];
    const fileErrors: string[] = [];
    for (const [field, value] of Object.entries(parsed.files)) {
      for (const file of ([] as File[]).concat((value as File | File[] | undefined) ?? [])) {
        temp.push(file.filepath);
        const filename = file.originalFilename || 'document';
        if (!/^doc(:[A-Za-z0-9]{5,20})?$/.test(field)) continue;
        if (!file.size) continue;
        if (!supportingDocAllowed(filename)) { fileErrors.push(`${filename}: this file type is not accepted. Upload ${SUPPORTING_DOC_FORMATS}`); continue; }
        docs.push({
          path: file.filepath, filename, mimeType: file.mimetype || 'application/octet-stream', size: file.size,
          learnerNric: field.includes(':') ? field.split(':')[1].toUpperCase() : undefined,
        });
      }
    }

    const found = await orderFor(one(parsed.fields.token).trim());
    if (!found) return res.status(404).json({ success: false, error: INVALID });
    if (found === 'class_pending') return res.status(409).json({ success: false, error: CLASS_PENDING_TEXT });

    let body: any;
    try { body = JSON.parse(one(parsed.fields.payload) || '{}'); } catch { body = {}; }
    const v = validateCompanySubmission(body);
    // An IBF class also needs the IBF-STS answers (user rule, 2026-12-17: the IBF Company Form).
    const ibf = found.run.ibf ? validateIbfCompany(body) : null;
    const errors: Record<string, string> = { ...(v.ok ? {} : v.errors), ...(ibf && !ibf.ok ? ibf.errors : {}) };
    if (fileErrors.length) errors.documents = fileErrors.join('; ');
    else {
      const missing = companyDocumentsError(docs.length, body?.documentsByEmail);
      if (missing) errors.documents = missing;
    }
    if (!v.ok || Object.keys(errors).length) {
      return res.status(400).json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors: errors });
    }
    // A document attached to a learner must name a learner on the form.
    const nrics = new Set(v.data.learners.map((l) => l.nric));
    for (const doc of docs) if (doc.learnerNric && !nrics.has(doc.learnerNric)) doc.learnerNric = undefined;

    const result = await submitCompanyForm(found.intake, v.data, docs, ibf && ibf.ok ? ibf.data : null, { pending: found.pending });
    // The class may have arrived while the form was being filled in.
    if (found.pending) setImmediate(() => { void processOrderIntake(found.intake.id, { dryRun: false }).catch((e) => console.error('[company form] order not moved on:', e?.message)); });
    return res.status(200).json({ success: true, learners: result.learners, documents: result.documents, uploadFolder: result.uploadFolder, alreadyEnrolled: result.alreadyEnrolled, classPending: !!found.pending });
  } catch (err: any) {
    if (err instanceof CompanyFormError) return res.status(409).json({ success: false, error: err.message });
    console.error('[public company-enrolment] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  } finally {
    for (const file of temp) fs.promises.unlink(file).catch(() => undefined);
  }
}
