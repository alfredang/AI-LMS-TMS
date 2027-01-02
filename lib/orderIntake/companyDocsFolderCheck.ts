import type { drive_v3 } from 'googleapis';
import pool from '../db';
import { getDriveClient } from '../google-drive/drive-helpers';
import { runStopRequested } from '../sop/workflowStop';
import { openForLinkEditing } from './companyDocsFolder';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';

/**
 * Every company's supporting documents folder stays open: anyone with the link can edit, so the company can
 * add its documents at any time (user rule, 2027-01-02). Job check_company_docs_folders, hourly: a folder
 * that somebody closed or set to view only is opened again. One that Google will not open fails the run, which
 * is the workflow's "Stopped" alert to staff.
 *
 * Folders of forms sent before this release are never opened: they were private and shared by name between
 * forms. A folder in the bin or deleted for good is left alone (staff removed it).
 */
export const COMPANY_DOCS_FOLDER_JOB = 'check_company_docs_folders';
export const FOLDERS_OPEN_SINCE = '2027-01-02T11:41:00+08:00';

export interface DocsFolderCheckSummary { checked: number; reopened: string[]; removed: number; errors: string[] }

export async function checkCompanyDocsFolders(options: { drive?: drive_v3.Drive; waits?: number[] } = {}): Promise<DocsFolderCheckSummary> {
  await ensureOrderIntakeSchema();
  const { rows } = await pool.query<{ folder_id: string; company_name: string }>(
    `SELECT drive_folder_id AS folder_id, MAX(company_name) AS company_name
       FROM order_intake_company_submission
      WHERE submitted_at >= $1::timestamptz AND NULLIF(drive_folder_id, '') IS NOT NULL
      GROUP BY drive_folder_id ORDER BY MAX(submitted_at) DESC`, [FOLDERS_OPEN_SINCE]);
  const out: DocsFolderCheckSummary = { checked: 0, reopened: [], removed: 0, errors: [] };
  if (!rows.length) return out;
  const drive = options.drive ?? await getDriveClient();
  for (const row of rows) {
    if (await runStopRequested()) break;
    try {
      const folder = (await drive.files.get({ fileId: row.folder_id, fields: 'id, trashed', supportsAllDrives: true })).data;
      if (folder.trashed) { out.removed++; continue; }
    } catch (e: any) {
      if (Number(e?.code ?? e?.response?.status) === 404) out.removed++;
      else out.errors.push(`${row.company_name}: ${e?.message || e}`);
      continue;
    }
    out.checked++;
    const sharing = await openForLinkEditing(drive, row.folder_id, options.waits);
    if (!sharing.open) out.errors.push(`${row.company_name}: ${sharing.error}`);
    else if (sharing.restored) out.reopened.push(row.company_name);
  }
  // Not one folder can be found: the Google sign-in changed, nobody deletes them all.
  if (out.removed > 1 && out.removed === rows.length) out.errors.push('None of the company folders can be found with the Google sign-in the LMS uses');
  return out;
}
