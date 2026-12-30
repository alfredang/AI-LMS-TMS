import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { saveClassRecordings, type ClassRecordingSummary } from '../../../lib/google-drive/classRecordings';

/**
 * External API: Record Classes and Save the Recordings
 *
 * SCHEDULE: hourly (Task Scheduler → "Record Classes and Save to Drive"). Rules and steps:
 * lib/google-drive/classRecordings.ts.
 *
 * POST /api/external/save-class-recordings
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body (optional): { dryRun?: boolean (default true), days?: number (default 7, up to 500), courseRunId?: course run ID }
 */
export async function runAutomation(): Promise<ClassRecordingSummary> {
  return saveClassRecordings();
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  try {
    return res.status(200).json(await saveClassRecordings({
      dryRun: body.dryRun !== false,
      days: Number(body.days) || undefined,
      courseRunId: body.courseRunId ? String(body.courseRunId) : undefined,
    }));
  } catch (err) {
    console.error('❌ save-class-recordings error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
