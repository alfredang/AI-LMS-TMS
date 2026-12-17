import { withAuth } from '@lib/auth/withAuth';
/**
 * Next.js API route for Creating New Course Runs
 * POST /api/ssg/courses/courseRuns/create-new - Create new course runs
 */

import { NextApiRequest, NextApiResponse } from 'next';
import { getSSGCredentialsService } from '../../../../../lib/ssg/services/credentials-service';
import { OptionalSelector } from '../../../../../lib/ssg/models/course-runs';
import { createSSGCourseAPI } from '../../../../../lib/ssg/api/course-api';
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST for creating course runs.' });
  }

  try {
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
    // Note: We'll build the request manually to bypass TypeScript validation issues

    // Get request data (expect complex nested structure from frontend)
    const requestData = req.body;
    
    if (!requestData) {
      return res.status(400).json({ error: 'Request body is required for creating course runs' });
    }


    // The frontend already sends the correct nested structure that matches Python AddRunIndividualInfo.payload()
    // We just need to pass the runs through without transformation, as they match the expected SSG API format
    
    if (!requestData.course || !requestData.course.runs || requestData.course.runs.length === 0) {
      return res.status(400).json({ error: 'Course data with runs array is required' });
    }

    if (!requestData.course.trainingProvider?.uen) {
      return res.status(400).json({ error: 'Training Provider UEN is required in course.trainingProvider.uen' });
    }

    const baseUrl = credentials.ssgApiBaseUrl || process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
    const result = await createSSGCourseAPI(baseUrl, credentials).publishCourseRuns(
      requestData.course.courseReferenceNumber, requestData.course.runs, includeExpired,
    );

    // SSG always returns "error": {} even on success — only treat as error if code/message/details present
    const hasError = result.status < 200 || result.status >= 300 || (result.error && (result.error.code || result.error.message ||
      (result.error.details && result.error.details.length > 0)));

    if (hasError) {
      const errMsg = result.error?.details?.[0]?.message || result.error?.message;
      return res.status(result.status || 400).json({ error: { message: errMsg, details: result.error?.details } });
    }

    console.log('✅ SSG create course run response:', JSON.stringify(result.data));
    return res.status(200).json(result.data);

  } catch (error) {
    console.error('Course run creation error:', error);

    res.status(500).json({ 
      error: 'Internal server error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
