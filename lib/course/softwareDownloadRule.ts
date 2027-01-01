// Software Download (class page, after WhatsApp Group): the software a course uses, with one
// installer link per kind of computer. Kept on the course (`course.software_downloads`), so every
// class of the course shows it to its learners and trainers; staff edit it in the course editor →
// Course Settings → Software Download. Pure rule, no database.

export interface SoftwareInstaller {
  /** Your computer, e.g. "Mac, M1 or newer". */
  platform: string;
  /** Direct link to the installer. */
  url: string;
  /** What to do after downloading, e.g. "Open it and drag the app into Applications". */
  note: string;
}

export interface SoftwareItem {
  name: string;
  /** The software's own page (website or GitHub), or ''. */
  website: string;
  /** The version staff typed, e.g. "1.4.1", or ''. A GitHub website shows its latest release instead (SoftwareView). */
  version: string;
  installers: SoftwareInstaller[];
}

/** What the class page gets: the stored item, and the version looked up just now. The looked-up one is never saved. */
export interface SoftwareView extends SoftwareItem {
  latestVersion?: string;
}

export const MAX_SOFTWARE = 20;
export const MAX_INSTALLERS = 10;
const MAX_TEXT = 200;
const MAX_URL = 1000;
const MAX_VERSION = 40;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

/** An https:// link in its normal form, or null. Learners click it, so nothing else is accepted. */
export function httpsLink(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > MAX_URL) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** "v1.4.1" and "Version 1.4.1" are both "1.4.1": the page writes "Version" itself. */
const tidyVersion = (v: unknown): string => text(v).replace(/^(?:version\s*|v\.?\s*)(?=\d)/i, '');

/** The version to show: the latest GitHub release when it is known, else what staff typed. */
export const shownVersion = (item: SoftwareView): string => item.latestVersion || item.version || '';

/** The repo of a github.com/<owner>/<repo> website (its Releases page counts too), or null. */
export function githubRepo(website: string): { owner: string; repo: string } | null {
  const link = httpsLink(website);
  if (!link) return null;
  const url = new URL(link);
  if (!/^(www\.)?github\.com$/.test(url.hostname)) return null;
  const [owner, name, page] = url.pathname.split('/').filter(Boolean);
  if (!owner || !name || (page && page !== 'releases')) return null;
  const repo = name.replace(/\.git$/, '');
  const safe = /^[A-Za-z0-9._-]{1,100}$/;
  return safe.test(owner) && safe.test(repo) && !/^\.+$/.test(owner) && !/^\.*$/.test(repo) ? { owner, repo } : null;
}

/** The version in a release tag: "v1.4.1" and "app-v1.4.1" are "1.4.1". A tag with no version in it is ''. */
export function versionFromTag(tag: unknown): string {
  const t = text(tag);
  const found = /(?:^|[-_/@ ])v?(\d+(?:\.\d+)+(?:[-+]?[0-9A-Za-z.+-]+)?)$/i.exec(t)?.[1] ?? /^v?(\d+)$/i.exec(t)?.[1] ?? '';
  return found.length <= MAX_VERSION ? found : '';
}

/** The file a link downloads ("LahLahVideo_x64.dmg"), or the site's name when the link has no file name. */
export function installerFileName(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    return /\.[a-z0-9]{1,10}$/i.test(last) ? decodeURIComponent(last) : u.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Checks what staff typed. Empty installer rows are dropped; anything half filled is an error. */
export function validateSoftwareDownloads(
  raw: unknown
): { ok: true; software: SoftwareItem[] } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!Array.isArray(raw)) return fail('The software list is missing');
  if (raw.length > MAX_SOFTWARE) return fail(`A course can list at most ${MAX_SOFTWARE} software`);

  const software: SoftwareItem[] = [];
  for (const [i, entry] of raw.entries()) {
    const name = text(entry?.name);
    if (!name) return fail(`Software ${i + 1}: enter its name`);
    if (name.length > MAX_TEXT) return fail(`Software ${i + 1}: the name is too long`);

    let website = '';
    if (text(entry?.website)) {
      const link = httpsLink(entry.website);
      if (!link) return fail(`${name}: the website must be a link that starts with https://`);
      website = link;
    }

    const version = tidyVersion(entry?.version);
    if (version.length > MAX_VERSION) return fail(`${name}: the version is too long`);
    if (version && !/^[0-9A-Za-z][0-9A-Za-z .+_()-]*$/.test(version)) return fail(`${name}: enter a version such as 1.4.1`);

    const rows: unknown[] = Array.isArray(entry?.installers) ? entry.installers : [];
    if (rows.length > MAX_INSTALLERS) return fail(`${name}: at most ${MAX_INSTALLERS} downloads`);
    const installers: SoftwareInstaller[] = [];
    for (const row of rows as Array<Record<string, unknown> | null>) {
      const platform = text(row?.platform);
      const note = text(row?.note);
      if (!platform && !note && !text(row?.url)) continue;
      if (!platform) return fail(`${name}: say which computer each download is for`);
      const url = httpsLink(row?.url);
      if (!url) return fail(`${name}, ${platform}: the download must be a link that starts with https://`);
      if (platform.length > MAX_TEXT || note.length > MAX_TEXT) return fail(`${name}, ${platform}: the text is too long`);
      installers.push({ platform, url, note });
    }
    if (!installers.length && !website) return fail(`${name}: add at least one download link or the website`);
    software.push({ name, website, version, installers });
  }
  return { ok: true, software };
}

/** What the database holds, as a list that is safe to show (a bad value is an empty list). */
export function readSoftwareDownloads(stored: unknown): SoftwareItem[] {
  const parsed = validateSoftwareDownloads(stored ?? []);
  return parsed.ok ? parsed.software : [];
}
