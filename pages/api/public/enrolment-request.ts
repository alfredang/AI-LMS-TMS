import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { limited } from '../../../lib/android/auth';
import {
  ensureEnrolmentDetailRequestTable, getEnrolmentRunContext, findEnrolmentRefByNric, validateEnrolmentDetails, NRIC_PATTERN,
  isEnrolledByName, resolveLocalEnrolment, REQUEST_COLUMNS,
} from '../../../lib/learner/enrolmentDetailRequest';
import { classEndedMessage } from '../../../lib/class/selfRegistrationRule';
import { maskEmail } from '../../../lib/attendance/checkin';
import { validateIbfPersonal } from '../../../lib/forms/ibfFormRule';
import { onOrderLearnerAlreadyEnrolled, onOrderSwdaFormSubmitted, openOrderForLearnerEmail, orderForSwdaForm } from '../../../lib/orderIntake/orderIntake';
import { daForSwdaForm, onDaIdentityFormSubmitted } from '../../../lib/directApplicationIdentityRequest';
import { claimCheck, claimIdFormatValid, cleanClaimId, mySkillsFutureCourseUrl } from '../../../lib/proforma/proformaRule';
import { createProforma, formProformaFor, linkProformaToUser, recordProformaClaim } from '../../../lib/proforma/proformaStore';
import { lookupSfcClaim } from '../../../lib/ssg/sfcClaimLookup';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUBLIC: the /enrol/[runId] page a learner reaches by scanning the class's SWDA Enrolment QR code
 * (class page → SWDA Enrolment, or the E-Attendance page). The link carries the class's
 * unguessable UUID.
 *
 * GET  ?run=[&order=]                            → the class shown on the form
 * POST { run, action: 'check', nric, traineeName } → { enrolled, enrolmentRef?, pending? } — enrolled
 *                                                   when the NRIC or the exact name is on the class's
 *                                                   SWDA enrolments
 * POST { run, action: 'proforma', ...details }   → SkillsFuture Credit = Yes (user rule, 2026-12-18): the
 *                                                   Proforma Invoice Subflow makes the learner's proforma
 *                                                   (lib/proforma) and answers its PDF link, the figures and
 *                                                   the course's MySkillsFuture page for the claim
 * POST { run, action: 'claim', nric, claimId }    → checks the Claim ID with SSG (View Claim Details) and
 *                                                   records it on the proforma; SSG not reachable = recorded
 *                                                   unverified, for Finance to check, never a dead end
 * POST { run, action: 'submit', ...details }     → store the learner's details for staff to enrol on
 *                                                   TPGateway, and register the learner on the class
 *                                                   (account + local enrolment) so they can sign in
 *                                                   with an email code. A learner already on SWDA is
 *                                                   registered on the class too (nothing goes to staff).
 *                                                   Submitting again with another email moves an unused
 *                                                   registration to that email.
 *
 * `order` is the token of a storefront order (lib/orderIntake): the form email sent to the buyer
 * carries it. It opens the form before the 14-day QR window, fills in the buyer's own name and
 * email, and after the submit a self-sponsored learner is enrolled on TPGateway and staff get the
 * form data by email (onOrderSwdaFormSubmitted).
 *
 * `da` is the token of a Direct Application that has no NRIC / ID (lib/directApplicationIdentityRule.ts):
 * the form email sent to that learner carries it. It opens the form before the 14-day QR window and
 * fills in the name and email of the application; after the submit the NRIC and date of birth are
 * written to the application and its automation carries on (onDaIdentityFormSubmitted).
 *
 * Never returns anyone's stored personal details: a check answers only "enrolled" (with the ref
 * only for a matching NRIC) or "not yet". Nothing is sent to SSG — staff review the requests and
 * enrol the learner from the E-Attendance page. Rate limited per IP (generous: a class shares the
 * venue Wi-Fi) and per NRIC.
 */
function clientIp(req: NextApiRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim();
  return first || req.socket?.remoteAddress || 'unknown';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const runUuid = String((req.method === 'GET' ? req.query.run : req.body?.run) || '').trim();
  if (!UUID_RE.test(runUuid)) return res.status(400).json({ success: false, error: 'This enrolment link is not valid.' });

  try {
    const run = await getEnrolmentRunContext(runUuid);
    if (!run) return res.status(404).json({ success: false, error: 'This enrolment link is not valid.' });

    const orderToken = String((req.method === 'GET' ? req.query.order : req.body?.order) || '').trim();
    const order = orderToken ? await orderForSwdaForm(orderToken, run.id) : null;
    const daToken = String((req.method === 'GET' ? req.query.da : req.body?.da) || '').trim();
    const da = daToken ? await daForSwdaForm(daToken, run.id) : null;
    const open = run.open || !!order?.open || !!da?.open;

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        available: open && run.ssgEnrolable,
        ...(!open && run.ended ? { closedReason: classEndedMessage(run.end_date || run.start_date) } : {}),
        // An IBF class: the page is the IBF Personal Form, with the IBF-STS section.
        ibf: run.ibf,
        ...(order ? { prefill: order.prefill } : da ? { prefill: da.prefill } : {}),
        course: { title: run.title, code: run.course_code, courseRunId: run.course_run_id, startDate: run.start_date, endDate: run.end_date },
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    if (!open || !run.ssgEnrolable) {
      return res.status(409).json({ success: false, error: run.ended && !open ? classEndedMessage(run.end_date || run.start_date) : 'This class is not open for enrolment requests.' });
    }

    const action = String(req.body?.action || '');
    if (await limited(`enrol-request:ip:${clientIp(req)}`, 200, 60)) {
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later or ask your trainer.' });
    }
    await ensureEnrolmentDetailRequestTable();

    if (action === 'check') {
      const nric = String(req.body?.nric || '').trim().toUpperCase();
      if (!NRIC_PATTERN.test(nric)) {
        return res.status(400).json({ success: false, error: 'Enter a valid NRIC/FIN, e.g. S1234567A.' });
      }
      const ref = await findEnrolmentRefByNric(run.id, nric);
      if (ref) return res.status(200).json({ success: true, enrolled: true, enrolmentRef: ref });
      const traineeName = String(req.body?.traineeName || '').trim();
      if (traineeName && (await isEnrolledByName(run.id, traineeName))) {
        return res.status(200).json({ success: true, enrolled: true, enrolmentRef: null });
      }
      const pending = (await pool.query(
        `SELECT 1 FROM enrolment_detail_request WHERE course_run_uuid = $1 AND nric = $2 AND status IN ('submitted', 'failed')`,
        [run.id, nric]
      )).rows.length > 0;
      return res.status(200).json({ success: true, enrolled: false, pending });
    }

    if (action === 'proforma') {
      // Proforma Invoice Subflow: the details are checked exactly as on submit, then the proforma is made.
      const pv = validateEnrolmentDetails(req.body);
      const pIbf = run.ibf ? validateIbfPersonal(req.body) : null;
      const pErrors = { ...(pv.ok ? {} : pv.errors), ...(pIbf && !pIbf.ok ? pIbf.errors : {}) };
      if (!pv.ok || Object.keys(pErrors).length) {
        return res.status(400).json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors: pErrors });
      }
      if (pv.data.sponsorshipType !== 'Individual' || !pv.data.usesSfc) {
        return res.status(400).json({ success: false, error: 'A proforma is made here only for a self-sponsored learner using SkillsFuture Credit.' });
      }
      if (await limited(`enrol-proforma:${run.id}:${pv.data.nric}`, 10, 60)) {
        res.setHeader('Retry-After', '3600');
        return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later.' });
      }
      // The proforma is a QuickBooks Estimate (lib/proforma/proformaEstimate.ts): when QuickBooks cannot make
      // it, the learner tries again; there is no proforma made any other way (user rule, 2026-12-18).
      let p: Awaited<ReturnType<typeof createProforma>>;
      try {
        p = await createProforma({
          courseRunUuid: run.id,
          learner: { name: pv.data.traineeName, email: pv.data.email, nric: pv.data.nric, nationality: pv.data.nationality, dateOfBirth: pv.data.dateOfBirth },
        });
      } catch (e: any) {
        console.error(`[public enrolment-request] QuickBooks proforma failed for run ${run.id}:`, e?.message);
        res.setHeader('Retry-After', '120');
        return res.status(503).json({ success: false, error: 'We could not make your proforma invoice just now. Please press Next again in a few minutes.' });
      }
      return res.status(200).json({
        success: true,
        proforma: { number: p.number, url: p.url, fee: p.amounts.fee, grant: p.amounts.grant, grantLabel: p.amounts.grantLabel, gst: p.amounts.gst, netFee: p.amounts.netFee },
        mySkillsFutureUrl: mySkillsFutureCourseUrl(p.courseCode),
      });
    }

    if (action === 'claim') {
      const nric = String(req.body?.nric || '').trim().toUpperCase();
      const claimId = cleanClaimId(req.body?.claimId);
      if (!NRIC_PATTERN.test(nric)) return res.status(400).json({ success: false, error: 'Enter a valid NRIC/FIN on the first page.' });
      if (!claimIdFormatValid(claimId)) {
        return res.status(400).json({ success: false, error: 'Check the Claim ID.', fieldErrors: { claimId: 'Enter the Claim ID shown on MySkillsFuture after you submitted the claim.' } });
      }
      const proforma = await formProformaFor(run.id, nric);
      if (!proforma) return res.status(409).json({ success: false, error: 'Download the proforma invoice first, then submit your claim.' });
      if (await limited(`enrol-claim:${run.id}:${nric}`, 10, 60)) {
        res.setHeader('Retry-After', '3600');
        return res.status(429).json({ success: false, error: 'Too many attempts. Please try again later.' });
      }
      const found = await lookupSfcClaim(claimId, nric);
      const check = claimCheck(found, { courseCode: proforma.course_code });
      if (!check.ok) return res.status(400).json({ success: false, error: check.error, fieldErrors: { claimId: check.error } });
      if (!check.verified) console.warn(`[public enrolment-request] claim ${claimId} recorded unverified: ${check.reason}`);
      await recordProformaClaim(proforma.id, {
        claimId,
        status: check.verified ? check.status : null,
        amount: check.verified ? check.amount : null,
        verified: check.verified,
        note: check.verified ? null : check.reason,
      });
      return res.status(200).json({
        success: true,
        claim: { claimId, verified: check.verified, status: check.verified ? check.status : null, amount: check.verified ? check.amount : null },
      });
    }

    if (action !== 'submit') return res.status(400).json({ success: false, error: 'Unknown action' });

    const v = validateEnrolmentDetails(req.body);
    // An IBF class also needs the IBF-STS answers (user rule, 2026-12-17: the IBF Personal Form).
    const ibf = run.ibf ? validateIbfPersonal(req.body) : null;
    const fieldErrors = { ...(v.ok ? {} : v.errors), ...(ibf && !ibf.ok ? ibf.errors : {}) };
    if (!v.ok || Object.keys(fieldErrors).length) {
      return res.status(400).json({ success: false, error: 'Please correct the highlighted fields.', fieldErrors });
    }
    const d = v.data;
    const ibfInfo = ibf && ibf.ok ? ibf.data : null;
    // SkillsFuture Credit = Yes: the claim step must have recorded this Claim ID on the learner's proforma.
    const usesSfc = d.sponsorshipType === 'Individual' && !!d.usesSfc;
    const formProforma = usesSfc ? await formProformaFor(run.id, d.nric) : null;
    if (usesSfc) {
      const claimId = cleanClaimId(req.body?.claimId);
      if (!formProforma || !formProforma.sfc_claim_id || formProforma.sfc_claim_id !== claimId) {
        return res.status(400).json({
          success: false, error: 'Go back to the SkillsFuture Credit step and check your Claim ID first.',
          fieldErrors: { claimId: 'Check your Claim ID first.' },
        });
      }
    }
    if (await limited(`enrol-request:nric:${run.id}:${d.nric}`, 10, 60)) {
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({ success: false, error: 'Too many attempts. Please ask your trainer.' });
    }

    // Class registration (account + local enrolment) so the learner can sign in with an email code
    // and see the class. `signIn` tells the page which email does that: the one just typed, or
    // (masked) the email of the account that already holds this learner's place on the class.
    const register = async (row: any, opts: { matchName?: boolean } = {}) => {
      try {
        const local = await resolveLocalEnrolment(row, { create: true, ...opts });
        if (!local.ok) {
          console.warn('[public enrolment-request] class registration skipped:', local.error);
          // Only the generic reason reaches the page: the detailed one names another account.
          return { registered: false, local: null, signIn: { registrationIssue: 'We could not set up your sign-in with this email. Your trainer will help you.' } };
        }
        const typed = local.signInEmail === d.email;
        return { registered: true, local, signIn: { signInWithThisEmail: typed, email: typed ? d.email : maskEmail(local.signInEmail) } };
      } catch (e: any) {
        console.error('[public enrolment-request] class registration failed:', e?.message);
        return { registered: false, local: null, signIn: {} };
      }
    };

    // Already enrolled on SWDA: nothing goes to staff, but the learner is still registered on the
    // class here, so the email they use opens it.
    const ref = await findEnrolmentRefByNric(run.id, d.nric);
    const enrolledByName = !ref && (await isEnrolledByName(run.id, d.traineeName));
    if (ref || enrolledByName) {
      const r = await register(
        { course_run_uuid: run.id, nric: d.nric, email: d.email, trainee_name: d.traineeName, contact_number: d.contactNumber, date_of_birth: d.dateOfBirth },
        { matchName: true }
      );
      if (r.local && ref) {
        // Keep the SWDA ref with the class registration (never replaces one already there).
        await pool.query(
          `UPDATE enrollment SET enrolment_id = $1, nric = COALESCE(NULLIF(nric, ''), $3), updated_at = NOW()
            WHERE id = $2 AND NULLIF(TRIM(enrolment_id), '') IS NULL`,
          [ref, r.local.enrollmentUuid, d.nric]
        ).catch((e) => console.warn('[public enrolment-request] could not store the ref:', e?.message));
      }
      // A plain-link form (no order link) of a learner with an open website order closes that order too.
      const orderId = order?.id ?? (!da ? await openOrderForLearnerEmail(run.id, d.email) : null);
      if (orderId) void onOrderLearnerAlreadyEnrolled(orderId);
      // The application still needs the ID: its own run then finds the enrolment that is already on SSG.
      if (da) setImmediate(() => { void onDaIdentityFormSubmitted(da.id, { nric: d.nric, dateOfBirth: d.dateOfBirth, contactNumber: d.contactNumber }); });
      return res.status(200).json({ success: true, enrolled: true, enrolmentRef: ref || null, registered: r.registered, ...r.signIn });
    }

    const employer = d.sponsorshipType === 'Employer';
    const saved = await pool.query(
      `INSERT INTO enrolment_detail_request
         (course_run_uuid, trainee_name, nric, contact_number, email, date_of_birth,
          sponsorship_type, employer_name, employer_uen, employer_contact_name, employer_contact_email, employer_contact_number,
          nationality, uses_sfc, sfc_amount, sfc_balance_checked, ibf_info,
          sfc_claim_id, sfc_claim_status, sfc_claim_verified, proforma_id)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, $19, $20, $21::uuid)
       ON CONFLICT (course_run_uuid, nric) DO UPDATE SET
         trainee_name = EXCLUDED.trainee_name, contact_number = EXCLUDED.contact_number,
         email = EXCLUDED.email, date_of_birth = EXCLUDED.date_of_birth, sponsorship_type = EXCLUDED.sponsorship_type,
         nationality = EXCLUDED.nationality,
         uses_sfc = EXCLUDED.uses_sfc, sfc_amount = EXCLUDED.sfc_amount, sfc_balance_checked = EXCLUDED.sfc_balance_checked,
         ibf_info = EXCLUDED.ibf_info,
         sfc_claim_id = EXCLUDED.sfc_claim_id, sfc_claim_status = EXCLUDED.sfc_claim_status,
         sfc_claim_verified = EXCLUDED.sfc_claim_verified, proforma_id = EXCLUDED.proforma_id,
         employer_name = EXCLUDED.employer_name, employer_uen = EXCLUDED.employer_uen,
         employer_contact_name = EXCLUDED.employer_contact_name, employer_contact_email = EXCLUDED.employer_contact_email,
         employer_contact_number = EXCLUDED.employer_contact_number,
         status = 'submitted', last_error = NULL, updated_at = NOW()
       WHERE enrolment_detail_request.status <> 'enrolled'
       RETURNING ${REQUEST_COLUMNS}`,
      [
        run.id, d.traineeName, d.nric, d.contactNumber, d.email, d.dateOfBirth, d.sponsorshipType,
        // Company UEN and contact details are optional on the form: blank is stored as NULL.
        employer ? d.employerName : null, (employer && d.employerUen) || null, (employer && d.employerContactName) || null,
        (employer && d.employerContactEmail) || null, (employer && d.employerContactNumber) || null,
        d.nationality,
        employer ? null : usesSfc,
        // The SkillsFuture Credit amount is the claim's, as SSG gave it on the claim step; until SSG has
        // it, what the learner said at the storefront checkout they will claim (the order's learner.sfcAmount).
        usesSfc ? (formProforma?.sfc_claim_amount || order?.prefill.sfcAmount || null) : null,
        null,
        ibfInfo ? JSON.stringify(ibfInfo) : null,
        usesSfc ? formProforma?.sfc_claim_id ?? null : null,
        usesSfc ? formProforma?.sfc_claim_status ?? null : null,
        usesSfc ? formProforma?.sfc_claim_verified ?? null : null,
        usesSfc ? formProforma?.id ?? null : null,
      ]
    );

    // Register the learner on this class straight away. The SWDA enrolment itself is still done
    // by staff on TPGateway. A website order's learner is the exception (user rule, 2026-12-17):
    // they join the class only after TPGateway has enrolled them and the result has reached the
    // Finance and Operations teams (lib/orderIntake/orderIntake.ts).
    const row = saved.rows[0];
    const r = row && !order ? await register(row) : { registered: false, local: null, signIn: {} };
    // The proforma's copy goes on the learner's account (Billing History). Before an account exists it is
    // found by the learner's email.
    if (usesSfc && r.local?.userId) {
      await linkProformaToUser(run.id, d.nric, r.local.userId).catch((e) => console.warn('[public enrolment-request] proforma link:', e?.message));
    }
    // From a storefront order: enrol a self-sponsored learner on TPGateway and email staff, after
    // the learner has their answer.
    // The plain form (no order link) from a learner who has an open website order for this class: the
    // order's flow enrols them on TPGateway and bills them, as if they had used the order link (2026-12-23).
    const plainFormOrderId = !order && !da && row ? await openOrderForLearnerEmail(run.id, d.email) : null;
    if (order && row) setImmediate(() => { void onOrderSwdaFormSubmitted(order.id, row.id); });
    else if (plainFormOrderId && row) setImmediate(() => { void onOrderSwdaFormSubmitted(plainFormOrderId, row.id); });
    // From a Direct Application with no NRIC / ID: the application now has it, so its automation carries on.
    else if (da && row) setImmediate(() => { void onDaIdentityFormSubmitted(da.id, { nric: d.nric, dateOfBirth: d.dateOfBirth, contactNumber: d.contactNumber }, row.id); });
    return res.status(200).json({ success: true, enrolled: false, submitted: true, registered: r.registered, ...r.signIn });
  } catch (err: any) {
    console.error('[public enrolment-request] failed:', err?.message);
    return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
  }
}
