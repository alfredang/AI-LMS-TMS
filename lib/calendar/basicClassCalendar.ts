import { createHash } from 'node:crypto';
import type { calendar_v3 } from 'googleapis';
import { readCalendarCourseInfo } from './courseInfoDescription';

export interface BasicSession { key: string; date: string; startTime: string; endTime: string; mode: 'Physical' | 'Virtual' | 'Hybrid'; venue: string }
export interface BasicCalendarClass {
  key: string; courseCode: string; title: string; courseRunId?: string; mmsClassId?: string;
  lmsRunId?: string; sourceFingerprint?: string; existingEventId?: string; canUpdateBasicFields?: boolean; sessions: BasicSession[]; attendees?: string[]; removeAttendees?: string[];
}
export interface BasicSnapshot { start: string; end: string; summary: string; location: string; colorId: string }
export interface BasicBinding { eventId: string; owned: boolean; scheduleHash: string; snapshot?: BasicSnapshot }
export interface BasicCalendarDependencies {
  calendarId: string;
  events: Pick<calendar_v3.Resource$Events, 'get' | 'list' | 'insert' | 'patch'>;
  binding(session: BasicSession): Promise<BasicBinding | null>;
  save(session: BasicSession, binding: BasicBinding): Promise<void>;
}
export interface BasicCalendarResult {
  status: 'ok'; created: number; adopted: number; kept: number; updated: number; attendeesAdded: number;
  notificationRequests: number; errors: number; reviews: number; eventIds: string[]; reasons: string[]; addedEmails: string[]; attendeesRemoved: number; unchanged: number;
}
export const emptyBasicResult = (): BasicCalendarResult => ({ status: 'ok', created: 0, adopted: 0, kept: 0, updated: 0,
  attendeesAdded: 0, notificationRequests: 0, errors: 0, reviews: 0, eventIds: [], reasons: [], addedEmails: [], attendeesRemoved: 0, unchanged:0 });
export const basicHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const email = (value: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && value.length <= 254;
const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const time = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const errorCode = (error: unknown) => Number((error as { code?: number; response?: { status?: number } })?.code || (error as { response?: { status?: number } })?.response?.status);
const sgt = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Singapore' }).replace(' ', 'T') : '';
const startOf = (session: BasicSession) => `${session.date}T${session.startTime}:00+08:00`;
const endOf = (session: BasicSession) => `${session.date}T${session.endTime}:00+08:00`;
const scheduleHash = (session: BasicSession) => basicHash([session.date, session.startTime, session.endTime, session.mode, session.venue]);
const protectedEvent = (event: calendar_v3.Schema$Event, owner: string) => (event.description || '').includes('<!-- TMS CLASS')
  || !!event.extendedProperties?.private?.lmsClassOwner && event.extendedProperties.private.lmsClassOwner !== owner;
function desiredSnapshot(input: BasicCalendarClass, session: BasicSession, index: number): BasicSnapshot {
  const prefix = session.mode === 'Virtual' ? '[VIRTUAL] ' : session.mode === 'Hybrid' ? '[HYBRID] ' : '';
  return { start: startOf(session), end: endOf(session),
    summary: `${input.sessions.length > 1 ? `Day ${index + 1} - ` : ''}${prefix}${input.courseCode.startsWith('TGS-') ? 'WSQ - ' : ''}${input.title}`,
    location: session.mode === 'Virtual' ? 'Virtual Classroom' : session.venue, colorId: session.mode === 'Virtual' ? '5' : /\bexternal\b/i.test(input.title) ? '8' : '9' };
}
const snapshotMatches = (event: calendar_v3.Schema$Event, snapshot: BasicSnapshot) => Date.parse(event.start?.dateTime || '') === Date.parse(snapshot.start)
  && Date.parse(event.end?.dateTime || '') === Date.parse(snapshot.end) && event.summary === snapshot.summary
  && (event.location || '') === snapshot.location && event.colorId === snapshot.colorId;
function identity(event: calendar_v3.Schema$Event, input: BasicCalendarClass): boolean {
  const info = readCalendarCourseInfo(event.description || '');
  if (info.courseRunId.some(id => id !== input.courseRunId) || info.mmsClassId.some(id => id !== input.mmsClassId)
    || info.courseCode.some(code => code.toUpperCase() !== input.courseCode.toUpperCase())) return false;
  return true;
}
function exactSchedule(event: calendar_v3.Schema$Event, session: BasicSession) {
  return sgt(event.start?.dateTime) === `${session.date}T${session.startTime}:00` && sgt(event.end?.dateTime) === `${session.date}T${session.endTime}:00`;
}
function legacyCodes(event: calendar_v3.Schema$Event) {
  return (event.description || '').replace(/<br\b[^>]*>|<\/(?:p|div)>/gi,'\n').replace(/<[^>]*>/g,'').split(/\r?\n/)
    .map(line=>line.trim().toUpperCase()).filter(line=>/^(?:TGS-\d+|C\d+)$/.test(line));
}
function candidate(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession) {
  if (event.status === 'cancelled' || !exactSchedule(event, session) || !identity(event, input)) return false;
  const fields = readCalendarCourseInfo(event.description || '');
  return !!(input.courseRunId && fields.courseRunId.includes(input.courseRunId)
    || input.mmsClassId && fields.mmsClassId.includes(input.mmsClassId)
    || fields.courseCode.some(code=>code.toUpperCase()===input.courseCode) || legacyCodes(event).includes(input.courseCode));
}
function unresolvedNearbyClass(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession) {
  if (event.status==='cancelled' || sgt(event.start?.dateTime).slice(0,10)!==session.date) return false;
  const fields=readCalendarCourseInfo(event.description || '');
  // A verified different funded run is a separate class; an unlabelled legacy
  // event with the same code/title may instead have a corrected schedule.
  if (input.courseRunId && fields.courseRunId.length && fields.courseRunId.every(id=>id!==input.courseRunId)) return false;
  const codes=[...fields.courseCode.map(code=>code.toUpperCase()),...legacyCodes(event)];
  const sameIdentity=fields.courseRunId.includes(input.courseRunId || '') || fields.mmsClassId.includes(input.mmsClassId || '');
  if (codes.length && codes.every(code=>code!==input.courseCode) && !sameIdentity) return false;
  const words=(value:string)=>value.toLowerCase().replace(/\b(?:day\s+\d+|wsq|virtual|hybrid|external)\b/g,'').replace(/[^a-z0-9]+/g,'');
  return codes.includes(input.courseCode) || sameIdentity
    || !!event.summary && words(event.summary)===words(input.title);
}
export function validateBasicClass(input: BasicCalendarClass): void {
  if (!input.key || input.key.length > 200 || !input.title?.trim() || input.title.length > 500
    || !/^(?:TGS-\d+|C\d+)$/.test(input.courseCode) || !input.sessions.length || input.sessions.length > 120) throw new Error('invalid_basic_class');
  const keys = new Set<string>();
  for (const session of input.sessions) {
    if (!session.key || keys.has(session.key) || !validDay(session.date) || !time(session.startTime) || !time(session.endTime)
      || session.endTime <= session.startTime || !['Physical', 'Virtual', 'Hybrid'].includes(session.mode) || session.venue.length > 1000) throw new Error('invalid_basic_session');
    keys.add(session.key);
  }
  if (input.courseRunId && !/^\d+$/.test(input.courseRunId) || input.mmsClassId && !/^(?:C|[A-Z]{2})\d{6,}$/.test(input.mmsClassId)) throw new Error('invalid_basic_class_identity');
  if ((input.attendees || []).length > 1000 || (input.attendees || []).some(value => !email(value))) throw new Error('invalid_basic_attendee');
  if ((input.removeAttendees || []).some(value => !email(value))) throw new Error('invalid_basic_attendee');
}

/** One basic event writer for MMS, native LMS and DA/CA callers. Enrichment is a separate caller step.
 * The caller serializes all operations for input.key. Google writes use conditional versions/readback.
 * A deterministic reserved event ID survives a lost insert response without creating another event.
 */
export async function ensureBasicClassCalendar(input: BasicCalendarClass, deps: BasicCalendarDependencies,
  options: { notify?: boolean; dryRun?: boolean } = {}): Promise<BasicCalendarResult> {
  validateBasicClass(input);
  const out = emptyBasicResult();
  const dates = input.sessions.map(s => s.date).sort();
  const inventory: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  const pages = new Set<string>();
  do {
    const page = await deps.events.list({ calendarId: deps.calendarId, timeMin: dates[0] + 'T00:00:00+08:00',
      timeMax: new Date(Date.parse(dates.at(-1)! + 'T00:00:00+08:00') + 86400000).toISOString(), singleEvents: true, maxResults: 2500, pageToken });
    inventory.push(...(page.data.items || []));
    pageToken = page.data.nextPageToken || undefined;
    if (pageToken && (pages.has(pageToken) || pages.size >= 100)) throw new Error('incomplete_calendar_inventory');
    if (pageToken) pages.add(pageToken);
  } while (pageToken);
  const owner = basicHash([deps.calendarId, input.key]);
  for (const [index, session] of input.sessions.entries()) {
    try {
      let createdHere = false;
      const desired = desiredSnapshot(input, session, index);
      let binding = await deps.binding(session);
      const inheritedBinding = !binding && !!input.existingEventId && input.sessions.length === 1;
      if (inheritedBinding) binding = { eventId: input.existingEventId!, owned: false, scheduleHash: '' };
      let event: calendar_v3.Schema$Event | undefined;
      if (binding) {
        try { event = (await deps.events.get({ calendarId: deps.calendarId, eventId: binding.eventId })).data; }
        catch (error) { if (errorCode(error) !== 404) throw error; }
        if (event?.status === 'cancelled') { out.reviews++; out.reasons.push('mapped_event_cancelled'); continue; }
        if (event && protectedEvent(event,owner)) { out.reviews++; out.reasons.push('other_calendar_writer_owns_event'); continue; }
        if (event && !identity(event, input)) { out.reviews++; out.reasons.push('mapped_identity_conflict'); continue; }
        if (event && binding.owned && event.extendedProperties?.private?.lmsClassOwner !== owner) { out.reviews++; out.reasons.push('mapped_owner_conflict'); continue; }
      }
      if (!event) {
        const matches = inventory.filter(item => candidate(item, input, session));
        if (matches.length > 1) { out.reviews++; out.reasons.push('multiple_calendar_matches'); continue; }
        if (matches.length === 1) {
          if (protectedEvent(matches[0],owner)) { out.reviews++; out.reasons.push('other_calendar_writer_owns_event'); continue; }
          event = matches[0]; binding = { eventId: event.id!, owned: false, scheduleHash: scheduleHash(session) };
          if (!options.dryRun) await deps.save(session, binding);
          out.adopted++;
        } else {
          if (inventory.some(item=>unresolvedNearbyClass(item,input,session))) { out.reviews++; out.reasons.push('existing_class_schedule_or_identity_requires_review'); continue; }
          if (input.removeAttendees?.length) { out.reviews++; out.reasons.push('withdrawal_event_not_found'); continue; }
          const eventId = binding?.eventId || basicHash(['class-event', deps.calendarId, input.key, session.key]);
          binding = { eventId, owned: true, scheduleHash: scheduleHash(session), snapshot: desired };
          if (options.dryRun) { out.created++; continue; }
          // Persist reservation BEFORE Google. A failed response never loses the intended ID.
          await deps.save(session, binding);
          const description = `Course Title: ${input.title}\nCourse Code: ${input.courseCode}`
            + (input.courseRunId ? `\nCourse Run ID: ${input.courseRunId}` : '') + (input.mmsClassId ? `\nMMS Class ID: ${input.mmsClassId}` : '');
          try {
            event = (await deps.events.insert({ calendarId: deps.calendarId, sendUpdates: 'none', requestBody: {
              id: eventId, summary: desired.summary, description, location: desired.location,
              colorId: desired.colorId, start: { dateTime: startOf(session), timeZone: 'Asia/Singapore' },
              end: { dateTime: endOf(session), timeZone: 'Asia/Singapore' }, guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: false,
              extendedProperties: { private: { lmsClassOwner: owner } },
            } })).data;
          } catch (error) {
            // Includes an insert committed by Google with a lost response. Read the SAME ID.
            try { event = (await deps.events.get({ calendarId: deps.calendarId, eventId })).data; }
            catch { throw error; }
          }
          event = (await deps.events.get({ calendarId: deps.calendarId, eventId })).data;
          if (!event?.id || event.status === 'cancelled' || event.extendedProperties?.private?.lmsClassOwner !== owner || !identity(event, input) || !exactSchedule(event, session)) throw new Error('created_event_readback_mismatch');
          out.created++; createdHere=true; inventory.push(event);
        }
      } else out.kept++;
      if (!event?.id || !binding) throw new Error('missing_calendar_binding');
      if (inheritedBinding && !options.dryRun && exactSchedule(event, session)) await deps.save(session,binding);
      const update: calendar_v3.Schema$Event = {};
      const basicChanged = !!binding.owned && !!binding.snapshot && !snapshotMatches(event, desired);
      if (basicChanged && binding.snapshot && basicHash(binding.snapshot)!==basicHash(desired) && !input.canUpdateBasicFields) {
        out.reviews++; out.reasons.push('booking_cannot_change_shared_class'); continue;
      }
      // A previous conditional update may have committed before its reply was lost.
      // Exact desired readback repairs only the local snapshot, without another Google write.
      if (binding.owned && binding.snapshot && !basicChanged && basicHash(binding.snapshot) !== basicHash(desired) && !options.dryRun) {
        await deps.save(session,{...binding, snapshot:desired, scheduleHash:scheduleHash(session)});
      }
      if (basicChanged && snapshotMatches(event, binding.snapshot!)) {
        update.summary = desired.summary; update.location = desired.location; update.colorId = desired.colorId;
        update.start = { dateTime: desired.start, timeZone: 'Asia/Singapore' };
        update.end = { dateTime: desired.end, timeZone: 'Asia/Singapore' };
      } else if (basicChanged || !exactSchedule(event, session)) {
        // A registration cannot reschedule a pre-existing/manual event or overwrite independent edits.
        out.reviews++; out.reasons.push('mapped_schedule_changed'); continue;
      }
      if (event.attendeesOmitted && ((input.attendees || []).length || (input.removeAttendees || []).length)) {
        out.reviews++; out.reasons.push('incomplete_guest_inventory'); continue;
      }
      const current = event.attendees || [];
      const emails = new Set(current.map(a => a.email?.toLowerCase()));
      const missing = [...new Set((input.attendees || []).map(value => value.toLowerCase()))].filter(value => !emails.has(value));
      const remove = new Set((input.removeAttendees || []).map(value => value.toLowerCase()));
      const kept = current.filter(a => !remove.has(a.email?.toLowerCase() || '') || a.organizer || a.self);
      const removed = current.length - kept.length;
      if (missing.length || removed) update.attendees = [...kept, ...missing.map(value => ({ email: value, responseStatus: 'needsAction' }))];
      if ((missing.length || removed || update.start) && !options.dryRun) {
        if (!event.etag) throw new Error('missing_calendar_version');
        await deps.events.patch({ calendarId: deps.calendarId, eventId: event.id, sendUpdates: options.notify ? 'all' : 'none', requestBody: update }, { headers: { 'If-Match': event.etag } });
        const verified = (await deps.events.get({ calendarId: deps.calendarId, eventId: event.id })).data;
        if (verified.status === 'cancelled' || !missing.every(value => verified.attendees?.some(a => a.email?.toLowerCase() === value))
          || kept.some(a => !verified.attendees?.some(v=>v.email?.toLowerCase()===a.email?.toLowerCase() && v.responseStatus===a.responseStatus))
          || verified.attendees?.some(a=>remove.has(a.email?.toLowerCase() || '') && !a.organizer && !a.self)) throw new Error('attendee_readback_mismatch');
        if (update.start) {
          if (!snapshotMatches(verified, desired)) throw new Error('basic_event_readback_mismatch');
          await deps.save(session, { ...binding, scheduleHash: scheduleHash(session), snapshot: desired });
        }
        if (options.notify) out.notificationRequests++;
      }
      out.attendeesAdded += missing.length;
      out.attendeesRemoved += removed;
      out.addedEmails.push(...missing);
      if (missing.length || removed || update.start) out.updated++;
      else if (!createdHere) out.unchanged++;
      out.eventIds.push(event.id);
    } catch (error) {
      out.errors++; out.reasons.push(errorCode(error) === 412 ? 'calendar_event_changed' : 'calendar_write_requires_reconciliation');
    }
  }
  return out;
}
