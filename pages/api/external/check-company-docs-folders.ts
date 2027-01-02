import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import { checkCompanyDocsFolders, type DocsFolderCheckSummary } from '../../../lib/orderIntake/companyDocsFolderCheck';

/**
 * External API: Keep Company Document Folders Open
 *
 * SCHEDULE: hourly (Scheduler). Each company's supporting documents folder: anyone with the link can edit.
 * Rule: lib/orderIntake/companyDocsFolderCheck.ts.
 *
 * POST /api/external/check-company-docs-folders
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 */
export async function runAutomation(): Promise<DocsFolderCheckSummary> {
  const summary = await checkCompanyDocsFolders();
  if (summary.errors.length) throw new Error(`${summary.errors.length} company document folder(s) not open to anyone with the link: ${summary.errors.join('; ')}`);
  return summary;
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
  try {
    const summary = await checkCompanyDocsFolders();
    return res.status(200).json({ success: !summary.errors.length, ...summary });
  } catch (err) {
    console.error('check-company-docs-folders error:', err);
    return res.status(500).json({ success: false, error: 'The company document folders could not be checked.' });
  }
}

export default withServiceAuth(handler);
