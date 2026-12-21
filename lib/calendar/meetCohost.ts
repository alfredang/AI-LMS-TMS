import { calendarWritesAllowed } from './calendarGuard';
import { meetCode } from './meetLinkRule';
import { meetAccessToken } from './meetRecording';
import {
  classifyCohostError, cohostMemberName, isCohostMember, needsModeration, type CohostResult,
} from '../trainers/classTrainerSetupRule';

/**
 * Makes a trainer a CO-HOST of a class's Google Meet room (rule in
 * lib/trainers/classTrainerSetupRule.ts). The room is the one on the class's calendar
 * event, owned by the app's Google account; only the owner can add co-hosts.
 *
 * Meet REST API: `spaces.get` (by meeting code) for the space name, `spaces.members.list`
 * to see whether the trainer already is one, then `spaces.members.create` with
 * `{ email, role: 'COHOST' }`. The members resource is tried on v2 first, then on v2beta
 * (it started in Google's Developer Preview). When Meet answers that co-hosts need host
 * management, the room's `config.moderation` is turned ON and the add is tried once more.
 * Adding a member needs the `meetings.space.created` scope, reading the room and moderation
 * `meetings.space.settings` (MEET_SCOPES), on the app's service account (domain-wide
 * delegation) or else on the stored Google sign-in. Never throws.
 *
 * removeMeetCohost takes a replaced trainer off the room again (`spaces.members.delete`, same
 * scope). They can still join with the link, as any guest can.
 */

const MEET_API = 'https://meet.googleapis.com';

async function meetFetch(token: string, path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  const r = await fetch(`${MEET_API}/${path}`, {
    ...init,
    signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const body = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, body };
}

/** The room's members, from the first API version that serves them; `version` null = refused (status, body). */
async function listMembers(token: string, name: string): Promise<{ version: 'v2' | 'v2beta' | null; status: number; body: unknown }> {
  let last: { status: number; body: unknown } = { status: 0, body: null };
  for (const v of ['v2', 'v2beta'] as const) {
    const members: unknown[] = [];
    let page = '';
    let r: { ok: boolean; status: number; body: unknown };
    do {
      r = await meetFetch(token, `${v}/${name}/members?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      const b = r.body as { members?: unknown[]; nextPageToken?: string } | null;
      members.push(...(b?.members || []));
      page = r.ok ? b?.nextPageToken || '' : '';
    } while (page);
    if (r.ok) return { version: v, status: r.status, body: { members } };
    last = { status: r.status, body: r.body };
    if (r.status !== 404 && r.status !== 501) break; // a real refusal, not a missing version
  }
  return { version: null, ...last };
}

export interface EnsureCohostOptions {
  /** Report without changing the room. */
  dryRun?: boolean;
  /** Reuse one access token across many rooms. */
  token?: string | null;
}

export async function ensureMeetCohost(meetLink: string | null | undefined, trainerEmail: string, opts?: EnsureCohostOptions): Promise<CohostResult> {
  const code = meetCode(meetLink);
  if (!code) return { status: 'no_meet', meetLink: null };
  const link = `https://meet.google.com/${code}`;
  const email = trainerEmail.trim().toLowerCase();
  try {
    const token = opts?.token || await meetAccessToken();
    if (!token) return { status: 'error', meetLink: link, message: 'No Google access token (Google sign-in in Company Settings)' };

    const got = await meetFetch(token, `v2/spaces/${code}`);
    if (!got.ok) return { meetLink: link, ...classifyCohostError(got.status, got.body) };
    const name = (got.body as { name?: string } | null)?.name; // "spaces/<id>"
    if (!name) return { status: 'error', meetLink: link, message: 'Google Meet returned no space name' };

    const listed = await listMembers(token, name);
    if (!listed.version) return { meetLink: link, ...classifyCohostError(listed.status, listed.body) };
    const version = listed.version;
    if (isCohostMember(listed.body, email)) return { status: 'cohost', meetLink: link };

    // Same guard as calendar writes: a dev machine holds the production Google token.
    if (opts?.dryRun || !calendarWritesAllowed()) return { status: 'would_add', meetLink: link };

    const add = () => meetFetch(token, `${version}/${name}/members`, {
      method: 'POST', body: JSON.stringify({ email, role: 'COHOST' }),
    });
    let created = await add();
    if (!created.ok && needsModeration(created.status, created.body)) {
      const mod = await meetFetch(token, `v2/${name}?updateMask=${encodeURIComponent('config.moderation')}`, {
        method: 'PATCH', body: JSON.stringify({ config: { moderation: 'ON' } }),
      });
      if (!mod.ok) return { meetLink: link, ...classifyCohostError(mod.status, mod.body) };
      created = await add();
    }
    if (!created.ok) {
      // Added meanwhile (another run of the job): Meet answers 409.
      if (created.status === 409) return { status: 'cohost', meetLink: link };
      return { meetLink: link, ...classifyCohostError(created.status, created.body) };
    }
    return { status: 'added', meetLink: link };
  } catch (e) {
    return { status: 'error', meetLink: link, message: e instanceof Error ? e.message : String(e) };
  }
}

export interface RemoveCohostResult {
  /** `not_cohost`: already off the room (or the room is gone); `failed`: Google refused, `message` says why. */
  status: 'removed' | 'not_cohost' | 'would_remove' | 'failed';
  message?: string;
}

/** Takes a trainer who is no longer on the class off the room's co-hosts. Never throws. */
export async function removeMeetCohost(code: string, trainerEmail: string, opts?: EnsureCohostOptions): Promise<RemoveCohostResult> {
  const failed = (status: number, body: unknown): RemoveCohostResult => {
    const c = classifyCohostError(status, body);
    return c.status === 'not_found' ? { status: 'not_cohost', message: c.message } : { status: 'failed', message: c.message };
  };
  try {
    const token = opts?.token || await meetAccessToken();
    if (!token) return { status: 'failed', message: 'No Google access token (Google sign-in in Company Settings)' };
    const got = await meetFetch(token, `v2/spaces/${code}`);
    if (!got.ok) return failed(got.status, got.body);
    const name = (got.body as { name?: string } | null)?.name;
    if (!name) return { status: 'failed', message: 'Google Meet returned no space name' };
    const listed = await listMembers(token, name);
    if (!listed.version) return failed(listed.status, listed.body);
    const member = cohostMemberName(listed.body, trainerEmail);
    if (!member) return { status: 'not_cohost' };
    if (opts?.dryRun || !calendarWritesAllowed()) return { status: 'would_remove' };
    const del = await meetFetch(token, `${listed.version}/${member}`, { method: 'DELETE' });
    if (del.ok) return { status: 'removed' };
    if (del.status === 404) return { status: 'not_cohost' }; // taken off meanwhile
    return failed(del.status, del.body);
  } catch (e) {
    return { status: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
}
