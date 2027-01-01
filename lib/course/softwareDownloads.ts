import pool from '../db';
import { ensureColumns } from '../dbSchemaGuard';
import { readSoftwareDownloads, type SoftwareItem } from './softwareDownloadRule';

// Store of the course's Software Download list (rule: softwareDownloadRule.ts).

let ensured: Promise<void> | null = null;
/** Migrations don't run on deploy: add course.software_downloads on first use. */
export function ensureSoftwareDownloadsColumn(): Promise<void> {
  if (!ensured) {
    ensured = ensureColumns(pool, 'course', { software_downloads: 'jsonb' })
      .then(() => undefined)
      .catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

/** The course's software, or null when there is no such course. */
export async function getSoftwareDownloads(courseId: string): Promise<SoftwareItem[] | null> {
  await ensureSoftwareDownloadsColumn();
  const r = await pool.query('SELECT software_downloads FROM course WHERE id = $1', [courseId]);
  return r.rowCount ? readSoftwareDownloads(r.rows[0].software_downloads) : null;
}

/** Saves the checked list ([] clears it). False when there is no such course. */
export async function setSoftwareDownloads(courseId: string, software: SoftwareItem[]): Promise<boolean> {
  await ensureSoftwareDownloadsColumn();
  const r = await pool.query(
    'UPDATE course SET software_downloads = $2::jsonb, updated_at = NOW() WHERE id = $1',
    [courseId, software.length ? JSON.stringify(software) : null]
  );
  return (r.rowCount ?? 0) > 0;
}
