import type { calendar_v3 } from 'googleapis';
import type { CalendarClient } from '../calendar/calendarClient';
import { ensureEventMeet } from '../calendar/eventMeet';
import { ensureMeetCohost, removeMeetCohost } from '../calendar/meetCohost';
import { meetCode } from '../calendar/meetLinkRule';
import { ensureMeetAutoRecording } from '../calendar/meetRecording';
import { planDayEvents, storefrontCalendarAction, storefrontGuests, type StorefrontClass } from './storefrontClassRule';
import { eventChanges, mergeGuests, sharedMeet, storefrontEventBody } from './storefrontEventRule';

/**
 * Writes one non-WSQ storefront class to Google Calendar from its Admin Calendar record
 * (rule: ./storefrontClassRule.ts): one event per class day, the learners and the trainer as
 * guests, a Google Meet room once the class is confirmed, recording on for Virtual and Hybrid,
 * the trainer as co-host. Same event as the funded classes on the same calendar.
 *
 * One way: the only things read from an event are its own state (to change just what differs) and
 * the Meet link Google made for it. Google emails nobody: every write is sendUpdates 'none'.
 * The caller holds the class's lock (./storefrontClassStore.ts).
 */

type GoogleEvent = calendar_v3.Schema$Event;

export interface StorefrontCalendarState {
  eventIds: Record<string, string>;
  guests: string[];
  meetLink: string;
  /** `<Meet code>|<co-host email>|<mode>` already set up on the room; '' = not done yet. */
  meetSetup: string;
}
export interface StorefrontCalendarResult extends StorefrontCalendarState {
  ok: boolean;
  /** What was done or what went wrong, in words staff can read. */
  notes: string[];
}

export interface MeetRoomTools {
  record: typeof ensureMeetAutoRecording;
  addCohost: typeof ensureMeetCohost;
  removeCohost: typeof removeMeetCohost;
}
const ROOM: MeetRoomTools = { record: ensureMeetAutoRecording, addCohost: ensureMeetCohost, removeCohost: removeMeetCohost };

const statusOf = (e: any): number => Number(e?.code ?? e?.response?.status ?? e?.status) || 0;
const reason = (e: any): string => String(e?.response?.data?.error?.message || e?.message || e).slice(0, 300);

export async function writeStorefrontClassCalendar(
  c: StorefrontClass, state: StorefrontCalendarState, client: CalendarClient, room: MeetRoomTools = ROOM,
): Promise<StorefrontCalendarResult> {
  const out: StorefrontCalendarResult = { ...state, eventIds: { ...state.eventIds }, ok: true, notes: [] };
  try {
    await write(c, out, client, room);
  } catch (e) {
    // What was written so far is kept (out.eventIds), so the next try carries on from there.
    out.ok = false;
    out.notes.push(`Google Calendar: ${reason(e)}`);
  }
  return out;
}

async function write(c: StorefrontClass, out: StorefrontCalendarResult, { calendar, calendarId }: CalendarClient, room: MeetRoomTools): Promise<void> {
  const events = calendar.events;
  const get = async (eventId: string): Promise<GoogleEvent | null> => {
    try {
      const e = (await events.get({ calendarId, eventId })).data;
      return e.status === 'cancelled' ? null : e;
    } catch (e) {
      if ([404, 410].includes(statusOf(e))) return null;
      throw e;
    }
  };
  const remove = async (eventId: string): Promise<void> => {
    try { await events.removeEvent({ calendarId, eventId, sendUpdates: 'none' }); }
    catch (e) { if (![404, 410].includes(statusOf(e))) throw e; }
  };
  const patch = async (event: GoogleEvent, requestBody: GoogleEvent): Promise<GoogleEvent> => (await events.applyPatch(
    { calendarId, eventId: event.id!, sendUpdates: 'none', requestBody, ...(requestBody.conferenceData ? { conferenceDataVersion: 1 } : {}) },
    { headers: { 'If-Match': event.etag || '*' } },
  )).data;

  // The storefront's own event ids count only until this LMS has written the class once.
  if (!Object.keys(out.eventIds).length) out.eventIds = { ...c.eventIds };
  const action = storefrontCalendarAction(c);
  if (action === 'leave') {
    out.notes.push(c.cancelled ? 'The class is cancelled: its events are left as they are' : 'The class is over');
    return;
  }
  if (!Object.keys(out.eventIds).length) {
    const found = (await events.list({ calendarId, privateExtendedProperty: [`mmsClassId=${c.classId}`], showDeleted: false, maxResults: 100 })).data.items || [];
    for (const e of found) {
      const day = (e.start?.dateTime || e.start?.date || '').slice(0, 10);
      if (e.id && day && e.status !== 'cancelled' && !out.eventIds[day]) out.eventIds[day] = e.id;
    }
  }
  if (action === 'remove') {
    const n = Object.keys(out.eventIds).length;
    for (const [day, id] of Object.entries(out.eventIds)) { await remove(id); delete out.eventIds[day]; }
    out.guests = [];
    out.notes.push(n ? 'No learner is left: its events are off Google Calendar' : 'No learner yet: not on Google Calendar');
    return;
  }

  const guests = storefrontGuests(c);
  const gone = [...new Set([...out.guests, ...c.departed])].filter((e) => !guests.includes(e));
  const plan = planDayEvents(c.days, out.eventIds);
  const current: Record<string, GoogleEvent | null> = {};
  for (const day of c.days) current[day] = plan.byDay[day] ? await get(plan.byDay[day]!) : null;

  const insert = async (day: string, extra: GoogleEvent = {}): Promise<void> => {
    const requestBody = { ...storefrontEventBody(c, day, link), attendees: guests.map((email) => ({ email })), ...extra };
    current[day] = (await events.createEvent({ calendarId, sendUpdates: 'none', requestBody, ...(extra.conferenceData ? { conferenceDataVersion: 1 } : {}) })).data;
    out.eventIds[day] = current[day]!.id!;
  };

  const first = c.days[0];
  let link = c.meetLink || (c.confirmed ? out.meetLink : '');
  if (!current[first]) await insert(first);
  if (!link && c.confirmed) {
    const place = (current[first]!.location || '').trim();
    if (/^https?:\/\/\S+$/i.test(place)) link = place;
    else {
      const made = await ensureEventMeet(current[first]!, {
        calendarId,
        get: async (id) => { const e = await get(id); if (!e) throw new Error('the event was deleted while its Meet link was made'); return e; },
        request: async (id, etag, requestId) => {
          await patch({ id, etag }, { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } });
        },
      });
      current[first] = made.event;
      if (made.link) link = made.link;
      else if (made.status === 'conflict') out.notes.push('Its event has another meeting provider: no Google Meet link was made');
      else { out.ok = false; out.notes.push('Google gave no Meet link yet'); }
    }
  }
  out.meetLink = link;

  for (const day of c.days) {
    const meet = day === first ? null : sharedMeet(current[first]!);
    if (!current[day]) { await insert(day, meet ? { conferenceData: meet } : {}); continue; }
    for (let attempt = 0; ; attempt++) {
      const event = current[day]!;
      const change = eventChanges(event, storefrontEventBody(c, day, link));
      const attendees = mergeGuests(event, guests, gone);
      if (attendees) change.attendees = attendees;
      if (meet && !event.conferenceData?.conferenceId) change.conferenceData = meet;
      try {
        if (Object.keys(change).length) current[day] = await patch(event, change);
        break;
      } catch (e) {
        // 412: the event changed after it was read, as when Google finishes a new Meet room.
        if (statusOf(e) !== 412 || attempt >= 2) throw e;
        current[day] = await get(event.id!);
        if (!current[day]) { await insert(day, meet ? { conferenceData: meet } : {}); break; }
      }
    }
    // An event that served a day the class no longer has is known by its new day only.
    for (const [d, id] of Object.entries(out.eventIds)) if (id === current[day]!.id && d !== day) delete out.eventIds[d];
    out.eventIds[day] = current[day]!.id!;
  }
  for (const id of plan.drop) {
    await remove(id);
    for (const [d, known] of Object.entries(out.eventIds)) if (known === id) delete out.eventIds[d];
  }
  for (const d of Object.keys(out.eventIds)) if (!c.days.includes(d)) delete out.eventIds[d];
  out.guests = guests;
  out.notes.push(`On Google Calendar: ${c.days.length} day event${c.days.length === 1 ? '' : 's'}, ${guests.length} guest${guests.length === 1 ? '' : 's'}`);

  await setUpRoom(c, out, room);
}

/** Recording and co-host of the class's Meet room, once per room, trainer and class type. A refusal never fails the class. */
async function setUpRoom(c: StorefrontClass, out: StorefrontCalendarResult, room: MeetRoomTools): Promise<void> {
  const code = meetCode(out.meetLink);
  if (!code) return;
  const trainer = c.trainer?.guest ? c.trainer.email : '';
  const want = `${code}|${trainer}|${c.mode}`;
  if (out.meetSetup === want) return;
  const [oldCode, oldTrainer] = out.meetSetup.split('|');
  let done = true;
  if (c.mode !== 1) {
    const r = await room.record(out.meetLink);
    if (!['on', 'turned_on'].includes(r.status)) { done = false; out.notes.push(`Recording is not on: ${r.message || r.status}`); }
  }
  if (oldTrainer && oldTrainer !== trainer && oldCode === code) {
    const r = await room.removeCohost(code, oldTrainer);
    if (r.status === 'failed') { done = false; out.notes.push(`The former trainer is still co-host: ${r.message || 'refused'}`); }
  }
  if (trainer) {
    const r = await room.addCohost(out.meetLink, trainer);
    if (!['cohost', 'added'].includes(r.status)) { done = false; out.notes.push(`The trainer is not co-host yet: ${r.message || r.status}`); }
  }
  if (done) out.meetSetup = want;
}
