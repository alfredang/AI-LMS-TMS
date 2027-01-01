import pool from '../db';
import { getGoogleAccessToken } from '../google-auth/googleAuth';
import { calendarWritesAllowed } from './calendarGuard';
import { meetCode } from './meetLinkRule';
import { MEET_SCOPES, classifyMeetApiError, isAutoRecordingOn, isOpenAccess, type AutoRecordingResult } from './meetRecordingRule';

/**
 * Turns auto-recording ON for a class's Google Meet room and opens the room to anyone with
 * the link (both rules in ./meetRecordingRule). The room is the one on the class's calendar event, so it is
 * owned by the app's Google account, the only account allowed to change it.
 *
 * Uses the Meet REST API v2: `spaces.get` (by meeting code) then `spaces.patch` of
 * `config.artifactConfig.recordingConfig.autoRecordingGeneration` and of `config.accessType`,
 * one patch each, so a refusal of one does not stop the other. Never throws:
 * a failure is returned as a status so a calendar sync keeps going.
 */

const MEET_API = 'https://meet.googleapis.com/v2';
const RECORDING_FIELD = 'config.artifactConfig.recordingConfig.autoRecordingGeneration';

type AccessResult = Pick<AutoRecordingResult, 'access' | 'accessMessage'>;

/** Anyone with the link joins without asking to be let in. */
async function openAccess(token: string, name: string, space: unknown, mayWrite: boolean): Promise<AccessResult> {
  if (isOpenAccess(space)) return { access: 'open' };
  if (!mayWrite) return { access: 'would_open' };
  try {
    const patched = await meetFetch(token, `${name}?updateMask=config.accessType`, {
      method: 'PATCH', body: JSON.stringify({ config: { accessType: 'OPEN' } }),
    });
    if (!patched.ok) return { access: 'failed', accessMessage: classifyMeetApiError(patched.status, patched.body).message };
    if (!isOpenAccess(patched.body)) return { access: 'failed', accessMessage: 'Google Meet accepted the change but the room is still not open to anyone with the link.' };
    return { access: 'opened' };
  } catch (e) {
    return { access: 'failed', accessMessage: e instanceof Error ? e.message : String(e) };
  }
}

async function accessToken(): Promise<string> {
  return getGoogleAccessToken(pool, MEET_SCOPES);
}

async function meetFetch(token: string, path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
  const r = await fetch(`${MEET_API}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const body = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, body };
}

export interface EnsureAutoRecordingOptions {
  /** Report the room's state without changing it. */
  dryRun?: boolean;
  /** Reuse one access token across many rooms (a sync checks every upcoming class). */
  token?: string;
}

export async function ensureMeetAutoRecording(meetLink: string, opts?: EnsureAutoRecordingOptions): Promise<AutoRecordingResult> {
  const code = meetCode(meetLink);
  if (!code) return { status: 'error', meetLink, message: 'Not a Google Meet link' };
  const link = `https://meet.google.com/${code}`;
  let access: AccessResult = {};
  try {
    const token = opts?.token || await accessToken();
    const got = await meetFetch(token, `spaces/${code}`);
    if (!got.ok) return { meetLink: link, ...classifyMeetApiError(got.status, got.body) };
    const name = (got.body as { name?: string } | null)?.name; // "spaces/<id>": patch does not accept the meeting code
    if (!name) return { status: 'error', meetLink: link, message: 'Google Meet returned no space name' };

    // Same guard as calendar writes: a dev machine holds the production Google token.
    const mayWrite = !opts?.dryRun && calendarWritesAllowed();
    access = await openAccess(token, name, got.body, mayWrite);
    if (isAutoRecordingOn(got.body)) return { status: 'on', meetLink: link, ...access };
    if (!mayWrite) return { status: 'would_turn_on', meetLink: link, ...access };

    const patched = await meetFetch(token, `${name}?updateMask=${encodeURIComponent(RECORDING_FIELD)}`, {
      method: 'PATCH',
      body: JSON.stringify({ config: { artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } } } }),
    });
    if (!patched.ok) return { meetLink: link, ...classifyMeetApiError(patched.status, patched.body), ...access };
    if (!isAutoRecordingOn(patched.body)) {
      return { status: 'error', meetLink: link, message: 'Google Meet accepted the change but auto-recording is still off (the Workspace edition or admin policy may not allow recording).', ...access };
    }
    return { status: 'turned_on', meetLink: link, ...access };
  } catch (e) {
    return { status: 'error', meetLink: link, message: e instanceof Error ? e.message : String(e), ...access };
  }
}

/** One access token for a batch of rooms; null when Google credentials are not usable. */
export async function meetAccessToken(): Promise<string | null> {
  try { return await accessToken(); } catch (e) {
    console.warn('[meetRecording] no Google access token:', e instanceof Error ? e.message : e);
    return null;
  }
}
