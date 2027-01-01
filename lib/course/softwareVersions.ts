import { githubRepo, versionFromTag, type SoftwareItem, type SoftwareView } from './softwareDownloadRule';

// Software Download: the latest release of a software whose website is its GitHub repo, so the class
// page stays right after the app updates itself. Public GitHub API, no token: 60 calls an hour for the
// server, hence the cache. A lookup never fails the page, which then shows the version staff typed.

const FRESH_MS = 60 * 60_000;
/** After a failed lookup, keep what was known and ask again sooner than an hour. */
const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 3_000;

const cache = new Map<string, { until: number; version: Promise<string> }>();

async function fetchLatest(owner: string, repo: string): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lms-tms' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return '';   // no such public repo, or it has no release
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return versionFromTag(((await res.json()) as { tag_name?: unknown }).tag_name);
}

/** The latest release's version, or '' (not a GitHub repo, no release, GitHub not reachable). Never throws. */
export async function latestVersion(website: string, now = Date.now()): Promise<string> {
  const found = githubRepo(website);
  if (!found) return '';
  const key = `${found.owner}/${found.repo}`.toLowerCase();
  const known = cache.get(key);
  if (known && known.until > now) return known.version;

  const entry = { until: now + FRESH_MS, version: Promise.resolve('') };
  entry.version = fetchLatest(found.owner, found.repo).catch(async (err) => {
    console.warn(`[software-downloads] latest release of ${key} not read:`, err instanceof Error ? err.message : err);
    entry.until = now + RETRY_MS;
    return known ? known.version : '';
  });
  cache.set(key, entry);
  return entry.version;
}

export async function withLatestVersions(software: SoftwareItem[]): Promise<SoftwareView[]> {
  return Promise.all(software.map(async (item) => {
    const latest = await latestVersion(item.website);
    return latest ? { ...item, latestVersion: latest } : item;
  }));
}
