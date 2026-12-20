/**
 * Uploaded documents are kept on Google Drive, never on the server's disk (user rule, 2026-12-20:
 * "do not upload any pdf or word doc or xlsx to the VPS, only allow to upload to google drive").
 *
 * A document is a PDF or an office file (Word, Excel, PowerPoint, OpenDocument, RTF, Pages,
 * Numbers). Every route that stores an uploaded file asks `storeDocumentOnDrive`
 * (`documentDrive.ts`) first: on a tenant with a Google Drive root folder the document goes to
 * `<root> / TMS Uploads / <area>` and the route stores the link below; nothing is written under
 * `public/uploads`, and a failed Drive upload fails the request (no disk fallback). A tenant with
 * no Drive root folder keeps its documents on disk as before. Images (logos, profile photos,
 * course images) and the keys and certificates the server itself reads are not documents.
 *
 * The stored link stays app-relative, `/uploads/drive/<file id>/<name>`, so every screen that
 * shows an uploaded file works unchanged: the file-serving route streams it from Drive. The Drive
 * file is private; only a file stamped by this feature is ever served or removed through the link.
 *
 * This file is pure (no I/O) so the rule can be tested: tests/document-storage-rule.test.ts.
 */

export const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.pdf',
  '.doc', '.docx', '.docm', '.dot', '.dotx',
  '.xls', '.xlsx', '.xlsm', '.xlsb',
  '.ppt', '.pptx', '.pps', '.ppsx',
  '.odt', '.ods', '.odp',
  '.rtf', '.pages', '.numbers',
]);

const DOCUMENT_MIME_PREFIXES = [
  'application/pdf',
  'application/msword',
  'application/rtf',
  'text/rtf',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.ms-word',
  'application/vnd.openxmlformats-officedocument',
  'application/vnd.oasis.opendocument',
  'application/vnd.apple.pages',
  'application/vnd.apple.numbers',
];

/** The top folder, under the tenant's Drive root folder, that holds every uploaded document. */
export const DOCUMENT_DRIVE_ROOT_FOLDER = 'TMS Uploads';

/** Drive `appProperties` key that marks a file as stored by this feature. */
export const DOCUMENT_DRIVE_STAMP = 'tmsUpload';

/** First path segment after `/uploads/` for a document kept on Drive. */
export const DRIVE_UPLOAD_SEGMENT = 'drive';

export function fileExtension(name: string | null | undefined): string {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/** True for a PDF or office file, by its name, else by its MIME type when the name has no extension. */
export function isDocumentFile(name: string | null | undefined, mimeType?: string | null): boolean {
  const ext = fileExtension(name);
  if (ext) return DOCUMENT_EXTENSIONS.has(ext);
  const mime = String(mimeType || '').toLowerCase();
  return !!mime && DOCUMENT_MIME_PREFIXES.some(p => mime.startsWith(p));
}

export type UploadStorage = 'drive' | 'disk';

/** Where an uploaded file is kept. */
export function uploadStorageFor(input: { name?: string | null; mimeType?: string | null; driveConfigured: boolean }): UploadStorage {
  return input.driveConfigured && isDocumentFile(input.name, input.mimeType) ? 'drive' : 'disk';
}

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,}$/;

export function isDriveFileId(id: string | null | undefined): boolean {
  return DRIVE_FILE_ID.test(String(id || ''));
}

/** A file name that is safe as one URL path segment and one header value. */
export function safeUploadName(name: string | null | undefined): string {
  const cleaned = String(name || '').split(/[\\/]/).pop()!.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  return cleaned.slice(-120) || 'file';
}

/** The link a route stores for a document kept on Drive. */
export function driveUploadUrl(fileId: string, name: string | null | undefined): string {
  return `/uploads/${DRIVE_UPLOAD_SEGMENT}/${fileId}/${safeUploadName(name)}`;
}

/**
 * The Drive file id in a stored link, or null when the link is not one of ours. Accepts the link
 * with or without a host, a leading slash or a query string.
 */
export function parseDriveUploadUrl(link: string | null | undefined): string | null {
  const raw = String(link || '').trim();
  if (!raw) return null;
  const pathOnly = raw.replace(/^https?:\/\/[^/]+/i, '').split(/[?#]/)[0];
  const parts = pathOnly.split('/').filter(Boolean);
  const at = parts[0] === 'api' ? 1 : 0;
  if (parts[at] !== 'uploads' || parts[at + 1] !== DRIVE_UPLOAD_SEGMENT) return null;
  const id = parts[at + 2];
  return isDriveFileId(id) ? id : null;
}

/** The Drive file id when the path segments after `/uploads/` name a Drive document. */
export function driveFileIdFromSegments(segments: readonly string[]): string | null {
  if (segments[0] !== DRIVE_UPLOAD_SEGMENT) return null;
  return isDriveFileId(segments[1]) ? segments[1] : null;
}

/** One Drive folder name: no slashes or control characters, trimmed, never empty. */
export function driveFolderName(name: string): string {
  return String(name || '').replace(/[\\/\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Other';
}
