import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { mergeTaggedTrainers } from '../../../lib/trainers/taggedTrainers';
import { classMemberSql } from '../../../lib/enrolment/classMembership';
import { ensureClassMembershipTables } from '../../../lib/enrolment/classMembershipTables';
import { formatClassVenue, getTenantDefaultClassVenue } from '../../../lib/class/classVenue';

interface TrainerInfo {
  tel: string | null;
  invitationStatus: string | null;
  calendarStatus: string | null;
  cohostStatus: string | null;
  cohostMessage: string | null;
}

interface ClassDetailsResponse {
  success: boolean;
  data?: {
    courseTitle: string;
    operationalSummary: {
      trainer: string;
      startDate: string;
      endDate: string;
      classType: string;
      mode: string;
      venue: string | null;
      overallAssessment: string;
      tgsRef: string;
      courseRunId: string;
      courseRunUuid: string;
      overallGrantStatus: string;
      overallClaimStatus: string;
    };
    trainers: Array<{
      trainerId: string | null;
      trainerName: string;
      trainerEmail: string | null;
    }>;
    tpgSyncStatus?: string | null;
    trainerInfo?: Record<string, TrainerInfo>;
    enrolledLearners: Array<{
      learnerName: string;
      learnerEmail: string;
      enrolmentId: string;
      enrolmentStatus: string;
      learnerTel: string;
      company: string;
      sponsorship: string;
      nationality: string;
      dob: string;
      paymentDetails: string;
      assessment: string;
      grantId: string;
      claimId: string;
    }>;
  };
  error?: string;
}

async function handler(req: NextApiRequest, res: NextApiResponse<ClassDetailsResponse>) {
  // Handle CORS
  if (cors(req, res)) {
    return;
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const { courseRunId } = req.query;

    if (!courseRunId || typeof courseRunId !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Course run ID is required'
      });
    }

    console.log('🔍 Fetching class details for course run:', courseRunId);

    // 1. Get course title and operational summary basic data
    const basicDataQuery = `
      SELECT 
          c.title AS course_title,
          cr.assigned_trainer_name AS trainer,
          cr.start_date AS start_date,
          cr.end_date AS end_date,
          COALESCE(cr.class_type, 'Physical') AS class_type,
          COALESCE(cr.invitation_paused, false) AS invitation_paused,
          COALESCE(cr.invitation_replies_blocked, false) AS invitation_replies_blocked,
          cr.virtual_meeting_link,
          cr.virtual_meeting_host_link,
          cr.virtual_meeting_provider,
          cr.mode_of_learning AS mode,
          cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor,
          cr.venue_unit, cr.venue_postal_code,
          cr.tpg_assigned_trainer_name,
          cr.tpg_assigned_trainer_email,
          cr.tpg_sync_status,
          public.course_code_at(c.id, COALESCE(cr.created_at, cr.start_date::timestamptz, now())) AS tgs_ref,
          cr.class_status AS class_status,
          cr.course_run_id AS course_run_id,
          cr.id AS course_run_uuid
      FROM course_run cr
      LEFT JOIN course c 
          ON cr.course_id = c.id
      WHERE cr.course_run_id = $1
    `;

    const basicDataResult = await pool.query(basicDataQuery, [courseRunId]);

    if (basicDataResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Course run not found'
      });
    }

    const basicData = basicDataResult.rows[0];
    console.log('📊 Basic data found:', {
      courseRunId: basicData.course_run_id,
      courseRunUuid: basicData.course_run_uuid,
      courseTitle: basicData.course_title
    });

    // 2. Get overall assessment - using your exact working SQL pattern
    console.log('🔍 Executing assessment query with UUID:', basicData.course_run_uuid);
    const assessmentQuery = `
      SELECT 
        CONCAT(
          COUNT(*) FILTER (WHERE assessment_status = 'Competent'),
          ' / ',
          COUNT(*)
        ) AS overall_assessment
      FROM enrollment
      WHERE course_run_id = $1
    `;

    const assessmentResult = await pool.query(assessmentQuery, [basicData.course_run_uuid]);
    const overallAssessment = assessmentResult.rows[0]?.overall_assessment || '0 / 0';
    console.log('✅ Assessment query completed:', overallAssessment);

    // 3. Get overall grant status - using your exact working SQL pattern
    console.log('🔍 Executing grant status query with string courseRunId:', basicData.course_run_id);
    const grantStatusQuery = `
      SELECT
        cr.course_run_id,
        CONCAT(
          COUNT(*) FILTER (WHERE LOWER(sg.status) = 'approved'),
          ' / ',
          COUNT(*)
        ) AS overall_grant_status
      FROM ssg_grants sg
      JOIN enrollment e
        ON sg.enrollment_id = e.enrolment_id
      JOIN course_run cr
        ON e.course_run_id = cr.id
      WHERE cr.course_run_id = $1
      GROUP BY cr.course_run_id
    `;

    const grantStatusResult = await pool.query(grantStatusQuery, [basicData.course_run_id]);
    const overallGrantStatus = grantStatusResult.rows[0]?.overall_grant_status || '0 / 0';
    console.log('✅ Grant status query completed:', overallGrantStatus);

    // 4. Get overall claim status - using your exact working SQL pattern
    console.log('🔍 Executing claim status query with string courseRunId:', basicData.course_run_id);
    const claimStatusQuery = `
      SELECT
        cr.course_run_id,
        CONCAT(
          COUNT(*) FILTER (WHERE LOWER(sc.claim_status) = 'approved'),
          ' / ',
          COUNT(*)
        ) AS overall_claim_status
      FROM ssg_claims sc
      JOIN enrollment e
        ON sc.enrollment_id = e.enrolment_id
      JOIN course_run cr
        ON e.course_run_id = cr.id
      WHERE cr.course_run_id = $1
      GROUP BY cr.course_run_id
    `;

    const claimStatusResult = await pool.query(claimStatusQuery, [basicData.course_run_id]);
    const overallClaimStatus = claimStatusResult.rows[0]?.overall_claim_status || '0 / 0';
    console.log('✅ Claim status query completed:', overallClaimStatus);

    // 5. Get enrolled learners data - using your exact working SQL pattern
    console.log('🔍 Executing learners query with UUID:', basicData.course_run_uuid);
    const learnersQuery = `
      SELECT
        au.full_name AS learner_name,
        au.email AS learner_email,
        -- The TMS enrolment ID and phone, else the learner's SSG (TPGateway) enrolment record
        -- for this run, matched on NRIC or email, so the Admin Calendar always shows them.
        COALESCE(NULLIF(e.enrolment_id, ''), ser.enrolment_reference, se.enrolment_id) AS enrolment_id,
        e.enrolment_status AS enrolment_status,
        COALESCE(
          NULLIF(lp.tel, ''),
          NULLIF(CONCAT_WS(' ',
            NULLIF(ser.raw_data #>> '{enrolment,trainee,contactNumber,countryCode}', ''),
            NULLIF(ser.raw_data #>> '{enrolment,trainee,contactNumber,phoneNumber}', '')
          ), '')
        ) AS learner_tel,
        lp.company AS company,
        e.course_sponsorship AS sponsorship,
        lp.nationality AS nationality,
        lp.dob AS dob,
        e.payment_status AS payment_details,
        e.assessment_status AS assessment,
        COALESCE(
          (SELECT sg.grant_id FROM ssg_grants sg WHERE sg.enrollment_id = e.enrolment_id ORDER BY sg.created_date DESC LIMIT 1),
          e.grant_id
        ) AS grant_id,
        (SELECT sc.claim_id FROM ssg_claims sc WHERE sc.enrollment_id = e.enrolment_id ORDER BY sc.created_date DESC LIMIT 1) AS claim_id
      FROM enrollment e
      JOIN app_user au
        ON e.user_id = au.id
      LEFT JOIN learner_profile lp
        ON e.user_id = lp.user_id
      LEFT JOIN LATERAL (
        SELECT r.enrolment_reference, r.raw_data
        FROM ssg_enrolment_record r
        WHERE r.course_run_id::text = $2
          AND (
            (NULLIF(COALESCE(e.nric, lp.nric), '') IS NOT NULL AND UPPER(r.learner_nric) = UPPER(COALESCE(e.nric, lp.nric)))
            OR LOWER(r.learner_email) IN (LOWER(au.email), LOWER(COALESCE(e.email, '')))
          )
        ORDER BY (UPPER(r.learner_nric) = UPPER(COALESCE(e.nric, lp.nric, ''))) DESC, r.updated_at DESC NULLS LAST
        LIMIT 1
      ) ser ON TRUE
      LEFT JOIN LATERAL (
        SELECT x.enrolment_id
        FROM ssg_enrolments x
        WHERE x.course_run_id::text = $2
          AND NULLIF(COALESCE(e.nric, lp.nric), '') IS NOT NULL
          AND UPPER(x.trainee_nric) = UPPER(COALESCE(e.nric, lp.nric))
        ORDER BY (LOWER(x.enrolment_status) = 'confirmed') DESC, x.imported_at DESC NULLS LAST
        LIMIT 1
      ) se ON TRUE
      WHERE e.course_run_id = $1
        AND ${classMemberSql('e')}
      ORDER BY au.full_name
    `;

    await ensureClassMembershipTables();
    const learnersResult = await pool.query(learnersQuery, [basicData.course_run_uuid, String(basicData.course_run_id)]);
    const applicants = await pool.query(`SELECT DISTINCT ON (LOWER(TRIM(trainee_email))) trainee_name AS learner_name,
        LOWER(TRIM(trainee_email)) AS learner_email, enrolment_id,
        COALESCE(NULLIF(enrolment_status,''), 'Application received') AS enrolment_status
      FROM da_application WHERE course_run_id=$1 AND NULLIF(TRIM(trainee_email),'') IS NOT NULL
        AND (LOWER(TRIM(application_status)) = 'confirm application' OR LOWER(TRIM(application_status)) LIKE 'confirmed%')
      ORDER BY LOWER(TRIM(trainee_email)), updated_at DESC`, [String(basicData.course_run_id)]);
    const knownLearners = new Set(learnersResult.rows.map(row => String(row.learner_email || '').trim().toLowerCase()));
    learnersResult.rows.push(...applicants.rows.filter(row => !knownLearners.has(row.learner_email)));
    console.log('✅ Learners query completed, found:', learnersResult.rows.length, 'learners');

    // 6. Get all assigned trainers from junction table
    let trainersRows: any[] = [];
    try {
      const trainersResult = await pool.query(
        `SELECT trainer_id, trainer_name, trainer_email
         FROM course_run_trainer
         WHERE course_run_id = $1
         ORDER BY assigned_at ASC`,
        [basicData.course_run_uuid]
      );
      trainersRows = trainersResult.rows;
    } catch {
      // Junction table may not exist yet — fall back to legacy column
    }

    // Trainers who have ACCEPTED their invitation (status === 'accepted').
    // The in-app calendar shows only these — not merely assigned trainers.
    let acceptedTrainersRows: any[] = [];
    try {
      const acceptedResult = await pool.query(
        `SELECT trainer_name, trainer_email
         FROM trainer_invitation
         WHERE course_run_id = $1 AND status = 'accepted'
         ORDER BY responded_at ASC NULLS LAST, created_at ASC`,
        [basicData.course_run_uuid]
      );
      acceptedTrainersRows = acceptedResult.rows;
    } catch {
      // trainer_invitation table may not exist yet — leave empty
    }

    // Per-trainer facts for the Admin Calendar's Trainer table, keyed by lower-case email:
    // phone (trainer profile, else learner profile; any of the account's emails), the latest
    // invitation for this class, and the class trainer set-up (calendar invitation + Meet co-host).
    const trainerInfo: Record<string, TrainerInfo> = {};
    const trainerEmails = Array.from(new Set(
      [...trainersRows.map(t => t.trainer_email), ...acceptedTrainersRows.map(t => t.trainer_email), basicData.tpg_assigned_trainer_email]
        .map(e => String(e || '').trim().toLowerCase()).filter(e => e.includes('@'))
    ));
    if (trainerEmails.length) {
      for (const e of trainerEmails) trainerInfo[e] = { tel: null, invitationStatus: null, calendarStatus: null, cohostStatus: null, cohostMessage: null };
      try {
        const phones = await pool.query(
          `SELECT DISTINCT ON (k.e) k.e AS email, COALESCE(NULLIF(TRIM(tp.tel), ''), NULLIF(TRIM(lp.tel), '')) AS tel
             FROM unnest($1::text[]) AS k(e)
             JOIN app_user au
               ON k.e = ANY (SELECT LOWER(TRIM(x)) FROM unnest(ARRAY[au.email, au.secondary_email] || COALESCE(au.additional_emails, '{}')) AS x WHERE x IS NOT NULL)
             LEFT JOIN trainer_profile tp ON tp.user_id = au.id
             LEFT JOIN learner_profile lp ON lp.user_id = au.id
            WHERE COALESCE(NULLIF(TRIM(tp.tel), ''), NULLIF(TRIM(lp.tel), '')) IS NOT NULL
            ORDER BY k.e, (LOWER(au.email) = k.e) DESC, (tp.user_id IS NOT NULL) DESC`,
          [trainerEmails]
        );
        for (const r of phones.rows) trainerInfo[r.email].tel = r.tel;
      } catch { /* phone is optional */ }
      try {
        const inv = await pool.query(
          `SELECT DISTINCT ON (LOWER(trainer_email)) LOWER(trainer_email) AS email, status
             FROM trainer_invitation
            WHERE course_run_id = $1 AND LOWER(trainer_email) = ANY($2::text[])
            ORDER BY LOWER(trainer_email), (status = 'accepted') DESC, created_at DESC`,
          [basicData.course_run_uuid, trainerEmails]
        );
        for (const r of inv.rows) trainerInfo[r.email].invitationStatus = r.status;
      } catch { /* trainer_invitation may not exist yet */ }
      try {
        const setup = await pool.query(
          `SELECT LOWER(trainer_email) AS email, calendar_status, cohost_status, cohost_message
             FROM class_trainer_setup
            WHERE to_regclass('public.class_trainer_setup') IS NOT NULL
              AND course_run_uuid = $1 AND LOWER(trainer_email) = ANY($2::text[])`,
          [basicData.course_run_uuid, trainerEmails]
        );
        for (const r of setup.rows) {
          if (!trainerInfo[r.email]) continue;
          trainerInfo[r.email].calendarStatus = r.calendar_status || null;
          trainerInfo[r.email].cohostStatus = r.cohost_status || null;
          trainerInfo[r.email].cohostMessage = r.cohost_message || null;
        }
      } catch { /* class_trainer_setup is created by the set-up job */ }
    }

    // Build trainer display string
    let trainerDisplay = 'Not Assigned';
    if (trainersRows.length > 0) {
      trainerDisplay = trainersRows.map(t => t.trainer_name).join(', ');
    } else if (basicData.trainer) {
      trainerDisplay = basicData.trainer;
    }

    const response = {
      success: true,
      data: {
        courseTitle: basicData.course_title,
        classStatus: basicData.class_status || null,
        operationalSummary: {
          trainer: trainerDisplay,
          startDate: basicData.start_date,
          endDate: basicData.end_date,
          classType: basicData.class_type || 'Physical',
          invitationPaused: !!basicData.invitation_paused,
          invitationRepliesBlocked: !!basicData.invitation_replies_blocked,
          virtualMeetingLink: basicData.virtual_meeting_link || null,
          virtualMeetingHostLink: basicData.virtual_meeting_host_link || null,
          virtualMeetingJoinLink: basicData.virtual_meeting_link || null,
          virtualMeetingProvider: basicData.virtual_meeting_provider || null,
          mode: basicData.mode,
          venue: formatClassVenue(basicData, await getTenantDefaultClassVenue()) || null,
          overallAssessment,
          tgsRef: basicData.tgs_ref,
          courseRunId: basicData.course_run_id,
          courseRunUuid: basicData.course_run_uuid,
          overallGrantStatus,
          overallClaimStatus
        },
        trainers: trainersRows.length > 0
          ? trainersRows.map(t => ({
            trainerId: t.trainer_id,
            trainerName: t.trainer_name,
            trainerEmail: t.trainer_email,
          }))
          : basicData.trainer
            ? [{ trainerId: null, trainerName: basicData.trainer, trainerEmail: null }]
            : [],
        acceptedTrainers: acceptedTrainersRows.map(t => ({
          trainerName: t.trainer_name,
          trainerEmail: t.trainer_email || null,
        })),
        // Tagged trainer list (LMS + accepted-invite + TPG), merged by email — the calendar/reschedule model.
        taggedTrainers: mergeTaggedTrainers({
          lms: trainersRows.map(t => ({ name: t.trainer_name, email: t.trainer_email })),
          accepted: acceptedTrainersRows.map(t => ({ name: t.trainer_name, email: t.trainer_email })),
          tpg: (basicData.tpg_assigned_trainer_name || '').trim() ? [{ name: basicData.tpg_assigned_trainer_name, email: basicData.tpg_assigned_trainer_email }] : [],
        }),
        tpgSyncStatus: basicData.tpg_sync_status || null,
        trainerInfo,
        enrolledLearners: learnersResult.rows.map(row => ({
          learnerName: row.learner_name,
          learnerEmail: row.learner_email,
          enrolmentId: row.enrolment_id || '',
          enrolmentStatus: row.enrolment_status || '',
          learnerTel: row.learner_tel,
          company: row.company,
          sponsorship: row.sponsorship,
          nationality: row.nationality,
          dob: row.dob,
          paymentDetails: row.payment_details,
          assessment: row.assessment,
          grantId: row.grant_id || '',
          claimId: row.claim_id || ''
        }))
      }
    };

    console.log('✅ Class details fetched successfully');
    return res.status(200).json(response);

  } catch (error) {
    console.error('❌ Error fetching class details:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'developer'] });
