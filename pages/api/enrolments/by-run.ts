import { withAuth, type AuthedApiRequest } from '@lib/auth/withAuth';
import { isStaff, isTrainerOfRunCode } from '@lib/auth/courseRunAccess';
import { TEACHING_ROLES } from '@lib/auth/roleSets';
import type { NextApiRequest, NextApiResponse } from 'next';
import { getSSGCredentialsService } from '../../../lib/ssg/services/credentials-service';
import { getTrainingPartnerIdentifiers } from '../../../lib/trainingPartnerIdentifiers';
import { createSSGEnrolmentAPI } from '../../../lib/ssg/api/enrolment-api';
import pool from '@lib/db';

/**
 * The class's SSG enrolments as the TMS last stored them (`ssg_enrolment_record`, kept by the
 * enrolment syncs), in the TPGateway search shape. Served when TPGateway cannot be read, so the
 * E-Attendance Check never shows 0 Confirmed Enrolments for a class that has them
 * (run 1225216, 2026-12-22: TPGateway answered 503 and then timed out; the TMS held 13 Confirmed).
 */
async function storedEnrolments(courseRunId: string): Promise<any[]> {
  const { rows } = await pool.query(
    `SELECT enrolment_reference, status, learner_name, learner_nric, learner_email, raw_data
       FROM ssg_enrolment_record WHERE course_run_id::text = $1`,
    [courseRunId],
  );
  return rows.map((r: any) => {
    const stored = r.raw_data?.enrolment ?? r.raw_data ?? {};
    const trainee = stored.trainee ?? {};
    return {
      ...stored,
      referenceNumber: r.enrolment_reference || stored.referenceNumber,
      status: r.status || stored.status, // the row's status is updated by later syncs (Cancelled)
      trainee: {
        ...trainee,
        id: trainee.id || r.learner_nric || '',
        fullName: trainee.fullName || r.learner_name || '',
        email: trainee.email ?? (r.learner_email ? { full: r.learner_email } : undefined),
      },
    };
  });
}

/** TPGateway could not be read: answer with the stored copy, saying so, or with the error. */
async function respondWithStored(res: NextApiResponse, courseRunId: string, status: number, error: string) {
  try {
    const data = await storedEnrolments(courseRunId);
    if (data.length > 0) {
      return res.status(200).json({ success: true, data, source: 'stored', ssgError: error });
    }
  } catch (e) {
    console.error('[enrolments/by-run] stored enrolments:', e);
  }
  return res.status(status || 500).json({ success: false, error });
}

/**
 * GET /api/enrolments/by-run?courseRunId=xxx
 *
 * Searches SSG for all enrolments under a given course run ID.
 * Returns: { success: true, data: enrolment[] }
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const { courseRunId } = req.query;
  if (!courseRunId || typeof courseRunId !== 'string' || !courseRunId.trim()) {
    return res.status(400).json({ success: false, error: 'courseRunId is required' });
  }

  // A trainer reads the enrolments of their own classes only.
  const { authUser } = req as AuthedApiRequest;
  if (!isStaff(authUser!) && !(await isTrainerOfRunCode(authUser!.id, courseRunId.trim()))) {
    return res.status(403).json({ success: false, error: 'You are not an assigned trainer of this class' });
  }

  try {
    const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, (req.headers['x-ssg-app'] as string) || undefined);
    if (!credentials) {
      return res.status(500).json({ success: false, error: 'SSG credentials not found' });
    }

    const ssgBaseUrl = process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
    const tp = await getTrainingPartnerIdentifiers();
    const tpUen  = tp.uen || credentials.uen;
    const tpCode = tp.code;

    const api = createSSGEnrolmentAPI(ssgBaseUrl, credentials);

    // SSG pages the search results. Read every page: a single page of 20 silently
    // dropped learners from classes larger than 20 (run 1362296 showed 20 of 22).
    const PAGE_SIZE = 100;
    const enrolments: any[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < 50; page++) {
      const result = await api.searchEnrolment({
        enrolment: {
          course: { run: { id: courseRunId.trim() } },
          trainingPartner: { uen: tpUen, code: tpCode },
        },
        parameters: { page, pageSize: PAGE_SIZE },
      } as any);

      if (result.error) {
        const status = Number(result.status) || 0;
        // 404 = no (more) records: an empty run on page 0, the end of the list after that.
        if (status === 404) break;
        // A later page failing must not hide the error behind a partial list: use the stored copy
        return respondWithStored(res, courseRunId.trim(), status, result.error?.message ?? 'SSG error');
      }

      // SSG returns enrolments as data.enrolment[] or data[]
      const raw: any = result.data;
      let pageItems: any[];
      if (Array.isArray(raw?.enrolment)) {
        pageItems = raw.enrolment;
      } else if (Array.isArray(raw)) {
        pageItems = (raw as any[]).map((item: any) => item.enrolment ?? item);
      } else {
        pageItems = [];
      }

      for (const e of pageItems) {
        const key = e?.referenceNumber ? String(e.referenceNumber) : '';
        if (key) {
          if (seen.has(key)) continue;
          seen.add(key);
        }
        enrolments.push(e);
      }
      if (pageItems.length < PAGE_SIZE) break; // last page
    }

    return res.status(200).json({ success: true, data: enrolments, source: 'ssg' });
  } catch (error) {
    console.error('[enrolments/by-run] Error:', error);
    return respondWithStored(res, courseRunId.trim(), 500, 'Internal server error');
  }
}

export default withAuth(handler, { roles: TEACHING_ROLES });
