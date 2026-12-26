import fs from 'fs';
import { Readable } from 'stream';
import type { drive_v3 } from 'googleapis';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { getDriveClient, findSubfolder, createSubfolder } from '../google-drive/drive-helpers';
import {
  DOCUMENT_DRIVE_ROOT_FOLDER, DOCUMENT_DRIVE_STAMP, driveFolderName, driveUploadUrl, isDocumentFile,
  isDriveFileId, parseDriveUploadUrl, uploadStorageFor,
} from './documentStorageRule';
import { driveAreaIn } from './uploadPathRule';

/**
 * Uploaded documents on Google Drive: the I/O side of `documentStorageRule.ts` (read the rule
 * there). Any new route that stores an uploaded file must call `storeDocumentOnDrive` before it
 * writes anything under `public/uploads`.
 */

export interface UploadedDocument {
  /** Temporary file the upload parser wrote. Removed once the document is on Drive. */
  filepath?: string;
  buffer?: Buffer;
  originalName?: string | null;
  mimeType?: string | null;
}

export class DocumentDriveError extends Error {
  code = 'DOCUMENT_DRIVE_UPLOAD_FAILED';
}

/** True when this tenant keeps its uploaded documents on Drive (it has a Drive root folder). */
export async function documentsGoToDrive(): Promise<boolean> {
  return !!(await getGoogleDriveFolderId());
}

const folderIds = new Map<string, Promise<string>>();

async function ensureFolderPath(drive: drive_v3.Drive, rootId: string, names: string[]): Promise<string> {
  let parent = rootId;
  for (const raw of names) {
    const name = driveFolderName(raw);
    const key = `${parent}/${name}`;
    let pending = folderIds.get(key);
    if (!pending) {
      const under = parent;
      pending = (async () => (await findSubfolder(drive, under, name)) || createSubfolder(drive, under, name))();
      folderIds.set(key, pending);
      pending.catch(() => folderIds.delete(key));
    }
    parent = await pending;
  }
  return parent;
}

/**
 * Put an uploaded document on Drive and return the link to store, or null when the file is not a
 * document or this tenant has no Drive root folder (the caller then keeps its own disk path).
 * Throws `DocumentDriveError` when the document should be on Drive and the upload failed: the
 * caller must fail the request, never fall back to disk.
 */
export async function storeDocumentOnDrive(file: UploadedDocument, area: string[]): Promise<string | null> {
  const name = file.originalName || 'file';
  if (!isDocumentFile(name, file.mimeType)) return null;
  const rootId = await getGoogleDriveFolderId();
  if (uploadStorageFor({ name, mimeType: file.mimeType, driveConfigured: !!rootId }) !== 'drive') return null;

  try {
    const drive = await getDriveClient();
    const folderId = await ensureFolderPath(drive, rootId, [DOCUMENT_DRIVE_ROOT_FOLDER, ...area]);
    const body: Readable | Buffer | undefined = file.filepath ? fs.createReadStream(file.filepath) : file.buffer;
    if (!body) throw new Error('no file content');
    const created = await drive.files.create({
      requestBody: {
        name,
        parents: [folderId],
        appProperties: { [DOCUMENT_DRIVE_STAMP]: '1', area: area.map(driveFolderName).join('/').slice(0, 100) },
      },
      media: { mimeType: file.mimeType || 'application/octet-stream', body: Buffer.isBuffer(body) ? Readable.from(body) : body },
      fields: 'id',
    });
    const id = created.data.id;
    if (!id) throw new Error('Drive returned no file id');
    if (file.filepath) { try { fs.unlinkSync(file.filepath); } catch { /* temp file already gone */ } }
    return driveUploadUrl(id, name);
  } catch (err: any) {
    console.error('[documentDrive] upload failed:', err?.message || err);
    throw new DocumentDriveError('The document could not be saved to Google Drive. Please try again; if it keeps failing, ask an administrator to check the Google connection in Company Settings.');
  }
}

export interface DriveUploadFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  /** The folder path under TMS Uploads it was stored in, e.g. `Trainers/CV`. */
  area?: string | null;
}

/** The Drive file behind a stored link, only when this feature stored it and it is not trashed. */
export async function findDriveUpload(fileId: string): Promise<DriveUploadFile | null> {
  if (!isDriveFileId(fileId)) return null;
  try {
    const drive = await getDriveClient();
    const meta = await drive.files.get({ fileId, fields: 'id, name, mimeType, size, trashed, appProperties', supportsAllDrives: true });
    const f = meta.data;
    if (!f.id || f.trashed || f.appProperties?.[DOCUMENT_DRIVE_STAMP] !== '1') return null;
    return { id: f.id, name: f.name || 'file', mimeType: f.mimeType || 'application/octet-stream', size: f.size ? Number(f.size) : null, area: f.appProperties?.area ?? null };
  } catch (err: any) {
    if (err?.code !== 404) console.error('[documentDrive] lookup failed:', err?.message || err);
    return null;
  }
}

export async function openDriveUpload(fileId: string): Promise<Readable> {
  const drive = await getDriveClient();
  const res = await drive.files.get({ fileId, alt: 'media', supportsAllDrives: true }, { responseType: 'stream' });
  return res.data as unknown as Readable;
}

/**
 * Remove a document the owner deleted or replaced: it goes to the Drive bin (kept 30 days), and
 * only when the link is one of ours and, with `folders`, the document is kept in one of them.
 * Returns true when a Drive document was binned. Never throws.
 */
export async function removeDriveUpload(link: string | null | undefined, folders: readonly string[] | null = null): Promise<boolean> {
  const fileId = parseDriveUploadUrl(link);
  if (!fileId) return false;
  try {
    const found = await findDriveUpload(fileId);
    if (!found || !driveAreaIn(found.area, folders)) return false;
    const drive = await getDriveClient();
    await drive.files.update({ fileId, requestBody: { trashed: true }, supportsAllDrives: true });
    return true;
  } catch (err: any) {
    console.error('[documentDrive] remove failed:', err?.message || err);
    return false;
  }
}
