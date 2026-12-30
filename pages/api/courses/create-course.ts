import { withAuth } from '@lib/auth/withAuth';
import { COURSE_EDITOR_ROLES } from '@lib/auth/roleSets';
import { canSeeGithubLink } from '@lib/auth/githubLinkAccess';
import { NextApiRequest, NextApiResponse } from 'next';
import multer, { StorageEngine } from 'multer';
import path from 'path';
import fs from 'fs';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { sanitizeGoogleLink } from '../../../lib/utils/sanitizeGoogleLink';
import { resolveCourseIdByCode } from '../../../lib/courseCode';
import { resolveTscFields } from '../../../lib/courseCaslSkills';
import { ensureCaslSkillsColumn } from '../../../lib/course-casl-skills-ensure-column';
import { templateUrlToSave } from '../../../lib/assessment/summaryRecordTemplateRule';
import { storeDocumentOnDrive } from '../../../lib/uploads/documentDrive';

/** Drive folder, under TMS Uploads / Course Materials, for each kind of course file. */
const COURSE_FILE_AREAS: Record<string, string> = {
  plans: 'Plans', guides: 'Guides', slides: 'Slides', assessments: 'Assessments', images: 'Images',
};

/** The link stored for an uploaded course file: its Drive link, else its place in the uploads folder. */
const storedFileUrl = (file: any, subfolder: string): string => file.driveUrl || `/uploads/${subfolder}/${file.filename}`;

// Configure multer for file uploads
const storage: StorageEngine = multer.diskStorage({
  destination: (req: any, file: any, cb: any) => {
    let uploadPath = 'public/uploads';
    
    // Determine upload path based on field name
    switch (file.fieldname) {
      case 'courseImage':
        uploadPath = 'public/uploads/images';
        break;
      case 'lessonPlan':
      case 'assessmentPlan':
        uploadPath = 'public/uploads/plans';
        break;
      case 'learnerGuide':
      case 'facilitatorGuide':
        uploadPath = 'public/uploads/guides';
        break;
      case 'learnerSlides':
      case 'trainerSlides':
        uploadPath = 'public/uploads/slides';
        break;
      case 'writtenAssessment':
      case 'practicalPerformanceAssessment':
      case 'assessmentFiles':
        uploadPath = 'public/uploads/assessments';
        break;
      default:
        // Check if it's a dynamic assessment file field name
        if (file.fieldname.startsWith('assessmentFile_')) {
          uploadPath = 'public/uploads/assessments';
        } else {
          uploadPath = 'public/uploads';
        }
    }
    
    // Create directory if it doesn't exist
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    
    cb(null, uploadPath);
  },
  filename: (req: any, file: any, cb: any) => {
    // Create unique filename
    const timestamp = Date.now();
    const cleanName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    cb(null, `${timestamp}-${cleanName}`);
  }
});

const upload = multer({ 
  storage,
  fileFilter: (req: any, file: any, cb: any) => {
    // Accept common document types and images for course image
    const allowedTypes = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.txt', '.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    
    if (allowedTypes.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${ext} not allowed. Allowed types: ${allowedTypes.join(', ')}`));
    }
  }
});

// Middleware to handle multipart/form-data
// Use upload.any() to accept dynamic field names for assessment files
const uploadMiddleware = upload.any();

interface CourseData {
  title: string;
  imageUrl: string;
  courseCode: string;
  tscTitle: string;
  tscCode: string;
  /** CASL courses only: the skill area, in place of a TSC Title (CASL has no TSC). */
  caslSkills?: string | null;
  trainingHours: number;
  assessmentHours: number;
  modeOfLearning: string;
  courseType: string;
  learningOutcomes: string;
  trainerSlidesUrl?: string;
  activitiesUrl?: string;
  labSimulatorUrl?: string;
  practiceExamUrl?: string;
  githubUrl?: string | null; // GitHub repository (Developer-only)
  writtenAssessmentLink?: string;
  practicalPerformanceAssessmentLink?: string;
  courseLink?: string;
  assessmentRecordLink?: string;
  assessmentSummaryRecordUrl?: string;
  assessmentMethods?: Record<string, { enabled: boolean; link: string }>;
  learningUnits: Array<{
    title: string;
    position: number;
    subtopics: Array<{
      title: string;
      position: number;
    }>;
  }>;
  assessments: Array<{
    id: string;
    title: string;
    category: string;
    fileName?: string;
  }>;
  resourceLinks?: Array<{ id: string; topicId: string; type: string; title: string; url: string; instructions?: string }>;
}

function handler(req: NextApiRequest & { files?: any }, res: NextApiResponse) {
  // Handle CORS
  if (cors(req, res)) {
    return; // Preflight request handled
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  // Use multer middleware
  uploadMiddleware(req as any, res as any, async (err: any) => {
    if (err) {
      console.error('❌ File upload error:', err);
      return res.status(400).json({ 
        success: false, 
        message: 'File upload failed', 
        error: err.message 
      });
    }

    try {
      // Parse the course data from form
      const courseData: CourseData = JSON.parse(req.body.courseData || '{}');
      
      console.log('📝 Received course data:', {
        title: courseData.title,
        courseCode: courseData.courseCode,
        learningUnits: courseData.learningUnits?.length || 0,
        assessments: courseData.assessments?.length || 0
      });
      
      if (!courseData.title || !courseData.courseCode) {
        return res.status(400).json({
          success: false,
          message: 'Course title and code are required'
        });
      }

      const files = req.files as any[];
      console.log('📁 Received files:', files?.map(f => f.fieldname) || []);
      
      // A document (PDF, Word, PowerPoint ...) is kept on Google Drive, never on the server's disk
      // (lib/uploads/documentStorageRule.ts): it is sent from the parser's file and that file is
      // removed. Images and tenants with no Drive folder keep the file where multer put it.
      for (const file of files || []) {
        const area = COURSE_FILE_AREAS[String(file.destination || '').split('/').pop() || ''] || 'Other';
        file.driveUrl = await storeDocumentOnDrive(
          { filepath: file.path, originalName: file.originalname, mimeType: file.mimetype },
          ['Course Materials', area],
        );
      }

      // Convert files array to object for easier access
      const filesByFieldname: { [key: string]: any } = {};
      if (files) {
        files.forEach(file => {
          if (!filesByFieldname[file.fieldname]) {
            filesByFieldname[file.fieldname] = [];
          }
          filesByFieldname[file.fieldname].push(file);
        });
      }
      
      console.log('📝 Course data:', courseData);
      console.log('📎 Trainer slides info:', {
        hasTrainerSlidesFile: !!(filesByFieldname?.trainerSlides),
        trainerSlidesUrl: courseData.trainerSlidesUrl,
        finalValue: filesByFieldname?.trainerSlides ? storedFileUrl(filesByFieldname.trainerSlides[0], 'slides') : courseData.trainerSlidesUrl || null
      });

      // Ensure casl_skills exists BEFORE the transaction: the DDL runs on its own
      // pool connection and would wait forever on this transaction's lock on course.
      await ensureCaslSkillsColumn();
      // Begin database transaction
      const client = await pool.connect();
      
      try {
        await client.query('BEGIN');

        // A renewed course keeps its original course_code, so a code already in use as
        // another course's current or historic code slips past the course_code unique
        // constraint and would create a duplicate course record.
        const existingCourseId = await resolveCourseIdByCode(courseData.courseCode, client);
        if (existingCourseId) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            success: false,
            error: `Course code ${courseData.courseCode} already belongs to an existing course.`,
          });
        }

        // CASL courses have no TSC: store 'NA' and keep the skill area in casl_skills.
        const tsc = resolveTscFields(courseData);

        // 1. Insert course
        const courseInsertQuery = `
          INSERT INTO course (
            title, image_url, course_code, tsc_title, tsc_code,
            training_hours, assessment_hours, mode_of_learning, course_type,
            learning_outcomes, learner_guide_url, slides_url,
            lesson_plan_url, assessment_plan_url, facilitator_guide_url, trainer_slides_url,
            written_assessment_link, practical_performance_assessment_link,
            courseware_link, assessment_record_link, assessment_summary_record_url, resource_links,
            activities_url,
            lab_simulator_url,
            practice_exam_url,
            -- The code in force starts equal to the registration code; a funding
            -- renewal overwrites it later. Kept populated so "current code" is
            -- never empty anywhere it is displayed.
            new_course_code
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $3)
          RETURNING id
        `;

        const courseValues = [
          courseData.title,
          filesByFieldname?.courseImage ? storedFileUrl(filesByFieldname.courseImage[0], 'images') : (courseData.imageUrl || null),
          courseData.courseCode,
          tsc.tscTitle,
          tsc.tscCode,
          courseData.trainingHours || 0,
          courseData.assessmentHours || 0,
          courseData.modeOfLearning || 'Physical',
          courseData.courseType || 'Non-WSQ',
          courseData.learningOutcomes || null,
          filesByFieldname?.learnerGuide ? storedFileUrl(filesByFieldname.learnerGuide[0], 'guides') : null,
          filesByFieldname?.learnerSlides ? storedFileUrl(filesByFieldname.learnerSlides[0], 'slides') : null,
          filesByFieldname?.lessonPlan ? storedFileUrl(filesByFieldname.lessonPlan[0], 'plans') : null,
          filesByFieldname?.assessmentPlan ? storedFileUrl(filesByFieldname.assessmentPlan[0], 'plans') : null,
          filesByFieldname?.facilitatorGuide ? storedFileUrl(filesByFieldname.facilitatorGuide[0], 'guides') : null,
          filesByFieldname?.trainerSlides ? storedFileUrl(filesByFieldname.trainerSlides[0], 'slides') : courseData.trainerSlidesUrl || null,
          filesByFieldname?.writtenAssessment ? storedFileUrl(filesByFieldname.writtenAssessment[0], 'assessments') : sanitizeGoogleLink(courseData.writtenAssessmentLink) || null,
          filesByFieldname?.practicalPerformanceAssessment ? storedFileUrl(filesByFieldname.practicalPerformanceAssessment[0], 'assessments') : sanitizeGoogleLink(courseData.practicalPerformanceAssessmentLink) || null,
          courseData.courseLink || null,
          courseData.assessmentRecordLink || null,
          templateUrlToSave(courseData.assessmentSummaryRecordUrl),
          courseData.resourceLinks ? JSON.stringify(courseData.resourceLinks) : null,
          filesByFieldname?.activities ? storedFileUrl(filesByFieldname.activities[0], 'plans') : courseData.activitiesUrl || null,
          courseData.labSimulatorUrl?.trim() || null,
          courseData.practiceExamUrl?.trim() || null,
        ];

        console.log('🔍 About to execute course insert with values:', courseValues);
        console.log('🔍 SQL Query:', courseInsertQuery);

        const courseResult = await client.query(courseInsertQuery, courseValues);
        const courseId = courseResult.rows[0].id;
        console.log('✅ Course created with ID:', courseId);

        // GitHub Link is Developer-only; anyone else's value is ignored.
        const githubUrl = courseData.githubUrl?.trim();
        if (githubUrl && canSeeGithubLink((req as any).authUser)) {
          await client.query(`UPDATE course SET github_url = $2 WHERE id = $1`, [courseId, githubUrl]);
        }

        if (tsc.caslSkills) {
          await client.query(`UPDATE course SET casl_skills = $2 WHERE id = $1`, [courseId, tsc.caslSkills]);
        }

        // Safely attempt to set assessment_methods column
        // This column may not exist if the migration hasn't been run yet
        // Use SAVEPOINT so a failure doesn't abort the entire transaction
        if (courseData.assessmentMethods) {
          try {
            const sanitizedMethods = Object.fromEntries(
              Object.entries(courseData.assessmentMethods).map(([key, method]) => [
                key,
                { ...method, link: sanitizeGoogleLink(method.link) },
              ])
            );
            await client.query('SAVEPOINT set_assessment_methods');
            await client.query(
              'UPDATE course SET assessment_methods = $1 WHERE id = $2',
              [JSON.stringify(sanitizedMethods), courseId]
            );
            await client.query('RELEASE SAVEPOINT set_assessment_methods');
          } catch (e) {
            await client.query('ROLLBACK TO SAVEPOINT set_assessment_methods');
            console.log('⚠️ Could not set assessment_methods (column may not exist yet)');
          }
        }

        // 2. Insert learning units and subtopics
        if (courseData.learningUnits && courseData.learningUnits.length > 0) {
          for (const unit of courseData.learningUnits) {
            const unitInsertQuery = `
              INSERT INTO learning_unit (course_id, title, position)
              VALUES ($1, $2, $3)
              RETURNING id
            `;
            
            const unitResult = await client.query(unitInsertQuery, [
              courseId, 
              unit.title, 
              unit.position
            ]);
            
            const unitId = unitResult.rows[0].id;
            console.log('✅ Learning unit created:', unit.title);
            
            // Insert subtopics for this unit
            if (unit.subtopics && unit.subtopics.length > 0) {
              for (const subtopic of unit.subtopics) {
                const subtopicInsertQuery = `
                  INSERT INTO subtopic (learning_unit_id, title, position)
                  VALUES ($1, $2, $3)
                `;
                
                await client.query(subtopicInsertQuery, [
                  unitId,
                  subtopic.title,
                  subtopic.position
                ]);
                console.log('✅ Subtopic created:', subtopic.title);
              }
            }
          }
        }

        // 3. Insert assessments
        if (courseData.assessments && courseData.assessments.length > 0) {
          // Get all assessment files - both legacy format and new ID-based format
          const legacyAssessmentFiles = filesByFieldname?.assessmentFiles || [];
          
          // Get assessment files with IDs (new format)
          const assessmentFilesById: { [key: string]: any } = {};
          Object.keys(filesByFieldname).forEach(fieldname => {
            if (fieldname.startsWith('assessmentFile_')) {
              const assessmentId = fieldname.replace('assessmentFile_', '');
              assessmentFilesById[assessmentId] = filesByFieldname[fieldname][0]; // Take first file for each ID
            }
          });
          
          console.log('📁 Assessment files by ID:', Object.keys(assessmentFilesById));
          console.log('📁 Legacy assessment files count:', legacyAssessmentFiles.length);
          
          for (let i = 0; i < courseData.assessments.length; i++) {
            const assessment = courseData.assessments[i];
            
            // Try to get file by assessment ID first, then fall back to legacy indexing
            let assessmentFile = null;
            if (assessment.id && assessmentFilesById[assessment.id]) {
              assessmentFile = assessmentFilesById[assessment.id];
              console.log(`📁 Using ID-based file for assessment ${assessment.id}:`, assessmentFile.filename);
            } else if (legacyAssessmentFiles[i]) {
              assessmentFile = legacyAssessmentFiles[i];
              console.log(`📁 Using legacy indexed file for assessment ${i}:`, assessmentFile.filename);
            }
            
            // Log the file object to understand its structure
            if (assessmentFile) {
              console.log('📁 Assessment file object:', {
                filename: assessmentFile.filename,
                originalname: assessmentFile.originalname,
                path: assessmentFile.path,
                destination: assessmentFile.destination
              });
            }
            
            const assessmentInsertQuery = `
              INSERT INTO assessment (course_id, title, category, status, file_url)
              VALUES ($1, $2, $3, $4, $5)
            `;
            
            // Use the actual saved filename (with timestamp) instead of original name
            const fileUrl = assessmentFile 
              ? storedFileUrl(assessmentFile, 'assessments') 
              : null;
              
            await client.query(assessmentInsertQuery, [
              courseId,
              assessment.title,
              assessment.category,
              'Published',
              fileUrl
            ]);
            console.log('✅ Assessment created:', assessment.title);
          }
        }

        await client.query('COMMIT');
        console.log('✅ Transaction committed successfully');

        res.status(201).json({
          success: true,
          message: 'Course created successfully',
          data: {
            courseId,
            title: courseData.title,
            courseCode: courseData.courseCode
          }
        });

      } catch (dbError) {
        console.error('❌ Database error details:', {
          message: dbError instanceof Error ? dbError.message : 'Unknown error',
          stack: dbError instanceof Error ? dbError.stack : 'No stack trace',
          error: dbError
        });
        await client.query('ROLLBACK');
        throw dbError;
      } finally {
        client.release();
      }

    } catch (error) {
      console.error('❌ Course creation error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to create course',
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });
}

// Disable Next.js body parser for this endpoint
export const config = {
  api: {
    bodyParser: false,
  },
};

export default withAuth(handler, { roles: COURSE_EDITOR_ROLES });
