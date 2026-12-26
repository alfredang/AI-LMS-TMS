import path from 'path';
import { isServableUpload } from './servable';

/**
 * Which stored upload a link names, and whether it may be removed (pure, no I/O except path maths).
 * A link comes from a request or from a record a person could write, so it is never joined to a
 * folder as it stands: it must resolve to a web upload inside one of the folders the caller names.
 */

/** Folders under `public/uploads` that hold people's own profile files. */
export const PROFILE_UPLOAD_FOLDERS = ['trainers', 'learner', 'learners', 'developer', 'developers', 'admin'];
export const SUBMISSION_UPLOAD_FOLDERS = ['submissions'];
export const COURSE_UPLOAD_FOLDERS = ['images', 'plans', 'guides', 'slides', 'assessments', 'course-banners'];

/** The path segments after `/uploads/`, or null when the link is not a plain uploads link. */
export function uploadSegments(link: unknown): string[] | null {
  if (typeof link !== 'string' || !link.trim()) return null;
  let p = link.trim().replace(/^https?:\/\/[^/]+/i, '').split(/[?#]/)[0];
  try { p = decodeURIComponent(p); } catch { return null; }
  if (/[\\\u0000-\u001f]/.test(p)) return null;
  const parts = p.split('/').filter(Boolean);
  if (parts[0] !== 'uploads' || parts.length < 3) return null;
  if (parts.some((s) => s.startsWith('.'))) return null;
  return parts.slice(1);
}

/**
 * The file on disk a link names, or null when the link may not be removed: outside the uploads
 * folder, outside `folders` (null = any web upload), or not a web upload (keys, certificates).
 */
export function removableUploadPath(link: unknown, folders: readonly string[] | null, root = process.cwd()): string | null {
  const segments = uploadSegments(link);
  if (!segments) return null;
  if (folders && !folders.includes(segments[0].toLowerCase())) return null;
  if (!isServableUpload(segments)) return null;
  const base = path.resolve(root, 'public', 'uploads') + path.sep;
  const full = path.resolve(base, ...segments);
  return full.startsWith(base) ? full : null;
}

/** A company file (logo, template, certificate, key) replaced in Company Settings: inside its own folder only. */
export function companyUploadPath(link: unknown, root = process.cwd()): string | null {
  const segments = uploadSegments(link);
  if (!segments || segments.length < 3 || segments[0] !== 'training_provider') return null;
  const base = path.resolve(root, 'public', 'uploads', 'training_provider') + path.sep;
  const full = path.resolve(root, 'public', 'uploads', ...segments);
  return full.startsWith(base) ? full : null;
}

/** Is a Drive document's area (`Trainers/CV`, `Course Materials/Slides` ...) one of these folders? */
export function driveAreaIn(area: string | null | undefined, folders: readonly string[] | null): boolean {
  if (!folders) return true;
  const top = String(area || '').split('/')[0].trim().toLowerCase();
  return !!top && folders.includes(top);
}
