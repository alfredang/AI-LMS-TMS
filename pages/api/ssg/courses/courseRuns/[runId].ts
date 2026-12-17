import { withAuth } from '@lib/auth/withAuth';
/**
 * SSG API endpoint for editing and deleting course runs
 * POST /api/ssg/courses/courseRuns/[runId]?action=edit - Edit course run
 * POST /api/ssg/courses/courseRuns/[runId]?action=delete - Delete entire course run
 * POST /api/ssg/courses/courseRuns/[runId]?action=delete-sessions - Delete sessions within course run
 * POST /api/ssg/courses/courseRuns/[runId]?action=add-sessions - Add sessions to course run
 * POST /api/ssg/courses/courseRuns/[runId]?action=update-sessions - Update sessions within course run
 * POST /api/ssg/courses/courseRuns/[runId]?action=assign-trainer - Assign trainer to course run
 * 
 * CRITICAL SAFETY NOTE:
 * - action=delete: Deletes the ENTIRE course run (run.action = "delete")
 * - action=delete-sessions: Deletes ONLY specified sessions (run.action = "update", sessions[].action = "delete")
 * - action=add-sessions: Adds ONLY specified sessions (run.action = "update", sessions[].action = "add")
 * - action=update-sessions: Updates ONLY specified sessions (run.action = "update", sessions[].action = "update")
 * - action=assign-trainer: Assigns trainer to course run (run.action = "update", linkCourseRunTrainer[].trainer)
 * 
 * All operations use POST method and the same SSG API endpoint: /courses/courseRuns/edit/{runId}
 * The payload structure differs based on the action type.
 */

import { NextApiRequest, NextApiResponse } from 'next';
import { getSSGCredentialsService } from '../../../../../lib/ssg/services/credentials-service';
import { EditRunInfo, DeleteRunInfo, EditDeleteCourseRunUtils } from '../../../../../lib/ssg/models/edit-delete-course-run';
import { OptionalSelector } from '../../../../../lib/ssg/models/course-runs';
import { createSSGCourseAPI } from '../../../../../lib/ssg/api/course-api';
import { courseRunEditInfo } from '../../../../../lib/ssg/courseRunWritePayload';
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST for both edit and delete operations.' });
  }

  try {
    const { runId, action } = req.query;
    
    if (!runId || typeof runId !== 'string') {
      return res.status(400).json({ error: 'Course run ID is required' });
    }

    if (!action || (action !== 'edit' && action !== 'delete' && action !== 'delete-sessions' && action !== 'add-sessions' && action !== 'update-sessions' && action !== 'assign-trainer')) {
      return res.status(400).json({ error: 'Action parameter is required. Use "edit", "delete", "delete-sessions", "add-sessions", "update-sessions", or "assign-trainer".' });
    }

    const { includeExpiredCourses } = req.query;
    const includeExpired = includeExpiredCourses === 'true' ? OptionalSelector.YES : OptionalSelector.NO;

    // Get SSG credentials (using default provider for now)
    const credentialsService = getSSGCredentialsService();
    const credentials = await credentialsService.getSSGCredentials(undefined, (req.headers['x-ssg-app'] as string) || undefined);
    
    if (!credentials) {
      return res.status(404).json({ 
        error: 'SSG credentials not found. Please configure your training provider credentials.' 
      });
    }

    // Check required credentials for encryption
    if (!credentials.encryptionKey) {
      return res.status(400).json({ 
        error: 'Encryption key is required for course run operations' 
      });
    }

    if (!credentials.certificateContent || !credentials.privateKeyContent) {
      return res.status(400).json({ 
        error: 'Certificate and private key are required for SSG API authentication' 
      });
    }

    // Create API client
    const apiClient = createSSGCourseAPI(credentials.ssgApiBaseUrl, credentials);

    if (action === 'edit') {
      // Edit course run
      const runInfo: EditRunInfo | undefined = req.body && courseRunEditInfo(req.body);
      
      if (!runInfo) {
        return res.status(400).json({ error: 'Request body is required for editing' });
      }


      // Validate the run info
      const validation = EditDeleteCourseRunUtils.validateEditRunInfo(runInfo);
      if (!validation.isValid) {
        console.log('❌ Validation failed:', validation.errors);
        return res.status(400).json({ 
          error: 'Validation failed', 
          details: validation.errors 
        });
      }

      console.log('✅ Validation passed, sending to SSG API...');
      const result = await apiClient.editCourseRun(runId, runInfo, includeExpired);

      if (result.error) {
        console.log('❌ SSG API error:', result.error);
        return res.status(result.status || 500).json(result.error);
      }

      console.log('✅ SSG API success:', result.data);
      return res.status(200).json(result.data);

    } else if (action === 'delete') {
      // Delete course run
      const runInfo: DeleteRunInfo = req.body;
      
      if (!runInfo) {
        return res.status(400).json({ 
          data: {},
          error: {
            code: '400',
            message: 'Invalid input parameter(s).',
            details: [
              {
                field: 'body',
                message: 'Request body with courseReferenceNumber is required for deletion'
              }
            ]
          },
          meta: {},
          status: 400
        });
      }

      // Validate the run info
      const validation = EditDeleteCourseRunUtils.validateDeleteRunInfo(runInfo);
      if (!validation.isValid) {
        return res.status(400).json({ 
          data: {},
          error: {
            code: '400',
            message: 'Invalid input parameter(s).',
            details: validation.errors.map(err => ({
              field: 'validation',
              message: err
            }))
          },
          meta: {},
          status: 400
        });
      }

      const result = await apiClient.deleteCourseRun(runId, runInfo, includeExpired);

      if (result.error) {
        return res.status(result.status || 500).json({
          data: {},
          error: result.error,
          meta: {},
          status: result.status || 500
        });
      }

      // Success response - return SSG API format
      return res.status(200).json({
        data: result.data || {},
        error: {},
        meta: {},
        status: 200
      });

    } else if (action === 'delete-sessions' || action === 'add-sessions' || action === 'update-sessions') {
      const { courseReferenceNumber, sessions } = req.body ?? {};
      if (typeof courseReferenceNumber !== 'string' || !Array.isArray(sessions) ||
          sessions.some((session) => !session || typeof session !== 'object')) {
        return res.status(400).json({ error: 'A course reference and a sessions array are required.' });
      }
      const runInfo = { courseReferenceNumber };
      const validation = action === 'add-sessions'
        ? EditDeleteCourseRunUtils.validateAddSessionInfo(runInfo, sessions)
        : action === 'update-sessions'
          ? EditDeleteCourseRunUtils.validateUpdateSessionInfo(runInfo, sessions)
          : EditDeleteCourseRunUtils.validateDeleteSessionInfo(runInfo, sessions);
      if (!validation.isValid) {
        return res.status(400).json({ error: 'Validation failed', details: validation.errors });
      }
      const result = action === 'add-sessions'
        ? await apiClient.addSessionsToCourseRun(runId, { ...runInfo, sessions }, includeExpired)
        : action === 'update-sessions'
          ? await apiClient.updateSessionsFromCourseRun(runId, runInfo, sessions, includeExpired)
          : await apiClient.deleteSessionsFromCourseRun(runId, runInfo, sessions, includeExpired);
      if (result.status < 200 || result.status >= 300 || result.error?.code || result.error?.message || result.error?.details?.length) {
        return res.status(result.status >= 400 ? result.status : 502).json(result.error ?? { message: 'SSG rejected the session edit.' });
      }
      return res.status(200).json(result.data);

    } else if (action === 'assign-trainer') {
      const { course } = req.body ?? {};
      const trainers = course?.run?.linkCourseRunTrainer;
      if (!course?.courseReferenceNumber || !Array.isArray(trainers) || trainers.some((link) =>
        !link?.trainer?.idNumber || !link.trainer.trainerType?.code)) {
        return res.status(400).json({ error: 'A course reference and valid trainer list are required.' });
      }
      const result = await apiClient.editCourseRunTrainerOnly(runId, {
        courseReferenceNumber: course.courseReferenceNumber,
        linkCourseRunTrainer: trainers.map(({ trainer }) => ({
          trainerTypeCode: trainer.trainerType.code,
          trainerTypeDescription: trainer.trainerType.description || 'Existing',
          trainerIdNumber: trainer.idNumber,
        })),
      }, includeExpired);
      if (result.status < 200 || result.status >= 300 || result.error?.code || result.error?.message || result.error?.details?.length) {
        return res.status(result.status || 502).json(result.error ?? { message: 'SSG rejected the trainer edit.' });
      }
      return res.status(200).json(result.data);
    }

  } catch (error) {
    console.error('Error with course run operation:', error);
    
    return res.status(500).json({ 
      error: 'Internal server error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
