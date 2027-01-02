import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { emailCompanyFolderDocuments, type FolderDocumentsSummary } from '../../../lib/orderIntake/companyFolderDocuments';

/**
 * External API: Email Company Folder Documents to Finance
 *
 * SCHEDULE: every 10 minutes (Scheduler). Documents a company added to its Google Drive folder after the form go
 * to the Finance team as attachments, Cc Operations, with the document check. Rule: lib/orderIntake/companyFolderDocuments.ts.
 *
 * POST /api/external/email-company-folder-documents
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 */
export async function runAutomation(): Promise<FolderDocumentsSummary> {
  const summary = await emailCompanyFolderDocuments();
  if (summary.errors.length) throw new Error(`Supporting documents of ${summary.errors.length} company folder(s) not sent to the Finance team: ${summary.errors.join('; ')}`);
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  try {
    const summary = await emailCompanyFolderDocuments();
    return res.status(200).json({ success: !summary.errors.length, ...summary });
  } catch (err) {
    console.error('email-company-folder-documents error:', err);
    return res.status(500).json({ success: false, error: 'The company folders could not be read.' });
  }
}

export default withServiceAuth(handler);
