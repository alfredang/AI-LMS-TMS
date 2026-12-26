import fs from 'fs';
import pool from '../db';
import { parseDriveUploadUrl } from './documentStorageRule';
import { removeDriveUpload } from './documentDrive';
import { managesAccounts } from '../auth/accountAccess';
import type { AuthedUser } from '../auth/requireRole';
import { PROFILE_UPLOAD_FOLDERS, removableUploadPath, uploadSegments } from './uploadPathRule';

/**
 * Remove a file somebody replaced or deleted. The one place an uploaded file is taken off the
 * server (or put in the Drive bin): any new code that removes one must call it, with the folders
 * its own files live in. Returns true when something was removed. Never throws.
 */
export async function removeUpload(link: unknown, folders: readonly string[] | null): Promise<boolean> {
  if (typeof link !== 'string') return false;
  if (parseDriveUploadUrl(link)) return removeDriveUpload(link, folders);
  return removeLocalUpload(link, folders);
}

/** The same for a file on the server's disk only. */
export function removeLocalUpload(link: unknown, folders: readonly string[] | null): boolean {
  const file = removableUploadPath(link, folders);
  if (!file) return false;
  try {
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    return true;
  } catch (e) {
    console.error('removeUpload: could not remove the file:', (e as Error)?.message);
    return false;
  }
}

/** Does a record of somebody else (or of a course or class) use this upload? */
export async function uploadUsedByOthers(link: string, userId: string): Promise<boolean> {
  const segments = uploadSegments(link);
  if (!segments) return false;
  // The stored link may carry a host, or name the same Drive document with another file name.
  const driveId = parseDriveUploadUrl(link);
  const tail = driveId ? `/uploads/drive/${driveId}/` : `/uploads/${segments.join('/')}`;
  const r = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM app_user WHERE id <> $2::uuid AND position($1 in COALESCE(profile_picture_url, '')) > 0)
         OR EXISTS (SELECT 1 FROM trainer_profile WHERE user_id <> $2::uuid AND position($1 in COALESCE(cv_url, '')) > 0)
         OR EXISTS (SELECT 1 FROM developer_profile WHERE user_id <> $2::uuid AND position($1 in COALESCE(cv_url, '')) > 0)
         OR EXISTS (SELECT 1 FROM certification WHERE COALESCE(trainer_id, developer_id) <> $2::uuid AND position($1 in file_url) > 0)
         OR EXISTS (SELECT 1 FROM submission s JOIN enrollment e ON e.id = s.enrollment_id
                     WHERE e.user_id <> $2::uuid AND position($1 in COALESCE(s.file_url, '')) > 0) AS used`,
    [tail, userId]
  );
  return r.rows[0]?.used === true;
}

/** Remove the profile file an upload replaces: never one that is on somebody else's record. */
export async function removeReplacedProfileUpload(user: AuthedUser, link: unknown): Promise<void> {
  if (typeof link !== 'string' || !link) return;
  if (!managesAccounts(user) && (await uploadUsedByOthers(link, user.id))) return;
  await removeUpload(link, PROFILE_UPLOAD_FOLDERS);
}
