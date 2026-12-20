import fs from 'fs';
import path from 'path';
import pool from '../db';
import { isServableUpload } from './servable';
import { DRIVE_UPLOAD_SEGMENT, fileExtension, isDocumentFile, parseDriveUploadUrl } from './documentStorageRule';
import { documentsGoToDrive, findDriveUpload, storeDocumentOnDrive } from './documentDrive';

/**
 * Move the documents already in the server's uploads folder to Google Drive
 * (rule: lib/uploads/documentStorageRule.ts). For each PDF or office file under `public/uploads`:
 * upload it to `TMS Uploads / <its folder>`, point every database link at the Drive copy, and,
 * only when asked (`removeLocal`) and the Drive copy has the same size, remove the file from the
 * server. Images, archives, keys and certificates are left alone. Safe to run again: a file
 * already moved is not uploaded twice (`uploaded_document_move`).
 */

export interface MoveUploadedDocumentsInput {
  dryRun?: boolean;
  /** Remove the server copy once the Drive copy is confirmed. Default false. */
  removeLocal?: boolean;
  /** At most this many files in one run (default 100, cap 500). */
  limit?: unknown;
}

export interface MovedDocument {
  path: string;
  bytes: number;
  references: string[];
  driveUrl?: string;
  result: 'would_move' | 'moved' | 'already_moved' | 'failed';
  localRemoved?: boolean;
  error?: string;
}

export interface MoveUploadedDocumentsSummary {
  dryRun: boolean;
  removeLocal: boolean;
  driveConfigured: boolean;
  documentsFound: number;
  otherFilesLeft: number;
  moved: number;
  alreadyMoved: number;
  failed: number;
  linksUpdated: number;
  localRemoved: number;
  brokenLinks: string[];
  files: MovedDocument[];
}

const UPLOADS_ROOT = () => path.join(process.cwd(), 'public', 'uploads');
/** Top folders that are not uploads: host files mounted beside them, and the Drive link prefix. */
const SKIP_TOP_FOLDERS = new Set(['app', DRIVE_UPLOAD_SEGMENT]);

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function ensureMoveTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS uploaded_document_move (
      upload_path   text PRIMARY KEY,
      drive_url     text NOT NULL,
      bytes         bigint,
      links_updated integer NOT NULL DEFAULT 0,
      local_removed boolean NOT NULL DEFAULT false,
      moved_at      timestamptz NOT NULL DEFAULT now()
    )`);
}

function walk(dir: string, segments: string[], out: { segments: string[]; full: string }[], others: { n: number }): void {
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const next = [...segments, e.name];
    if (e.isDirectory()) {
      if (segments.length === 0 && SKIP_TOP_FOLDERS.has(e.name)) continue;
      walk(path.join(dir, e.name), next, out, others);
    } else if (e.isFile()) {
      if (isDocumentFile(e.name) && isServableUpload(next)) out.push({ segments: next, full: path.join(dir, e.name) });
      else others.n++;
    }
  }
}

/** Every stored link into the uploads folder, by its `/uploads/...` path: which columns hold it, and as what value. */
async function loadUploadLinks(): Promise<Map<string, { table: string; column: string; value: string }[]>> {
  const cols = await pool.query(`
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
       AND c.data_type IN ('text', 'character varying')
       AND (c.column_name ILIKE '%url%' OR c.column_name ILIKE '%link%' OR c.column_name ILIKE '%file%' OR c.column_name ILIKE '%template%')
       AND c.table_name <> 'uploaded_document_move'`);
  const links = new Map<string, { table: string; column: string; value: string }[]>();
  for (const { table_name: table, column_name: column } of cols.rows) {
    let rows: { v: string }[] = [];
    try {
      rows = (await pool.query(`SELECT DISTINCT ${ident(column)} AS v FROM ${ident(table)} WHERE ${ident(column)} LIKE '%/uploads/%'`)).rows;
    } catch { continue; }
    for (const { v } of rows) {
      const at = v.indexOf('/uploads/');
      // Only a bare path or a full URL to it: never a link buried inside other text.
      if (at < 0 || !/^(https?:\/\/[^/]+)?$/i.test(v.slice(0, at))) continue;
      let key = v.slice(at).split(/[?#]/)[0];
      try { key = decodeURIComponent(key); } catch { /* keep as stored */ }
      if (!links.has(key)) links.set(key, []);
      links.get(key)!.push({ table, column, value: v });
    }
  }
  return links;
}

const originalName = (stored: string) => stored.replace(/^\d{10,}[_-]/, '') || stored;

export async function moveUploadedDocuments(input: MoveUploadedDocumentsInput = {}): Promise<MoveUploadedDocumentsSummary> {
  const dryRun = input.dryRun !== false;
  const removeLocal = input.removeLocal === true;
  const limit = Math.min(500, Math.max(1, Number(input.limit) || 100));
  const driveConfigured = await documentsGoToDrive();

  const found: { segments: string[]; full: string }[] = [];
  const others = { n: 0 };
  walk(UPLOADS_ROOT(), [], found, others);
  const links = await loadUploadLinks();

  const summary: MoveUploadedDocumentsSummary = {
    dryRun, removeLocal, driveConfigured, documentsFound: found.length, otherFilesLeft: others.n,
    moved: 0, alreadyMoved: 0, failed: 0, linksUpdated: 0, localRemoved: 0, brokenLinks: [], files: [],
  };

  // A link to a document that is not on the server any more: reported, never changed.
  const onDisk = new Set(found.map(f => `/uploads/${f.segments.join('/')}`));
  for (const [key, refs] of links) {
    if (isDocumentFile(key) && !parseDriveUploadUrl(key) && !onDisk.has(key)) {
      summary.brokenLinks.push(`${key} (${refs.map(r => `${r.table}.${r.column}`).join(', ')})`);
    }
  }
  summary.brokenLinks = summary.brokenLinks.slice(0, 200);

  if (!driveConfigured) return summary;
  if (!dryRun) await ensureMoveTable();

  for (const file of found.slice(0, limit)) {
    const uploadPath = `/uploads/${file.segments.join('/')}`;
    const refs = links.get(uploadPath) || [];
    const bytes = fs.statSync(file.full).size;
    const row: MovedDocument = { path: uploadPath, bytes, references: refs.map(r => `${r.table}.${r.column}`), result: 'would_move' };
    summary.files.push(row);
    if (dryRun) continue;

    try {
      const known = await pool.query('SELECT drive_url FROM uploaded_document_move WHERE upload_path = $1', [uploadPath]);
      let driveUrl: string | null = known.rows[0]?.drive_url || null;
      if (driveUrl && !(await findDriveUpload(parseDriveUploadUrl(driveUrl) || ''))) driveUrl = null;
      if (driveUrl) {
        row.result = 'already_moved';
        summary.alreadyMoved++;
      } else {
        driveUrl = await storeDocumentOnDrive(
          { buffer: fs.readFileSync(file.full), originalName: originalName(file.segments[file.segments.length - 1]), mimeType: undefined },
          file.segments.slice(0, -1),
        );
        if (!driveUrl) throw new Error(`not stored (${fileExtension(file.full)})`);
        await pool.query(
          `INSERT INTO uploaded_document_move (upload_path, drive_url, bytes) VALUES ($1, $2, $3)
           ON CONFLICT (upload_path) DO UPDATE SET drive_url = EXCLUDED.drive_url, bytes = EXCLUDED.bytes, moved_at = now(), local_removed = false`,
          [uploadPath, driveUrl, bytes],
        );
        row.result = 'moved';
        summary.moved++;
      }
      row.driveUrl = driveUrl;

      let updated = 0;
      for (const ref of refs) {
        const r = await pool.query(
          `UPDATE ${ident(ref.table)} SET ${ident(ref.column)} = $1 WHERE ${ident(ref.column)} = $2`,
          [driveUrl, ref.value],
        );
        updated += r.rowCount || 0;
      }
      summary.linksUpdated += updated;
      if (updated) await pool.query('UPDATE uploaded_document_move SET links_updated = links_updated + $2 WHERE upload_path = $1', [uploadPath, updated]);

      if (removeLocal) {
        const copy = await findDriveUpload(parseDriveUploadUrl(driveUrl) || '');
        if (copy && copy.size === bytes) {
          fs.unlinkSync(file.full);
          await pool.query('UPDATE uploaded_document_move SET local_removed = true WHERE upload_path = $1', [uploadPath]);
          row.localRemoved = true;
          summary.localRemoved++;
        } else {
          row.localRemoved = false;
          row.error = 'Drive copy not confirmed at the same size; server copy kept';
        }
      }
    } catch (err: any) {
      row.result = 'failed';
      row.error = err?.message || String(err);
      summary.failed++;
    }
  }
  return summary;
}
