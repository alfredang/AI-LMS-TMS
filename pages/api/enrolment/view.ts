import { withAuth } from '@lib/auth/withAuth';
import { OFFICE_ROLES } from '@lib/auth/roleSets';
import { NextApiRequest, NextApiResponse } from 'next';
import { getSSGCredentialsService } from '../../../lib/ssg/services/credentials-service';
import { createSSGEnrolmentAPI } from '../../../lib/ssg/api/enrolment-api';
import { syncEnrolmentToDB } from '../../../lib/ssg/utils/sync-enrolment-to-db';
import pool from '../../../lib/db';

/**
 * The SSG course reference (TGS-…) on an enrolment response, wherever SSG wraps it:
 * the `course` object's `referenceNumber`, searched a few levels deep.
 */
function findCourseReference(node: unknown, depth = 0): string {
  if (!node || typeof node !== 'object' || depth > 4) return '';
  const obj = node as Record<string, unknown>;
  const course = obj.course;
  if (course && typeof course === 'object') {
    const ref = (course as Record<string, unknown>).referenceNumber;
    if (typeof ref === 'string' && ref.trim()) return ref.trim();
  }
  for (const key of Object.keys(obj)) {
    const found = findCourseReference(obj[key], depth + 1);
    if (found) return found;
  }
  return '';
}

/**
 * GET /api/enrolment/view?enrolmentId=ENR-XXXX-XXXXXX
 * View a single enrolment record from SSG by its reference number.
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { enrolmentId } = req.query;

  if (!enrolmentId || typeof enrolmentId !== 'string' || !enrolmentId.trim()) {
    return res.status(400).json({ success: false, error: 'enrolmentId query parameter is required' });
  }

  try {
    const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, (req.headers['x-ssg-app'] as string) || undefined);
    if (!credentials) {
      return res.status(500).json({ success: false, error: 'SSG credentials not found in database' });
    }

    const ssgBaseUrl = process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
    console.log('🔐 Cert loaded:', !!credentials.certificateContent, '| Key loaded:', !!credentials.privateKeyContent);
    console.log('🔑 UEN:', credentials.uen, '| Encryption key set:', !!credentials.encryptionKey);
    const api = createSSGEnrolmentAPI(ssgBaseUrl, credentials);

    const result = await api.viewEnrolment(enrolmentId.trim());
    console.log('📦 SSG result:', JSON.stringify(result, null, 2));

    if (result.error) {
      return res.status(result.status || 400).json({ success: false, error: result.error });
    }

    // Sync into local DB (skip if enrolment_id already exists)
    if (result.data) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await syncEnrolmentToDB(client, result.data);
        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK');
        console.error('⚠️ DB sync error (non-fatal):', dbErr);
      } finally {
        client.release();
      }
    }

    // Funding Type: the grant funding scheme(s) recorded for this enrolment (ssg_grants).
    // Read-only and fail-soft: a lookup error never hides the SSG enrolment.
    let fundingType: string[] = [];
    try {
      const grants = await pool.query(
        `SELECT DISTINCT COALESCE(NULLIF(TRIM(funding_scheme_description), ''), funding_scheme_code) AS scheme
           FROM ssg_grants
          WHERE enrollment_id = $1
            AND COALESCE(NULLIF(TRIM(funding_scheme_description), ''), funding_scheme_code) IS NOT NULL
          ORDER BY scheme`,
        [enrolmentId.trim()]
      );
      fundingType = grants.rows.map((row: { scheme: string }) => row.scheme);
    } catch (grantErr) {
      console.error('⚠️ Funding type lookup failed (non-fatal):', grantErr);
    }

    // Course Type (WSQ / CASL / IBF): the TMS course record, matched by its SSG course reference
    // (the current code or the original code). Read-only and fail-soft.
    let courseType: string | null = null;
    try {
      const courseRef = findCourseReference(result.data);
      if (!courseRef) {
        console.warn('⚠️ Course type: no course reference in SSG response for', enrolmentId.trim());
      } else {
        const courses = await pool.query(
          `SELECT course_type::text AS course_type
             FROM course
            WHERE COALESCE(NULLIF(btrim(new_course_code), ''), course_code) = $1
               OR course_code = $1
            ORDER BY (COALESCE(NULLIF(btrim(new_course_code), ''), course_code) = $1) DESC
            LIMIT 1`,
          [courseRef]
        );
        courseType = courses.rows[0]?.course_type || null;
      }
    } catch (courseErr) {
      console.error('⚠️ Course type lookup failed (non-fatal):', courseErr);
    }

    return res.status(200).json({ success: true, data: result.data, fundingType, courseType });
  } catch (error) {
    console.error('Error viewing enrolment:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error'
    });
  }
}

export default withAuth(handler, { roles: OFFICE_ROLES });
