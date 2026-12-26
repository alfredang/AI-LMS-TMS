import { withAuth } from '@lib/auth/withAuth';
import { COURSE_EDITOR_ROLES } from '@lib/auth/roleSets';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { ensureCaslSkillsColumn } from '@lib/course-casl-skills-ensure-column';
import { splitTrainerList } from '@/lib/trainerInvitations';
import { isCourseValidityTpgEnabled } from '@lib/courseValidityFeature';

async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    await ensureCaslSkillsColumn();
    const enhanced = await isCourseValidityTpgEnabled();
    // JSON access keeps this query compatible with customer databases that do
    // not yet have the optional TPG/TRAQOM course columns.
    const optionalColumns = enhanced
      ? `to_jsonb(c)->>'submission_type' AS submission_type,
          to_jsonb(c)->>'traqom_response_rate' AS traqom_response_rate,
          to_jsonb(c)->>'traqom_quality_rating' AS traqom_quality_rating,`
      : `NULL::text AS submission_type,
          NULL::text AS traqom_response_rate,
          NULL::text AS traqom_quality_rating,`;
    // SQL query to get only courses for developer management (no course runs)
    const sqlQuery = `
      SELECT
          c.id AS course_id,
          c.title AS course_title,
          c.course_code,
          c.new_course_code,
          c.tsc_title,
          c.tsc_code,
          c.casl_skills,
          c.course_type,
          c.image_url AS course_image,
          c.training_hours,
          c.assessment_hours,
          c.mode_of_learning,
          c.schedule_id,
          c.course_fees_exclude_gst,
          c.tax_percent,
          c.course_fees_include_gst,
          c.after_normal_funding,
          c.after_mces_funding,
          c.is_utap_eligible,
          c.funding_validity,
          (SELECT h.valid_from::text FROM course_code_history h
            WHERE h.course_id = c.id AND h.is_current LIMIT 1) AS funding_validity_start,
          c.renewed_status,
          c.actual_renew_date::text AS actual_renew_date,
          c.renewal_application_no,
          ${optionalColumns}
          c.cas_score,
          c.es_score,
          c.whitelist_status,
          c.brochure_link,
          c.num_of_trainers,
          c.trainers_list,
          c.favorite_trainers,
          c.trainers_email_list,
          (SELECT ARRAY_AGG(cr.course_run_id) FROM course_run cr WHERE cr.course_id = c.id) AS course_run_ids
      FROM course c
      ORDER BY c.course_code DESC
    `;

    const result = await pool.query(sqlQuery);

    // Transform the data to match the frontend Course interface (without course run data)
    const courses = result.rows.map((row: any) => ({
      id: row.course_id,
      title: row.course_title,
      // courseCode is the ORIGINAL registration code, matching what
      // developer-course-detail returns and what the course editor writes back
      // into course_code. These two endpoints both populate the editor, so a
      // disagreement here made the form flip depending on which call landed
      // last -- and, worse, a save could have written the renewed code over the
      // original, breaking the link to records created under it.
      // currentCourseCode carries the code in force for display.
      courseCode: row.course_code || '',
      originalCourseCode: row.course_code || '',
      newCourseCode: row.new_course_code || '',
      currentCourseCode: row.new_course_code || row.course_code || '',
      courseDuration: (row.training_hours || 0) + (row.assessment_hours || 0),
      trainingHours: row.training_hours || 0,
      assessmentHours: row.assessment_hours || 0,
      courseType: row.course_type,
      tscTitle: row.tsc_title || '',
      tscCode: row.tsc_code || '',
      caslSkills: row.casl_skills || '',
      imageUrl: row.course_image || null,
      modeOfLearning: row.mode_of_learning ? [row.mode_of_learning] : ['Hybrid'],
      scheduleId: row.schedule_id || null,
      courseFeesExcludeGst: row.course_fees_exclude_gst || null,
      taxPercent: row.tax_percent || null,
      courseFeesIncludeGst: row.course_fees_include_gst || null,
      afterNormalFunding: row.after_normal_funding || null,
      afterMcesFunding: row.after_mces_funding || null,
      isUtapEligible: !!row.is_utap_eligible,
      fundingValidity: row.funding_validity || null,
      fundingValidityStart: row.funding_validity_start || null,
      renewedStatus: row.renewed_status || null,
      actualRenewDate: row.actual_renew_date || null,
      renewalApplicationNo: row.renewal_application_no || null,
      submissionType: row.submission_type || null,
      traqomResponseRate: row.traqom_response_rate != null ? Number(row.traqom_response_rate) : null,
      traqomQualityRating: row.traqom_quality_rating != null ? Number(row.traqom_quality_rating) : null,
      casScore: row.cas_score != null ? parseFloat(row.cas_score) : null,
      esScore: row.es_score != null ? parseFloat(row.es_score) : null,
      whitelistStatus: row.whitelist_status || null,
      brochureLink: row.brochure_link || null,
      numOfTrainers: row.num_of_trainers || 0,
      trainersList: row.trainers_list || null,
      trainersEmailList: row.trainers_email_list || null,
      approvedTrainers: splitTrainerList(row.trainers_list),
      favoriteTrainers: splitTrainerList(row.favorite_trainers),
      courseRunId: null,
      courseRunIds: row.course_run_ids || [],
      startDate: null,
      endDate: null,
      classStatus: 'Published',
      topics: []
    }));

    console.log('📊 Developer courses endpoint - returning', courses.length, 'courses');
    
    return res.status(200).json(courses);

  } catch (error: any) {
    console.error('❌ Developer courses endpoint error:', error);
    return res.status(500).json({ 
      message: 'Failed to fetch courses', 
      error: error.message 
    });
  }
}

export default withAuth(handler, { roles: COURSE_EDITOR_ROLES });
