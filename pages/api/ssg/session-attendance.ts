import { withAuth } from '@lib/auth/withAuth';
/**
 * GET /api/ssg/session-attendance?uen=&courseCode=&courseRunId=&sessionId=
 *
 * Logic:
 *  - If SSG returns a JSON body WITH a "status" field  → error (404/500/etc.)
 *  - If SSG returns a body WITHOUT a "status" field    → encrypted attendance data → decrypt it
 */

import { NextApiRequest, NextApiResponse } from 'next';
import { getSSGCredentialsService } from '../../../lib/ssg/services/credentials-service';
import { HttpClient, HTTPRequestBuilder, HttpMethod } from '../../../lib/ssg/utils/http-utils';
import crypto from 'crypto';
import { getTrainingPartnerIdentifiers } from '../../../lib/trainingPartnerIdentifiers';
import pool from '../../../lib/db';
import { loadLiveAttendanceForRun, mergeLiveAttendance } from '../../../lib/ssg/liveAttendance';

/**
 * The TPG attendance API lags SSG's own E-Attendance List by tens of minutes, so the
 * session now running also gets SSG's live list (lib/ssg/liveAttendance). Learners who
 * signed in there but are not in the TPG answer yet are added as present.
 */
async function withLiveAttendance(attendanceData: any, courseRunId: string, sessionId: string) {
  const live = { added: 0, unmatched: [] as string[], checked: false };
  try {
    const run = await pool.query(
      `SELECT id, digital_attendance_id FROM course_run
        WHERE course_run_id = $1 AND COALESCE(is_deleted, false) = false
        ORDER BY updated_at DESC LIMIT 1`,
      [courseRunId]
    );
    const row = run.rows[0];
    if (!row?.digital_attendance_id) return { attendanceData, live };
    const feed = await loadLiveAttendanceForRun(pool, row.id, row.digital_attendance_id);
    if (!feed || !feed.live.some(l => l.sessionId === sessionId)) return { attendanceData, live };
    live.checked = true;

    const data = attendanceData ?? {};
    const holder = data?.data?.courseRun ? data.data : data;
    if (!holder.courseRun) holder.courseRun = { sessions: [] };
    if (!Array.isArray(holder.courseRun.sessions)) holder.courseRun.sessions = [];
    let session = holder.courseRun.sessions.find((s: any) => s?.id === sessionId);
    if (!session) {
      session = { id: sessionId, attendance: [] };
      holder.courseRun.sessions.push(session);
    }
    const merged = mergeLiveAttendance(session.attendance ?? [], feed.live, sessionId, feed.roster);
    session.attendance = merged.records;
    live.added = merged.added;
    live.unmatched = merged.unmatched;
    return { attendanceData: data, live };
  } catch (err) {
    console.warn('[session-attendance] live list merge skipped:', err instanceof Error ? err.message : err);
    return { attendanceData, live };
  }
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Live data: learners sign in throughout the session, so no caching anywhere
  res.setHeader('Cache-Control', 'no-store');

  const { uen: uenParam, courseCode, courseRunId, sessionId } = req.query;

  if (!courseCode || !courseRunId || !sessionId) {
    return res.status(400).json({ error: 'courseCode, courseRunId and sessionId are required' });
  }

  try {
    const credentials = await getSSGCredentialsService().getSSGCredentials(undefined, (req.headers['x-ssg-app'] as string) || undefined);
    if (!credentials) {
      return res.status(500).json({ error: 'SSG credentials not found' });
    }

    const ssgBaseUrl = process.env.SSG_API_URL || 'https://api.ssg-wsg.sg';
    const encKey = Buffer.from(credentials.encryptionKey, 'base64');
    const iv = Buffer.from('SSGAPIInitVector', 'utf8');

    const tp = await getTrainingPartnerIdentifiers();
    const uen = (typeof uenParam === 'string' ? uenParam : null)
      || credentials.uen
      || tp.uen;

    const builder = new HTTPRequestBuilder()
      .withEndpoint(ssgBaseUrl, `/courses/runs/${courseRunId}/sessions/attendance`)
      .withMethod(HttpMethod.GET)
      .withParam('uen', uen)
      .withParam('courseReferenceNumber', courseCode as string)
      .withParam('sessionId', sessionId as string);

    if (credentials.certificateContent && credentials.privateKeyContent) {
      builder.withCertificate(credentials.certificateContent, credentials.privateKeyContent);
    }

    const httpClient = new HttpClient(ssgBaseUrl, {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    });

    const httpResponse = await httpClient.request(builder.build());

    const httpStatus = httpResponse.status;

    if (httpStatus === 404) {
      // TPG has nothing yet; SSG's live list may already have sign-ins for this session
      const fromLive = await withLiveAttendance(null, String(courseRunId), String(sessionId));
      if (fromLive.live.added > 0 || fromLive.live.unmatched.length > 0) {
        return res.status(200).json({ success: true, data: fromLive.attendanceData, live: fromLive.live });
      }
      return res.status(404).json({ success: false, error: 'No attendance data found for this session.' });
    }

    if (httpStatus === 500) {
      return res.status(500).json({ success: false, error: 'Internal Server Error — The service is temporarily unavailable.' });
    }

    if (httpStatus !== 200) {
      const errBody = typeof httpResponse.data === 'string' ? httpResponse.data : JSON.stringify(httpResponse.data);
      return res.status(httpStatus).json({ success: false, error: `SSG error ${httpStatus}`, details: errBody });
    }

    // HTTP 200 — body is encrypted attendance data, decrypt it
    const rawBody = typeof httpResponse.data === 'string'
      ? httpResponse.data
      : JSON.stringify(httpResponse.data);

    const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
    let decrypted = decipher.update(rawBody, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    const parsed = JSON.parse(decrypted);
    const { attendanceData, live } = await withLiveAttendance(parsed, String(courseRunId), String(sessionId));

    return res.status(200).json({ success: true, data: attendanceData, live });

  } catch (error) {
    console.error('❌ Session attendance error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance', 'developer', 'trainer'] });
