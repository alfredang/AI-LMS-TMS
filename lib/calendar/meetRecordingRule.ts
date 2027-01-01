/**
 * Rule (2026-11-21, every class since 2026-12-30): every class session held on Google
 * Meet is recorded automatically, Physical classes too (each class has a Meet room, and a
 * trainer who opens it wants the session kept). The room must have auto-recording ON, so
 * the recording starts without anyone pressing Record. The hourly job save_class_recordings
 * checks every room and files the recordings (lib/google-drive/classRecordings.ts).
 * 2026-12-30: 68 of 90 rooms were OFF, all made before the app had the Meet permission
 * (21 Dec), because no job checked them any more.
 *
 * Pure module (no DB, no Google import) so the decisions can be unit-tested; the
 * Meet API calls live in ./meetRecording (`ensureMeetAutoRecording`).
 */
import { meetCode } from './meetLinkRule';

/** Scope the stored Google token needs to read and change a Meet room's settings. */
export const MEET_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/meetings.space.settings';
/** Scope Google requires to add a member (a co-host) to a Meet room (`spaces.members.create`). */
export const MEET_CREATED_SCOPE = 'https://www.googleapis.com/auth/meetings.space.created';
/** Everything the app does on a Meet room: auto-recording, host management, co-hosts. */
export const MEET_SCOPES = [MEET_SETTINGS_SCOPE, MEET_CREATED_SCOPE];

/** What staff do when Google says the Meet scopes are missing (either route is enough). */
export const MEET_SCOPE_MISSING_MESSAGE =
  'The app has no Google Meet permission. In Google Admin → Security → API controls → Domain-wide delegation, add the scopes '
  + `${MEET_SCOPES.join(' and ')} to the app's service account; or renew the Google sign-in in Company Settings → Integration → Google `
  + '(Renew via Google Sign-In) and accept the Google Meet permission.';

export type AutoRecordingStatus =
  /** Auto-recording was already ON. */
  | 'on'
  /** Auto-recording was OFF and has been turned ON. */
  | 'turned_on'
  /** Auto-recording is OFF; a dry run or a non-production process did not change it. */
  | 'would_turn_on'
  /** Neither Google credential has the Meet scopes (MEET_SCOPE_MISSING_MESSAGE). */
  | 'scope_missing'
  /** The Google Meet REST API is not enabled on the Google Cloud project. */
  | 'api_disabled'
  /** The app's Google account does not own the room (the Meet was made by someone else). */
  | 'not_owner'
  /** Meet does not know the room (expired or mistyped code). */
  | 'not_found'
  | 'error';

/**
 * Rule (user, 2026-12-31): anyone with a class's Google Meet link joins without asking.
 * Google's default (TRUSTED) lets in only the accounts on the calendar event, so a learner
 * signed in with another email, or with no Google account, waited for a host to admit them.
 */
export type MeetAccessStatus = 'open' | 'opened' | 'would_open' | 'failed';

export interface AutoRecordingResult {
  /** Auto-recording only; open access is reported apart, so neither hides the other. */
  status: AutoRecordingStatus;
  meetLink: string;
  message?: string;
  /** Not set when the room could not be read at all. */
  access?: MeetAccessStatus;
  accessMessage?: string;
}

/** True when anyone with the link joins the room without asking (`config.accessType`). */
export function isOpenAccess(space: unknown): boolean {
  return (space as { config?: { accessType?: string } } | null)?.config?.accessType === 'OPEN';
}

/** True when the outcome leaves the room recording automatically. */
export const autoRecordingOk = (s: AutoRecordingStatus): boolean => s === 'on' || s === 'turned_on';

/**
 * The Meet rooms of a run that must record automatically: a Physical, Virtual or Hybrid
 * class (a run with no class type is Physical), only Google Meet links (Zoom and Teams are
 * outside this rule), one entry per room.
 */
export function roomsNeedingAutoRecording(classType: string | null | undefined, links: Array<string | null | undefined>): string[] {
  if (!/^(physical|virtual|hybrid)?$/i.test((classType || '').trim())) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of links) {
    const code = meetCode(l);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(`https://meet.google.com/${code}`);
  }
  return out;
}

/** Reads `config.artifactConfig.recordingConfig.autoRecordingGeneration` off a Meet space. */
export function isAutoRecordingOn(space: unknown): boolean {
  const v = (space as { config?: { artifactConfig?: { recordingConfig?: { autoRecordingGeneration?: string } } } } | null)
    ?.config?.artifactConfig?.recordingConfig?.autoRecordingGeneration;
  return v === 'ON';
}

/** Maps a failed Meet API response to the reason staff can act on. */
export function classifyMeetApiError(httpStatus: number, body: unknown): { status: AutoRecordingStatus; message: string } {
  const err = (body as { error?: { message?: string; details?: Array<{ reason?: string }> } } | null)?.error;
  const reasons = (err?.details || []).map(d => d?.reason || '');
  const text = err?.message || `Google Meet API returned HTTP ${httpStatus}`;
  if (reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient authentication scopes/i.test(text)) {
    return {
      status: 'scope_missing',
      message: MEET_SCOPE_MISSING_MESSAGE,
    };
  }
  if (reasons.includes('SERVICE_DISABLED') || /has not been used in project|is disabled/i.test(text)) {
    return {
      status: 'api_disabled',
      message: 'The Google Meet REST API is not enabled on the Google Cloud project of the Google Client ID. Enable it in Google Cloud Console → APIs & Services.',
    };
  }
  if (httpStatus === 404) return { status: 'not_found', message: 'Google Meet does not know this room.' };
  if (httpStatus === 403) {
    return {
      status: 'not_owner',
      message: `Only the room's owner can change its settings, and the app's Google account does not own this room (${text}).`,
    };
  }
  return { status: 'error', message: text };
}
