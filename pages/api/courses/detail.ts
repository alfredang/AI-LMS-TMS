import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { stripQuizAnswers } from '../../../lib/quiz/quizRules';
import { formatClassVenue, getTenantDefaultClassVenue } from '@lib/class/classVenue';

interface CourseDetailRow {
  title: string;
  course_code: string;
  tsc_title: string;
  tsc_code: string;
  course_run_id: string;
  course_run_uuid: string;
  digital_attendance_id: string;
  training_hours: number;
  assessment_hours: number;
  lesson_plan_url: string;
  activities_url: string;
  lab_simulator_url: string | null;
  practice_exam_url: string | null;
  learner_guide_url: string;
  slides_url: string;
  written_assessment_link: string;
  practical_performance_assessment_link: string;
  written_assessment_published: boolean;
  practical_assessment_published: boolean;
  certificate: string;
  assessment_summary_record_url: string | null;
}

async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    const { userId, courseId, courseRunId } = req.query;

    if (!userId || !courseId) {
      return res.status(400).json({ message: 'User ID and Course ID are required' });
    }

    // SQL query to get course detail for a specific user and course
    // If courseRunId is provided, use it to get the specific course run
    let courseDetailQuery, queryParams;
    
    if (courseRunId) {
      // Get specific course run details
      // Use app_user instead of learner_profile since enrollments are linked to app_user
      // This allows users with multiple roles (e.g., Developer + Learner) to view course details
      courseDetailQuery = `
        SELECT
          c.title,
          -- The code in force: funding renewal parks the new code in
          -- new_course_code, leaving the original in course_code. Both are
          -- returned so views can show the pair (same as developer-course-detail).
          COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
          c.course_code AS original_course_code,
          c.new_course_code,
          c.tsc_title,
          c.tsc_code,
          cr.course_run_id,
          cr.id AS course_run_uuid,
          cr.digital_attendance_id,
          -- Trainer(s) of this class: the course_run_trainer junction is canonical;
          -- the legacy scalar name / assigned_trainer_id, then the trainer on TPGateway, are the fallbacks.
          COALESCE(
            (SELECT string_agg(crt.trainer_name, ', ' ORDER BY crt.assigned_at, crt.trainer_name)
               FROM course_run_trainer crt
              WHERE crt.course_run_id = cr.id AND crt.trainer_name <> ''),
            NULLIF(cr.assigned_trainer_name, ''),
            (SELECT au_t.full_name FROM app_user au_t WHERE au_t.id = cr.assigned_trainer_id),
            NULLIF(cr.tpg_assigned_trainer_name, '')
          ) AS trainer_names,
          c.training_hours,
          c.assessment_hours,
          c.lesson_plan_url,
          c.activities_url,
          c.lab_simulator_url,
          c.practice_exam_url,
          c.learner_guide_url,
          c.slides_url,
          c.written_assessment_link,
          c.practical_performance_assessment_link,
          c.assessment_summary_record_url,
          cr.written_assessment_published,
          cr.practical_assessment_published,
          cr.start_date,
          cr.end_date,
          e.certificate,
          c.resource_links,
          c.funding_validity,
          (SELECT h.valid_from::text FROM course_code_history h
            WHERE h.course_id = c.id AND h.is_current LIMIT 1) AS funding_validity_start,
          c.skillsfuture_link,
          COALESCE(cr.class_type, 'Physical') AS class_type,
          cr.virtual_meeting_link,
          cr.virtual_meeting_provider,
          cr.venue_block,
          cr.venue_street,
          cr.venue_building,
          cr.venue_floor,
          cr.venue_unit,
          cr.venue_postal_code
        FROM enrollment e
        JOIN course_run cr
          ON e.course_run_id = cr.id
        JOIN course c
          ON cr.course_id = c.id
        WHERE e.user_id = $1 AND c.id = $2 AND cr.id = $3
      `;
      queryParams = [userId, courseId, courseRunId];
    } else {
      // Fallback to first enrollment found (original behavior)
      // Use app_user instead of learner_profile since enrollments are linked to app_user
      courseDetailQuery = `
        SELECT
          c.title,
          -- The code in force: funding renewal parks the new code in
          -- new_course_code, leaving the original in course_code. Both are
          -- returned so views can show the pair (same as developer-course-detail).
          COALESCE(NULLIF(c.new_course_code, ''), c.course_code) AS course_code,
          c.course_code AS original_course_code,
          c.new_course_code,
          c.tsc_title,
          c.tsc_code,
          cr.course_run_id,
          cr.id AS course_run_uuid,
          cr.digital_attendance_id,
          -- Trainer(s) of this class: the course_run_trainer junction is canonical;
          -- the legacy scalar name / assigned_trainer_id, then the trainer on TPGateway, are the fallbacks.
          COALESCE(
            (SELECT string_agg(crt.trainer_name, ', ' ORDER BY crt.assigned_at, crt.trainer_name)
               FROM course_run_trainer crt
              WHERE crt.course_run_id = cr.id AND crt.trainer_name <> ''),
            NULLIF(cr.assigned_trainer_name, ''),
            (SELECT au_t.full_name FROM app_user au_t WHERE au_t.id = cr.assigned_trainer_id),
            NULLIF(cr.tpg_assigned_trainer_name, '')
          ) AS trainer_names,
          c.training_hours,
          c.assessment_hours,
          c.lesson_plan_url,
          c.activities_url,
          c.lab_simulator_url,
          c.practice_exam_url,
          c.learner_guide_url,
          c.slides_url,
          c.written_assessment_link,
          c.practical_performance_assessment_link,
          c.assessment_summary_record_url,
          cr.written_assessment_published,
          cr.practical_assessment_published,
          cr.start_date,
          cr.end_date,
          e.certificate,
          c.resource_links,
          c.funding_validity,
          (SELECT h.valid_from::text FROM course_code_history h
            WHERE h.course_id = c.id AND h.is_current LIMIT 1) AS funding_validity_start,
          c.skillsfuture_link,
          COALESCE(cr.class_type, 'Physical') AS class_type,
          cr.virtual_meeting_link,
          cr.virtual_meeting_provider,
          cr.venue_block,
          cr.venue_street,
          cr.venue_building,
          cr.venue_floor,
          cr.venue_unit,
          cr.venue_postal_code
        FROM enrollment e
        JOIN course_run cr
          ON e.course_run_id = cr.id
        JOIN course c
          ON cr.course_id = c.id
        WHERE e.user_id = $1 AND c.id = $2
      `;
      queryParams = [userId, courseId];
    }

    const result = await pool.query(courseDetailQuery, queryParams);

    // Safely fetch assessment_methods and published_assessment_methods columns
    // These columns may not exist if the migration hasn't been run yet
    let assessmentMethodsValue: any = null;
    let publishedAssessmentMethodsValue: any = {};
    if (result.rows.length > 0) {
      const row = result.rows[0];
      try {
        const amResult = await pool.query(
          'SELECT c.assessment_methods FROM course c JOIN course_run cr ON cr.course_id = c.id JOIN enrollment e ON e.course_run_id = cr.id WHERE e.user_id = $1 AND c.id = $2 LIMIT 1',
          [userId, courseId]
        );
        if (amResult.rows.length > 0 && amResult.rows[0].assessment_methods) {
          const am = amResult.rows[0].assessment_methods;
          assessmentMethodsValue = typeof am === 'string' ? JSON.parse(am) : am;
        }
      } catch (e) {
        // Column doesn't exist yet, use default null
      }
      try {
        const courseRunUuid = courseRunId || row.course_run_uuid;
        const pamResult = await pool.query(
          'SELECT published_assessment_methods FROM course_run WHERE id = $1 LIMIT 1',
          [courseRunUuid]
        );
        if (pamResult.rows.length > 0 && pamResult.rows[0].published_assessment_methods) {
          const pam = pamResult.rows[0].published_assessment_methods;
          publishedAssessmentMethodsValue = typeof pam === 'string' ? JSON.parse(pam) : pam;
        }
      } catch (e) {
        // Column doesn't exist yet, use default empty object
      }
    }

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Course not found or user not enrolled'
      });
    }

    const courseDetail = result.rows[0] as CourseDetailRow;
    
    console.log(`🔍 Course detail API: Retrieved course run for user ${userId}:`, {
      courseId,
      requestedCourseRunId: courseRunId,
      returnedCourseRunId: courseDetail.course_run_id,
      returnedCourseRunUuid: courseDetail.course_run_uuid
    });

    res.status(200).json({
      success: true,
      data: {
        title: courseDetail.title,
        tgsRef: courseDetail.course_code,
        originalCourseCode: (courseDetail as any).original_course_code || '',
        newCourseCode: (courseDetail as any).new_course_code || '',
        currentCourseCode: courseDetail.course_code || '',
        tscTitle: courseDetail.tsc_title,
        tscCode: courseDetail.tsc_code,
        courseRunId: courseDetail.course_run_id,
        courseRunUuid: courseDetail.course_run_uuid,
        digitalAttendanceId: courseDetail.digital_attendance_id,
        trainerNames: (courseDetail as any).trainer_names || '',
        trainingHours: courseDetail.training_hours,
        assessmentHours: courseDetail.assessment_hours,
        lessonPlanUrl: courseDetail.lesson_plan_url,
        activitiesUrl: courseDetail.activities_url,
        labSimulatorUrl: courseDetail.lab_simulator_url,
        practiceExamUrl: courseDetail.practice_exam_url,
        learnerGuideUrl: courseDetail.learner_guide_url,
        slidesUrl: courseDetail.slides_url,
        writtenAssessmentLink: courseDetail.written_assessment_link,
        practicalPerformanceAssessmentLink: courseDetail.practical_performance_assessment_link,
        assessmentSummaryRecordUrl: courseDetail.assessment_summary_record_url,
        writtenAssessmentPublished: courseDetail.written_assessment_published ?? false,
        practicalAssessmentPublished: courseDetail.practical_assessment_published ?? false,
        assessmentMethods: assessmentMethodsValue,
        publishedAssessmentMethods: publishedAssessmentMethodsValue,
        startDate: (courseDetail as any).start_date || null,
        endDate: (courseDetail as any).end_date || null,
        certificate: courseDetail.certificate,
        // Learner view: quizzes carry questions and options only; submit-quiz returns the answers.
        resourceLinks: stripQuizAnswers((courseDetail as any).resource_links ? (typeof (courseDetail as any).resource_links === 'string' ? JSON.parse((courseDetail as any).resource_links) : (courseDetail as any).resource_links) : []),
        fundingValidity: (courseDetail as any).funding_validity || null,
        fundingValidityStart: (courseDetail as any).funding_validity_start || null,
        skillsfutureLink: (courseDetail as any).skillsfuture_link || null,
        classType: (courseDetail as any).class_type || 'Physical',
        virtualMeetingLink: (courseDetail as any).virtual_meeting_link || null,
        virtualMeetingProvider: (courseDetail as any).virtual_meeting_provider || null,
        venue: formatClassVenue(courseDetail as any, await getTenantDefaultClassVenue()) || null
      }
    });

  } catch (error) {
    console.error('Error fetching course detail:', error);
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      error: process.env.NODE_ENV === 'development' ? (error as Error).message : undefined
    });
  }
}

export default withAuth(handler, { self: 'userId' });
