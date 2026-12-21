import pool from '../db';
import { pushEnrolmentToSsgForLearner } from '../ssg/pushEnrolmentToSsgForLearner';
import { mapRequestRow, missingEmployerDetails, resolveLocalEnrolment, REQUEST_COLUMNS } from './enrolmentDetailRequest';
import { STOPPED_REASON, isStopped } from '../sop/workflowStop';

/**
 * Enrol the learner of one SWDA enrolment form (enrolment_detail_request) on TPGateway: a REAL
 * SSG write. The one routine behind the staff button "Enrol on TPGateway" (E-Attendance →
 * Enrolment Requests) and the automatic enrolment of a storefront order's form
 * (lib/orderIntake/orderIntake.ts).
 *
 * Finds or creates the learner's account and place on the class first, so the TPGateway
 * enrolment ref has a record to live on, and stores the outcome on the request.
 */
export interface EnrolRequestOutcome {
  success: boolean;
  status: string;
  message: string;
  request: ReturnType<typeof mapRequestRow>;
}

export async function enrolDetailRequestOnTpg(
  reqRow: any, processedBy: string | null,
  /** `deferClassSettle`: the caller settles the class (Google event, trainer invitation) itself, later (the website order flow). */
  options: { deferClassSettle?: boolean } = {},
): Promise<EnrolRequestOutcome> {
  const finish = async (status: 'enrolled' | 'failed', ref: string | null, error: string | null) => {
    const updated = (await pool.query(
      `UPDATE enrolment_detail_request
          SET status = $2, enrolment_ref = COALESCE($3, enrolment_ref), last_error = $4,
              processed_at = NOW(), processed_by = $5, updated_at = NOW()
        WHERE id = $1
      RETURNING ${REQUEST_COLUMNS}`,
      [reqRow.id, status, ref, error, processedBy],
    )).rows[0];
    return mapRequestRow(updated);
  };

  // Stopped on the Execution tab (the form, or the website order it belongs to): the form is left as it is.
  const orderId = (await pool.query(`SELECT order_intake_id::text AS id FROM enrolment_detail_request WHERE id = $1`, [reqRow.id])
    .catch(() => ({ rows: [] as any[] }))).rows[0]?.id;
  if (await isStopped(`form:${reqRow.id}`, ...(orderId ? [`order:${orderId}`] : []))) {
    return { success: false, status: 'stopped', message: STOPPED_REASON, request: mapRequestRow(reqRow) };
  }

  // Company-sponsored: TPGateway needs the UEN and a contact, which the learner may have left blank.
  const missing = missingEmployerDetails(reqRow);
  if (missing.length) {
    const message = `Add the ${missing.join(', ')} (Edit company) before enrolling on TPGateway, or enrol on the TPGateway portal and use Enter Ref.`;
    return { success: false, status: 'error', message, request: await finish('failed', null, message) };
  }
  const local = await resolveLocalEnrolment(reqRow, { create: true, deferClassSettle: options.deferClassSettle });
  if (!local.ok) {
    return { success: false, status: 'error', message: local.error, request: await finish('failed', null, local.error) };
  }
  const employer = reqRow.sponsorship_type === 'Employer';
  const result = await pushEnrolmentToSsgForLearner(reqRow.course_run_uuid, { userId: local.userId }, {
    traineeName: reqRow.trainee_name,
    nric: reqRow.nric,
    dateOfBirth: reqRow.date_of_birth,
    contactNumber: reqRow.contact_number,
    email: reqRow.email,
    sponsorshipType: reqRow.sponsorship_type,
    employer: employer ? {
      uen: reqRow.employer_uen || '',
      contactName: reqRow.employer_contact_name || '',
      contactEmail: reqRow.employer_contact_email || '',
      contactNumber: reqRow.employer_contact_number || '',
    } : undefined,
  });
  const ok = result.status === 'synced' || result.status === 'already_enrolled';
  // A website order's learner is on the class only once TPGateway holds the enrolment (user rule,
  // 2026-12-17): the place this call made for a refused enrolment is taken back.
  if (!ok && local.created) await removeUnenrolledOrderPlace(reqRow.id, local.enrollmentUuid, local.userId, reqRow.course_run_uuid);
  const request = await finish(ok ? 'enrolled' : 'failed', ok ? result.enrolmentRef || null : null, ok ? null : result.message);
  return { success: ok, status: result.status, message: result.message, request };
}

/**
 * A website order's learner joins the class only after TPGateway has enrolled them with an enrolment
 * ID (user rule, 2026-12-17). TPGateway is asked through the learner's class place, so the place is
 * made first; when the enrolment is refused, the place THIS call made is removed again: only for a
 * form that came from a website order, only a place made in the last few minutes that holds no
 * enrolment ID, and its empty attendance placeholders. A learner who was on the class before
 * (walk-in, self-registration, the E-Attendance enrolment QR) is never touched. Never throws.
 */
async function removeUnenrolledOrderPlace(requestId: string, enrollmentUuid: string, userId: string, runUuid: string): Promise<void> {
  try {
    const fromOrder = (await pool.query(
      `SELECT 1 FROM enrolment_detail_request WHERE id = $1 AND order_intake_id IS NOT NULL`, [requestId],
    ).catch(() => ({ rowCount: 0 }))).rowCount;
    if (!fromOrder) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const gone = await client.query(
        `DELETE FROM enrollment
          WHERE id = $1 AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NULL
            AND raw_data->>'source' = 'enrolment-request' AND created_at > NOW() - INTERVAL '10 minutes'`, [enrollmentUuid]);
      if (gone.rowCount) {
        await client.query(
          `DELETE FROM course_attendance ca USING course_session cs
            WHERE cs.id = ca.session_id AND cs.course_run_id = $1 AND ca.user_id = $2
              AND ca.is_present = false AND ca.marked_via IS NULL`, [runUuid, userId]);
        await client.query(`UPDATE enrolment_detail_request SET enrollment_uuid = NULL WHERE id = $1`, [requestId]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  } catch (e: any) {
    console.warn('[enrolment-request] could not take the refused learner off the class:', e?.message);
  }
}
