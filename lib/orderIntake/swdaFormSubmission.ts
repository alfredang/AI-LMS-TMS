import { randomBytes } from 'node:crypto';
import pool from '../db';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { loadOrderIntakeSettings, type OrderIntakeSettings } from './orderIntakeSettings';
import { resolveOrderClass } from './orderIntakeClass';
import { reopenForRegistration } from '../class/reopenForRegistration';
import { alertOrdersInReview } from './orderReviewAlert';
import {
  INTAKE_COLUMNS, loadIntake, onOrderLearnerAlreadyEnrolled, onOrderSwdaFormSubmitted, processOrderIntake, type IntakeRow,
} from './orderIntake';
import { CompanyFormError, submitCompanyForm, type UploadedDoc } from './companySubmission';
import { pendingClassFor } from './heldCompanyForm';
import { companyDocumentsError, validateCompanySubmission, type OrderIntakeState, type Sponsorship } from './orderIntakeRule';
import {
  ensureEnrolmentDetailRequestTable, findEnrolmentRefByNric, getEnrolmentRunContext, validateEnrolmentDetails, NRIC_PATTERN,
} from '../learner/enrolmentDetailRequest';
import { claimCheck, claimIdFormatValid, cleanClaimId, mySkillsFutureCourseUrl } from '../proforma/proformaRule';
import { createProforma, formProformaFor, recordProformaClaim } from '../proforma/proformaStore';
import { lookupSfcClaim } from '../ssg/sfcClaimLookup';
import {
  SWDA_FORM_FLOW_OFF, SWDA_FORM_NO_DRIVE, SWDA_FORM_SOURCE, swdaCompanyHeldReason, swdaFormCourse, swdaFormItemId,
  swdaFormOrderSponsorships, swdaFormReference, swdaPersonalPayload, type SwdaFormCourse, type SwdaFormKind,
} from './swdaFormSubmissionRule';

/**
 * The website's SWDA Personal Form and SWDA Company Form (user request, 2026-12-21; rule and the
 * reasons: ./swdaFormSubmissionRule.ts). The storefront posts what was typed to
 * POST /api/external/swda-form-submission; from here on the form is the form of a website order:
 *
 *   Personal  the class is found (or imported from TPGateway) → the learner's request is saved → with
 *             SkillsFuture Credit, the proforma is made at once and its link answered, so the website
 *             shows it for download with the Claim ID box → the Website Registration - Personal flow
 *             carries on in the background (onOrderSwdaFormSubmitted: TPGateway enrolment, the result to
 *             Finance and Operations, the class and its trainer, the invoices). The Claim ID comes in
 *             with a second call (submitSwdaFormClaim): checked with SSG, recorded, and the net fee
 *             invoice follows.
 *   Company   the class is found → submitCompanyForm, as the TMS's own company form: documents to Google
 *             Drive and checked, the form to Finance and Operations, the learners enrolled on TPGateway
 *             when the documents cover every one, then the class, its trainer, the Enhanced SFEC and the
 *             company invoice (Website Registration - Company).
 *
 * `accepted: false` tells the storefront to email the form to staff itself: nothing typed is ever lost.
 */
export interface SwdaFormAnswer {
  /** 400: the fields to correct, keyed as the form's own field names. */
  fieldErrors?: Record<string, string>;
  /** The TMS took the form. False: the storefront emails it to staff, with `reason`. */
  accepted: boolean;
  reason?: string;
  /** The order number, or FORM-###### for a form with no website order. */
  reference?: string;
  /** False: the class is not in the TMS yet; the form waits on its order row (staff are told). */
  classFound?: boolean;
  detail?: string;
  class?: { title: string; courseRunId: string | null; startDate: string | null; endDate: string | null };
  alreadyEnrolled?: boolean;
  /** An IBF class: the TMS emails its own IBF form, which asks the IBF-STS questions. */
  formEmailed?: boolean;
  usesSfc?: boolean;
  proforma?: { number: string; url: string; fee: number; grant: number; grantLabel: string | null; gst: number; netFee: number } | null;
  mySkillsFutureUrl?: string;
  /** Sent back with the Claim ID (submitSwdaFormClaim). The storefront keeps it server-side. */
  claimRef?: string;
  learners?: number;
  documents?: number;
  /** Company: learners released to TPGateway enrolment at once (the documents cover every learner). */
  autoEnrolled?: number;
  /** Company: its own Google Drive folder for the documents (anyone with the link can edit). No `url`: emailed only. */
  uploadFolder?: { name: string; url: string | null; emailed: boolean } | null;
}

interface FormIntakeInput {
  kind: SwdaFormKind;
  course: SwdaFormCourse;
  sponsorship: Sponsorship;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  quantity: number;
  company: Record<string, unknown> | null;
  enhancedSfec: boolean | null;
  /** NRIC of the learner, or UEN and contact email of the company. */
  who: string;
  payload: Record<string, unknown>;
}

/** The order row the form runs on: the website order it names, else the form's own row. */
async function formIntake(input: FormIntakeInput): Promise<IntakeRow & { ownRow: boolean }> {
  await ensureOrderIntakeSchema();
  if (input.course.orderNumber) {
    const web = (await pool.query<IntakeRow>(
      `SELECT ${INTAKE_COLUMNS} FROM order_intake
        WHERE source = 'ai-mms' AND order_number = $1 AND UPPER(course_code) = $2 AND cancelled_at IS NULL
          AND state NOT IN ('cancelled', 'skipped') AND sponsorship = ANY($3::text[])
        ORDER BY created_at LIMIT 1`,
      [input.course.orderNumber, input.course.courseCode, swdaFormOrderSponsorships(input.kind)])).rows[0];
    if (web) return { ...web, ownRow: false };
  }
  const itemId = swdaFormItemId(input.kind, input.course.courseCode, input.course.startDate, input.who);
  const row = (await pool.query<IntakeRow>(
    `INSERT INTO order_intake (source, order_item_id, order_number, course_code, course_title, start_date, sponsorship,
        buyer_name, buyer_email, buyer_phone, quantity, company, token, state, source_payload, enhanced_sfec)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12::jsonb, $13, 'received', $14::jsonb, $15)
     ON CONFLICT (source, order_item_id) DO UPDATE SET
        course_title = COALESCE(EXCLUDED.course_title, order_intake.course_title), sponsorship = EXCLUDED.sponsorship,
        buyer_name = EXCLUDED.buyer_name, buyer_email = EXCLUDED.buyer_email, buyer_phone = EXCLUDED.buyer_phone,
        quantity = EXCLUDED.quantity, company = EXCLUDED.company, source_payload = EXCLUDED.source_payload,
        enhanced_sfec = EXCLUDED.enhanced_sfec, updated_at = NOW()
     RETURNING ${INTAKE_COLUMNS}`,
    [SWDA_FORM_SOURCE, itemId, swdaFormReference(itemId), input.course.courseCode, input.course.courseTitle || null,
      input.course.startDate, input.sponsorship, input.buyerName || null, input.buyerEmail || null, input.buyerPhone || null,
      input.quantity, JSON.stringify(input.company), randomBytes(24).toString('base64url'), JSON.stringify(input.payload),
      input.enhancedSfec])).rows[0];
  return { ...row, ownRow: true };
}

async function setState(id: string, state: OrderIntakeState, error: string | null, runRequest?: unknown) {
  await pool.query(
    `UPDATE order_intake SET state = $2, last_error = $3, run_request = COALESCE($4::jsonb, run_request), updated_at = NOW()
      WHERE id = $1 AND state NOT IN ('cancelled', 'skipped', 'enrolled')`,
    [id, state, error, runRequest ? JSON.stringify(runRequest) : null]);
}

type ClassStep = { ok: true; runUuid: string } | { ok: false; state: 'class_pending' | 'review'; detail: string };

/** Step 1 of the order flow, done now: the class in the TMS, imported from TPGateway when it is only there. */
async function intakeClass(row: IntakeRow, settings: OrderIntakeSettings): Promise<ClassStep> {
  if (row.course_run_uuid) return { ok: true, runUuid: row.course_run_uuid };
  const newRegistration = !row.historical_calendar_only && ['received', 'class_pending'].includes(row.state);
  const resolved = await resolveOrderClass(
    { courseCode: row.course_code, startDate: row.start_date, endDate: row.end_date, externalRunId: row.external_run_id },
    { dryRun: false, newRegistration, autoCreateRun: settings.autoCreateRun, pendingRequest: row.run_request });
  if (resolved.status === 'found') {
    if (newRegistration) await reopenForRegistration(resolved.courseRunUuid, { orderId: row.id });
    else await pool.query(`UPDATE order_intake SET course_run_uuid = $2, updated_at = NOW() WHERE id = $1`, [row.id, resolved.courseRunUuid]);
    return { ok: true, runUuid: resolved.courseRunUuid };
  }
  if (resolved.status === 'review') { await setState(row.id, 'review', resolved.reason); return { ok: false, state: 'review', detail: resolved.reason }; }
  if (resolved.status === 'run_requested') {
    await setState(row.id, 'class_pending', null, { jobId: resolved.jobId, requestedAt: new Date().toISOString() });
    return { ok: false, state: 'class_pending', detail: `The course run is being created on TPGateway (${resolved.detail}).` };
  }
  if (resolved.status === 'waiting') { await setState(row.id, 'class_pending', resolved.detail); return { ok: false, state: 'class_pending', detail: resolved.detail }; }
  return { ok: false, state: 'class_pending', detail: 'The class is not in the LMS yet.' };
}

const reviewAlert = () => { void alertOrdersInReview({ dryRun: false }).catch(() => undefined); };
const later = (work: () => Promise<unknown>) => setImmediate(() => { void work().catch((e) => console.error('[swda-form]', e?.message)); });

// ── SWDA Personal Form ────────────────────────────────────────────────────────────────────

export async function submitSwdaPersonalForm(body: any): Promise<SwdaFormAnswer> {
  const course = swdaFormCourse(body);
  const v = validateEnrolmentDetails(body);
  const fieldErrors = { ...(course.ok ? {} : course.errors), ...(v.ok ? {} : v.errors) };
  if (!course.ok || !v.ok) return { accepted: false, fieldErrors };
  const settings = await loadOrderIntakeSettings();
  if (!settings.enabled) return { accepted: false, reason: SWDA_FORM_FLOW_OFF };

  const d = v.data;
  const self = d.sponsorshipType === 'Individual';
  const usesSfc = self && d.usesSfc === true;
  const intake = await formIntake({
    kind: 'personal', course: course.data, sponsorship: self ? 'self' : 'unknown',
    buyerName: d.traineeName, buyerEmail: d.email, buyerPhone: d.contactNumber, quantity: 1,
    company: self ? null : { name: d.employerName, uen: d.employerUen, contactName: d.employerContactName, contactEmail: d.employerContactEmail, contactPhone: d.employerContactNumber },
    enhancedSfec: null, who: d.nric, payload: swdaPersonalPayload(course.data, d),
  });
  const reference = intake.order_number || undefined;

  const cls = await intakeClass(intake, settings);
  if (!cls.ok) {
    if (cls.state === 'review') reviewAlert();
    return { accepted: true, reference, classFound: false, detail: cls.detail };
  }
  const run = await getEnrolmentRunContext(cls.runUuid);
  if (!run || !run.ssgEnrolable) {
    const why = 'The class of this form is not a funded class in the LMS.';
    await setState(intake.id, 'review', why); reviewAlert();
    return { accepted: true, reference, classFound: false, detail: why };
  }
  const klass = { title: run.title, courseRunId: run.course_run_id, startDate: run.start_date, endDate: run.end_date };
  if (run.ibf) {
    // The IBF-STS questions are on the TMS's IBF Personal Form: the order flow emails it to the learner.
    later(() => processOrderIntake(intake.id, { dryRun: false }));
    return { accepted: true, reference, classFound: true, class: klass, formEmailed: true };
  }

  await ensureEnrolmentDetailRequestTable();
  const ref = await findEnrolmentRefByNric(run.id, d.nric);
  if (ref) {
    await onOrderLearnerAlreadyEnrolled(intake.id);
    return { accepted: true, reference, classFound: true, class: klass, alreadyEnrolled: true };
  }
  const saved = (await pool.query<{ id: string }>(
    `INSERT INTO enrolment_detail_request
       (course_run_uuid, trainee_name, nric, contact_number, email, date_of_birth, sponsorship_type, employer_name, employer_uen,
        employer_contact_name, employer_contact_email, employer_contact_number, nationality, uses_sfc, order_intake_id)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (course_run_uuid, nric) DO UPDATE SET
       trainee_name = EXCLUDED.trainee_name, contact_number = EXCLUDED.contact_number, email = EXCLUDED.email,
       date_of_birth = EXCLUDED.date_of_birth, sponsorship_type = EXCLUDED.sponsorship_type, nationality = EXCLUDED.nationality,
       -- A claim already on record keeps its SkillsFuture Credit answer.
       uses_sfc = CASE WHEN NULLIF(TRIM(COALESCE(enrolment_detail_request.sfc_claim_id, '')), '') IS NULL THEN EXCLUDED.uses_sfc ELSE enrolment_detail_request.uses_sfc END,
       employer_name = EXCLUDED.employer_name, employer_uen = EXCLUDED.employer_uen,
       employer_contact_name = EXCLUDED.employer_contact_name, employer_contact_email = EXCLUDED.employer_contact_email,
       employer_contact_number = EXCLUDED.employer_contact_number, order_intake_id = EXCLUDED.order_intake_id,
       status = 'submitted', last_error = NULL, updated_at = NOW()
     WHERE enrolment_detail_request.status <> 'enrolled'
     RETURNING id::text`,
    [run.id, d.traineeName, d.nric, d.contactNumber, d.email, d.dateOfBirth, d.sponsorshipType,
      self ? null : d.employerName || null, self ? null : d.employerUen || null, self ? null : d.employerContactName || null,
      self ? null : d.employerContactEmail || null, self ? null : d.employerContactNumber || null,
      d.nationality, self ? usesSfc : null, intake.id])).rows[0];
  if (!saved) {
    await onOrderLearnerAlreadyEnrolled(intake.id);
    return { accepted: true, reference, classFound: true, class: klass, alreadyEnrolled: true };
  }

  // Proforma Invoice Subflow, now: the website shows the PDF for download with the Claim ID box. When
  // QuickBooks cannot make it, the order flow emails it on its next pass (sendOrderSfcProformas).
  let proforma: SwdaFormAnswer['proforma'] = null;
  let courseCode = run.course_code;
  if (usesSfc) {
    try {
      const p = await createProforma({
        courseRunUuid: run.id,
        learner: { name: d.traineeName, email: d.email, nric: d.nric, nationality: d.nationality, dateOfBirth: d.dateOfBirth },
      });
      await pool.query(`UPDATE enrolment_detail_request SET proforma_id = $2::uuid, updated_at = NOW() WHERE id = $1`, [saved.id, p.id]);
      proforma = { number: p.number, url: p.url, fee: p.amounts.fee, grant: p.amounts.grant, grantLabel: p.amounts.grantLabel, gst: p.amounts.gst, netFee: p.amounts.netFee };
      courseCode = p.courseCode || courseCode;
    } catch (e: any) {
      console.error(`[swda-form] proforma for ${reference} not made:`, e?.message);
    }
  }
  // The rest of Website Registration - Personal, after the website has its answer.
  later(() => onOrderSwdaFormSubmitted(intake.id, saved.id));
  return {
    accepted: true, reference, classFound: true, class: klass, usesSfc,
    ...(usesSfc ? { proforma, mySkillsFutureUrl: mySkillsFutureCourseUrl(courseCode), claimRef: intake.token } : {}),
  };
}

/**
 * The Claim ID a learner types on the website after submitting the SkillsFuture Credit claim: checked with
 * SSG (View Claim Details), recorded on the proforma and the learner's request; SSG not reachable =
 * recorded unverified for Finance. The order flow then bills (the net fee invoice shows the claim).
 */
export async function submitSwdaFormClaim(body: any): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = String(body?.claimRef || '').trim();
  const nric = String(body?.nric || '').trim().toUpperCase();
  const claimId = cleanClaimId(body?.claimId);
  const gone = { status: 404, body: { success: false, error: 'This form is no longer open for a Claim ID. Reply to the proforma invoice email with your Claim ID.' } };
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token) || !NRIC_PATTERN.test(nric)) return gone;
  if (!claimIdFormatValid(claimId)) {
    return { status: 400, body: { success: false, error: 'Check the Claim ID.', fieldErrors: { claimId: 'Enter the Claim ID shown on MySkillsFuture after you submitted the claim.' } } };
  }
  const intake = await loadIntake({ token });
  if (!intake?.course_run_uuid || intake.cancelled_at) return gone;
  await ensureEnrolmentDetailRequestTable();
  const request = (await pool.query<{ id: string; trainee_name: string; email: string | null; nationality: string | null; date_of_birth: string | null }>(
    `SELECT id::text, trainee_name, email, nationality, date_of_birth::text FROM enrolment_detail_request
      WHERE order_intake_id = $1 AND course_run_uuid = $2 AND nric = $3 AND sponsorship_type = 'Individual' AND status <> 'dismissed'`,
    [intake.id, intake.course_run_uuid, nric])).rows[0];
  if (!request) return gone;

  let proforma = await formProformaFor(intake.course_run_uuid, nric);
  if (!proforma) {
    await createProforma({
      courseRunUuid: intake.course_run_uuid,
      learner: { name: request.trainee_name, email: request.email, nric, nationality: request.nationality, dateOfBirth: request.date_of_birth },
    }).catch((e) => console.error('[swda-form] proforma for the claim not made:', e?.message));
    proforma = await formProformaFor(intake.course_run_uuid, nric);
  }
  if (!proforma) return { status: 503, body: { success: false, error: 'We could not make your proforma invoice just now. Please try again in a few minutes.' } };

  const check = claimCheck(await lookupSfcClaim(claimId, nric), { courseCode: proforma.course_code });
  if (!check.ok) return { status: 400, body: { success: false, error: check.error, fieldErrors: { claimId: check.error } } };
  await recordProformaClaim(proforma.id, {
    claimId, status: check.verified ? check.status : null, amount: check.verified ? check.amount : null,
    verified: check.verified, note: check.verified ? null : check.reason,
  });
  await pool.query(
    `UPDATE enrolment_detail_request
        SET uses_sfc = TRUE, sfc_claim_id = $2, sfc_claim_status = $3, sfc_claim_verified = $4, sfc_amount = COALESCE($5, sfc_amount),
            proforma_id = $6::uuid, updated_at = NOW()
      WHERE id = $1`,
    [request.id, claimId, check.verified ? check.status : null, check.verified, check.verified ? check.amount : null, proforma.id]);
  // The invoices wait for the Claim ID: the order moves on now.
  later(() => processOrderIntake(intake.id, { dryRun: false }));
  return {
    status: 200,
    body: { success: true, claim: { claimId, verified: check.verified, status: check.verified ? check.status : null, amount: check.verified ? check.amount : null } },
  };
}

// ── SWDA Company Form ─────────────────────────────────────────────────────────────────────

export async function submitSwdaCompanyForm(body: any, docs: UploadedDoc[], fileErrors: string[] = []): Promise<SwdaFormAnswer> {
  const course = swdaFormCourse(body);
  const v = validateCompanySubmission(body);
  const fieldErrors: Record<string, string> = { ...(course.ok ? {} : course.errors), ...(v.ok ? {} : v.errors) };
  if (fileErrors.length) fieldErrors.documents = fileErrors.join('; ');
  else {
    const missing = companyDocumentsError(docs.length, body?.documentsByEmail);
    if (missing) fieldErrors.documents = missing;
  }
  if (!course.ok || !v.ok || Object.keys(fieldErrors).length) return { accepted: false, fieldErrors };
  const settings = await loadOrderIntakeSettings();
  if (!settings.enabled) return { accepted: false, reason: SWDA_FORM_FLOW_OFF };
  if (!settings.driveParentFolderId) return { accepted: false, reason: SWDA_FORM_NO_DRIVE };

  const d = v.data;
  const company = { name: d.companyName, uen: d.uen, contactName: d.contactName, contactEmail: d.contactEmail, contactPhone: d.contactPhone };
  const intake = await formIntake({
    kind: 'company', course: course.data, sponsorship: 'company',
    buyerName: d.contactName, buyerEmail: d.contactEmail, buyerPhone: d.contactPhone, quantity: d.learners.length,
    company, enhancedSfec: d.plansSfec === true, who: `${d.uen}:${d.contactEmail}`,
    payload: { swdaForm: 'company', orderNumberGiven: course.data.orderNumber || null, company },
  });
  const reference = intake.order_number || undefined;

  // A document attached to a learner must name a learner on the form.
  const nrics = new Set(d.learners.map((l) => l.nric));
  for (const doc of docs) if (doc.learnerNric && !nrics.has(doc.learnerNric)) doc.learnerNric = undefined;

  const cls = await intakeClass(intake, settings);
  if (!cls.ok) {
    // The form and its documents are kept and run when the class is there (heldCompanyForm.ts). Staff get them from
    // the TMS with the document check (user rule, 2027-01-02), beside the website's own email. An IBF class needs the IBF-STS answers, which this form does not ask for.
    const pending = await pendingClassFor(intake);
    if (pending && !pending.ibf) {
      const result = await submitCompanyForm(intake, d, docs, null, { pending });
      if (cls.state === 'review') reviewAlert();
      return { accepted: true, reference, classFound: false, detail: `${cls.detail} The LMS keeps the form and its documents, and enrols the learners when the class is there.`,
        learners: result.learners, documents: result.documents, uploadFolder: result.uploadFolder };
    }
    if (intake.ownRow) { await setState(intake.id, 'review', swdaCompanyHeldReason(d.companyName, d.learners.length, cls.detail)); reviewAlert(); }
    return { accepted: false, reference, classFound: false, reason: cls.detail };
  }
  const run = await getEnrolmentRunContext(cls.runUuid);
  if (!run || !run.ssgEnrolable) {
    const why = 'The class of this form is not a funded class in the LMS.';
    if (intake.ownRow) { await setState(intake.id, 'review', swdaCompanyHeldReason(d.companyName, d.learners.length, why)); reviewAlert(); }
    return { accepted: false, reference, classFound: false, reason: why };
  }
  const klass = { title: run.title, courseRunId: run.course_run_id, startDate: run.start_date, endDate: run.end_date };
  if (run.ibf) {
    later(() => processOrderIntake(intake.id, { dryRun: false }));
    return { accepted: false, reference, classFound: true, class: klass, formEmailed: true,
      reason: 'An IBF class: the LMS emails the company its IBF Company Form, which asks the IBF-STS questions.' };
  }
  try {
    const result = await submitCompanyForm({ ...intake, course_run_uuid: cls.runUuid }, d, docs, null);
    return {
      accepted: true, reference, classFound: true, class: klass, learners: result.learners, documents: result.documents,
      autoEnrolled: result.autoEnrolled, uploadFolder: result.uploadFolder, alreadyEnrolled: result.alreadyEnrolled === result.learners,
    };
  } catch (e: any) {
    if (e instanceof CompanyFormError) return { accepted: false, reference, classFound: true, class: klass, reason: e.message };
    throw e;
  }
}
