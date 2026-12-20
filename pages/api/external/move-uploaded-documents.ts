import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { moveUploadedDocuments } from '../../../lib/uploads/moveUploadedDocuments';

/**
 * External API: move the documents (PDF, Word, Excel, PowerPoint ...) that are still in the
 * server's uploads folder to Google Drive and point their database links at the Drive copies
 * (rule: lib/uploads/documentStorageRule.ts). New uploads already go to Drive; this is for the
 * files uploaded before that.
 *
 * POST /api/external/move-uploaded-documents
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body or query: dryRun       default true: list the documents and their links, change nothing
 *                removeLocal  true: remove the server copy once the Drive copy is confirmed at
 *                             the same size (default false: the server copy is kept)
 *                limit        at most this many files in one run (default 100, cap 500)
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  const input = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;
  try {
    const summary = await moveUploadedDocuments({
      dryRun: !(input.dryRun === false || input.dryRun === 'false' || input.dryRun === '0'),
      removeLocal: input.removeLocal === true || input.removeLocal === 'true',
      limit: input.limit,
    });
    return res.status(200).json({ success: true, ...summary });
  } catch (err) {
    console.error('❌ move-uploaded-documents error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export const config = { maxDuration: 300 };

export default withServiceAuth(handler);
