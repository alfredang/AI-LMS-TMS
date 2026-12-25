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
  installers: SoftwareInstaller[];
}

export const MAX_SOFTWARE = 20;
export const MAX_INSTALLERS = 10;
const MAX_TEXT = 200;
const MAX_URL = 1000;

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
    software.push({ name, website, installers });
  }
  return { ok: true, software };
}

/** What the database holds, as a list that is safe to show (a bad value is an empty list). */
export function readSoftwareDownloads(stored: unknown): SoftwareItem[] {
  const parsed = validateSoftwareDownloads(stored ?? []);
  return parsed.ok ? parsed.software : [];
}
