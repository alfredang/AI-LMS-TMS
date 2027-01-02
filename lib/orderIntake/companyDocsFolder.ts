import type { drive_v3 } from 'googleapis';
import { createSubfolder, findSubfolder } from '../google-drive/drive-helpers';
import { driveQueryText } from '../google-drive/driveQuery';
import { supportingDocAllowed, supportingDocFolderName, supportingDocsFolderNameFor } from './orderIntakeRule';

/**
 * The company's supporting documents folder for one class (user rule, 2027-01-02):
 *   <parent> / WSQ Supporting Document (or IBF …) / <Course Run ID>_<Company Name>
 * shared so that ANYONE WITH THE LINK CAN EDIT, so a company whose form upload is blocked adds its
 * documents to the folder itself.
 *
 * The link is the key, and the form is public, so two things never happen:
 *   - the parent folder is never shared (it would open every company's documents);
 *   - a folder is never reused by its name alone: whoever types another company's name would be given
 *     that company's CPF statements. A folder is reused only for the same order, UEN and contact email
 *     (the caller looks it up), and a name already taken gets " (2)", " (3)" …
 */
export interface CompanyDocsFolder {
  id: string;
  link: string;
  name: string;
  /** Made by this submission. Only then may the web page show the link; otherwise it goes by email only. */
  created: boolean;
  /** Anyone with the link can edit. False: Google refused the sharing, so the link is not given out. */
  shared: boolean;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const folderLink = (id: string): string => `https://drive.google.com/drive/folders/${id}`;

/** open: Google itself says anyone with the link can edit. restored: it was not so, and this call put it right. */
export interface LinkSharing { open: boolean; restored: boolean; error: string | null }
const SHARE_WAITS_MS = [1000, 3000];

/**
 * Makes sure anyone with the link can edit, and believes only what Google reads back (user rule, 2027-01-02:
 * "always anyone can access with the link and they can upload the files"). Three tries; never throws.
 */
export async function openForLinkEditing(drive: drive_v3.Drive, fileId: string, waits: number[] = SHARE_WAITS_MS): Promise<LinkSharing> {
  const linkPermission = async () => (await drive.permissions.list({
    fileId, supportsAllDrives: true, pageSize: 100, fields: 'permissions(id, type, role)',
  })).data.permissions?.find((p) => p.type === 'anyone');
  let restored = false;
  let error = 'Google did not keep the link sharing';
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, waits[attempt - 1]));
    try {
      const now = await linkPermission();
      if (now?.role === 'writer') return { open: true, restored, error: null };
      if (now?.id) await drive.permissions.update({ fileId, permissionId: now.id, supportsAllDrives: true, requestBody: { role: 'writer' } });
      else await drive.permissions.create({ fileId, supportsAllDrives: true, requestBody: { role: 'writer', type: 'anyone', allowFileDiscovery: false }, fields: 'id' });
      restored = true;
      if ((await linkPermission())?.role === 'writer') return { open: true, restored, error: null };
    } catch (e: any) { error = e?.message || String(e); }
  }
  console.error(`[company docs] folder ${fileId} could not be shared by link:`, error);
  return { open: false, restored: false, error };
}

/** The name, or "<name> (2)", "(3)" … when another submission already has it. */
async function freeName(drive: drive_v3.Drive, parentId: string, name: string): Promise<string> {
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? name : `${name} (${n})`;
    const found = await drive.files.list({
      q: `'${parentId}' in parents and name = '${driveQueryText(candidate)}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
      fields: 'files(id)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    if (!found.data.files?.length) return candidate;
  }
  return `${name} (${Date.now()})`;
}

export async function companyDocsFolder(drive: drive_v3.Drive, input: {
  parentId: string; companyName: string; courseRunId: string | null; courseCode: string | null; ibf: boolean;
  /** The folder of an earlier submission of the same order, UEN and contact email. */
  reuseId?: string | null;
}): Promise<CompanyDocsFolder> {
  if (input.reuseId) {
    const old = await drive.files.get({ fileId: input.reuseId, fields: 'id, name, trashed', supportsAllDrives: true }).catch(() => null);
    if (old?.data.id && !old.data.trashed) {
      return { id: old.data.id, link: folderLink(old.data.id), name: old.data.name || '', created: false, shared: (await openForLinkEditing(drive, old.data.id)).open };
    }
  }
  const rootName = supportingDocsFolderNameFor(input.ibf);
  const root = (await findSubfolder(drive, input.parentId, rootName)) ?? (await createSubfolder(drive, input.parentId, rootName));
  const name = await freeName(drive, root, supportingDocFolderName(input.courseRunId, input.companyName, input.courseCode));
  const made = await drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [root] }, fields: 'id', supportsAllDrives: true,
  });
  const id = made.data.id!;
  return { id, link: folderLink(id), name, created: true, shared: (await openForLinkEditing(drive, id)).open };
}

export interface FolderFile { id: string; name: string; mimeType: string; bytes: number; link: string | null; md5?: string | null; created?: string | null }

/**
 * The documents in the folder now, the ones the company added itself included. Google Drive takes any file, so
 * the accepted types (PDF, DOCX, XLSX, images) are applied here: a Google Docs file, a folder or another type is
 * never read as a document, and its name is in `others` so that staff see it and ask for the right type.
 * A company may drag a whole folder in: the folders inside are read too.
 */
export async function listFolderDocuments(drive: drive_v3.Drive, folderId: string): Promise<{ files: FolderFile[]; others: string[] }> {
  const files: FolderFile[] = [];
  const others: string[] = [];
  const folders = [folderId];
  for (let n = 0; n < folders.length && n < 50; n++) {
    let pageToken: string | undefined;
    do {
      const page: { data: drive_v3.Schema$FileList } = await drive.files.list({
        q: `'${driveQueryText(folders[n])}' in parents and trashed = false`, fields: 'nextPageToken, files(id, name, mimeType, size, webViewLink, md5Checksum, createdTime)',
        pageSize: 200, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true,
      });
      for (const f of page.data.files || []) {
        if (!f.id || !f.name) continue;
        if (f.mimeType === FOLDER_MIME) { if (!folders.includes(f.id)) folders.push(f.id); continue; }
        if ((f.mimeType || '').startsWith('application/vnd.google-apps.') || !supportingDocAllowed(f.name)) { others.push(f.name); continue; }
        files.push({ id: f.id, name: f.name, mimeType: f.mimeType || 'application/octet-stream', bytes: Number(f.size || 0), link: f.webViewLink ?? null, md5: f.md5Checksum ?? null, created: f.createdTime ?? null });
      }
      pageToken = page.data.nextPageToken || undefined;
    } while (pageToken && files.length < 500);
  }
  return { files, others };
}
