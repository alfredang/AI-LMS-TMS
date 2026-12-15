import pool from '../db';
import { pushEnrolmentToSsgForLearner } from '../ssg/pushEnrolmentToSsgForLearner';
import { mapRequestRow, missingEmployerDetails, resolveLocalEnrolment, REQUEST_COLUMNS } from './enrolmentDetailRequest';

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

export async function enrolDetailRequestOnTpg(reqRow: any, processedBy: string | null): Promise<EnrolRequestOutcome> {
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

  // Company-sponsored: TPGateway needs the UEN and a contact, which the learner may have left blank.
  const missing = missingEmployerDetails(reqRow);
  if (missing.length) {
    const message = `Add the ${missing.join(', ')} (Edit company) before enrolling on TPGateway, or enrol on the TPGateway portal and use Enter Ref.`;
    return { success: false, status: 'error', message, request: await finish('failed', null, message) };
  }
  const local = await resolveLocalEnrolment(reqRow, { create: true });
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
  const request = await finish(ok ? 'enrolled' : 'failed', ok ? result.enrolmentRef || null : null, ok ? null : result.message);
  return { success: ok, status: result.status, message: result.message, request };
}
