import { createHash } from 'node:crypto';
import type { calendar_v3 } from 'googleapis';

type Event = calendar_v3.Schema$Event;
const meetPattern = /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b/gi;

export function googleMeetLinks(text: string): string[] {
  return [...new Set((text.match(meetPattern) || []).map(link => link.toLowerCase()))];
}

/** Native conference first; an existing pasted Meet must also be preserved. */
export function eventNativeGoogleMeet(event: Event): string | null {
  const native = [event.hangoutLink, ...(event.conferenceData?.entryPoints || [])
    .filter(entry => entry.entryPointType === 'video').map(entry => entry.uri)]
    .find(link => link && /^https:\/\/meet\.google\.com\//i.test(link));
  return googleMeetLinks(native || '')[0] || null;
}

export function eventGoogleMeet(event: Event): string | null {
  return eventNativeGoogleMeet(event) || googleMeetLinks(event.description || '')[0] || null;
}

export function eventMeetState(event: Event): 'ready' | 'missing' | 'pending' | 'failed' | 'conflict' {
  const native = eventNativeGoogleMeet(event), described = googleMeetLinks(event.description || '');
  if (described.length > 1 || (native && described.some(link => link !== native))) return 'conflict';
  if (eventGoogleMeet(event)) return 'ready';
  const conference = event.conferenceData;
  // Never replace a different provider or an incomplete existing conference.
  if (event.hangoutLink || conference?.conferenceId || conference?.entryPoints?.length
    || (conference?.conferenceSolution && conference.conferenceSolution.key?.type !== 'hangoutsMeet')
    || (conference?.createRequest?.conferenceSolutionKey?.type
      && conference.createRequest.conferenceSolutionKey.type !== 'hangoutsMeet')) return 'conflict';
  if (conference?.createRequest) return conference.createRequest.status?.statusCode === 'failure' ? 'failed' : 'pending';
  return conference ? 'conflict' : 'missing';
}

export interface EventMeetResult {
  status: 'ready' | 'pending' | 'failed' | 'conflict';
  event: Event;
  link?: string;
}

/** Called under the existing run lock, with a freshly verified event. No business execution or schedule. */
export async function ensureEventMeet(event: Event, deps: {
  calendarId: string;
  get(eventId: string): Promise<Event>;
  request(eventId: string, etag: string, requestId: string): Promise<void>;
  wait?(milliseconds: number): Promise<void>;
}): Promise<EventMeetResult> {
  const state = eventMeetState(event);
  if (state === 'ready') return { status: 'ready', event, link: eventGoogleMeet(event)! };
  if (state === 'conflict' || !event.id || event.status === 'cancelled' || !event.etag) return { status: 'conflict', event };
  if (state !== 'pending') {
    // Stable across an uncertain response/restart of this event version. A new
    // version also permits recreation after an owner deliberately removes a room.
    // Never replace an accepted or pending request, whatever the event version.
    const previousFailure = state === 'failed' ? event.conferenceData?.createRequest?.requestId || 'failure' : '';
    const requestId = 'lms-' + createHash('sha256').update(JSON.stringify([deps.calendarId, event.id, event.etag, previousFailure])).digest('hex');
    await deps.request(event.id, event.etag, requestId);
  }
  let fresh = event;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await (deps.wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(750);
    fresh = await deps.get(event.id);
    if (fresh.id !== event.id || fresh.status === 'cancelled') return { status: 'conflict', event: fresh };
    const current = eventMeetState(fresh);
    if (current === 'ready') return { status: 'ready', event: fresh, link: eventGoogleMeet(fresh)! };
    if (current === 'failed' || current === 'conflict') return { status: current, event: fresh };
  }
  return { status: 'pending', event: fresh };
}
