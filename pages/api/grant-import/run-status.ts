import { withAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '@/lib/db';
import { requireFinanceOrAdmin } from '@/lib/services/grantImport/requireFinanceOrAdmin';
import { forceReleaseGrantImportRunLock, getGrantImportRunHolder } from '@/lib/services/grantImport/grantImportRunLock';
import {
  cancelActiveGrantImportUploadJobs,
  listActiveGrantImportUploadJobs,
} from '@/lib/services/grantImport/grantImportUploadJob';

/**
 * Bulk Grant Payment Sync — what is running right now, and "Clear stuck run".
 *
 * GET  → the run-lock holder (upload or apply) and any upload jobs still queued/running.
 * POST { action: 'clear' } → stops every queued/running upload job (before it saves anything)
 *      and frees the run lock, so a new upload can start.
 *
 * Clearing never touches QuickBooks. An apply that is mid-run keeps going (its rows are
 * written one by one, each verified); clearing only frees the lock so the page stops
 * reporting "already in use".
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    const { actorUserId } = await requireFinanceOrAdmin(req);

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: { holder: getGrantImportRunHolder(), uploadJobs: listActiveGrantImportUploadJobs() },
      });
    }

    if (req.method === 'POST') {
      const action = String((req.body as any)?.action || '');
      if (action !== 'clear') return res.status(400).json({ success: false, error: 'Unknown action' });

      let clearedBy = 'another user';
      try {
        const r = await pool.query(
          `SELECT COALESCE(NULLIF(TRIM(full_name), ''), email) AS name FROM public.app_user WHERE id::text = $1 LIMIT 1`,
          [actorUserId]
        );
        clearedBy = String(r.rows[0]?.name || clearedBy);
      } catch {
        // name is cosmetic only
      }

      const clearedJobs = cancelActiveGrantImportUploadJobs(clearedBy);
      const clearedHolder = forceReleaseGrantImportRunLock();
      console.log(
        `[grant-import] run cleared by ${actorUserId}: ${clearedJobs} upload job(s); lock was ${clearedHolder ? `${clearedHolder.kind} by ${clearedHolder.actorName}` : 'free'}`
      );
      return res.status(200).json({ success: true, data: { clearedJobs, clearedHolder } });
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (e: unknown) {
    return res.status(500).json({ success: false, error: e instanceof Error ? e.message : 'Internal server error' });
  }
}

export default withAuth(handler, { roles: ['admin', 'trainingProvider', 'finance'] });
