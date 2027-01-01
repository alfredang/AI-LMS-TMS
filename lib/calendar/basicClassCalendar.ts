import { createHash } from 'node:crypto';
import type { calendar_v3 } from 'googleapis';
import { addCalendarMeetDescription, calendarCoursewareLoginUrl, enrichCalendarCourseDescription, pendingRunLabel, readCalendarCourseInfo, stampCalendarDescriptionUpdate } from './courseInfoDescription';
import { calendarCourseTitle, classTitleForMode } from './ssgCalendarSchedule';
import { ensureEventMeet, eventGoogleMeet } from './eventMeet';
import { findEventOnDate } from './eventMatch';

export interface BasicSession { key: string; date: string; endDate?: string; allDay?: boolean; startTime: string; endTime: string; mode: 'Physical' | 'Virtual' | 'Hybrid' | 'Unspecified'; venue: string }
export interface BasicCalendarClass {
  adminStatus?: string; movedDays?: Record<string,string>;
  key: string; courseCode: string; title: string; courseRunId?: string; mmsClassId?: string;
  /** Earlier codes of a renewed course. They count only on an event that names this very course run ID. */
  courseCodeAliases?: string[];
  lmsRunId?: string; sourceFingerprint?: string; existingEventId?: string; canUpdateBasicFields?: boolean;
  usesSsgSchedule?: boolean; sessions: BasicSession[]; attendees?: string[]; removeAttendees?: string[];
  tentativeBooking?: boolean; registrationFirst?: boolean; classStartDate?: string; warnings?: string[]; bookingDetails?: string;
}
export interface BasicSnapshot { start: string; end: string; summary: string; location: string; colorId: string }
export interface BasicBinding { eventId: string; owned: boolean; scheduleHash: string; snapshot?: BasicSnapshot; owner?: string; manuallyCancelled?: boolean; seriesId?: string; replacesEventId?: string }
export interface BasicCalendarDependencies {
  calendarId: string;
  events: Pick<import('./googleCalendarWriter').CalendarEvents, 'get' | 'list' | 'createEvent' | 'applyPatch'> & Partial<Pick<calendar_v3.Resource$Events, 'instances'>>;
  binding(session: BasicSession): Promise<BasicBinding | null>;
  save(session: BasicSession, binding: BasicBinding): Promise<void>;
  /** The TMS's own record of an event it made, whatever class or booking key it is filed under. */
  known?(eventId: string): Promise<BasicBinding | null>;
  /** Of these events, each naming only other course runs, the ids that belong to a separate live class. */
  separate?(events: { id: string; seriesId?: string; runs: string[] }[]): Promise<ReadonlySet<string>>;
}
export interface BasicCalendarResult {
  status: 'ok'; created: number; adopted: number; kept: number; updated: number; attendeesAdded: number;
  notificationRequests: number; errors: number; reviews: number; eventIds: string[]; reasons: string[]; addedEmails: string[]; attendeesRemoved: number; unchanged: number;
  warnings: string[];
  meetLink?: string;
  suppressedSessionKeys?: string[];
}
export interface BasicCalendarWriteOptions {
  notify?: boolean;
  dryRun?: boolean;
  restoring?: boolean;
  /** For manual booking changes, never adopt an event belonging to a numbered class. */
  bookingStatusSync?: boolean;
  missingDates?: ReadonlySet<string>;
}
export const emptyBasicResult = (): BasicCalendarResult => ({ status: 'ok', created: 0, adopted: 0, kept: 0, updated: 0,
  attendeesAdded: 0, notificationRequests: 0, errors: 0, reviews: 0, eventIds: [], reasons: [], addedEmails: [], attendeesRemoved: 0, unchanged:0, warnings:[] });
export const basicHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const email = (value: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && value.length <= 254;
const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const time = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const errorCode = (error: unknown) => Number((error as { code?: number; response?: { status?: number } })?.code || (error as { response?: { status?: number } })?.response?.status);
const sgt = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Singapore' }).replace(' ', 'T') : '';
const nextDay=(date:string)=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const startOf = (session: BasicSession) => session.allDay?session.date:`${session.date}T${session.startTime}:00+08:00`;
const endOf = (session: BasicSession) => session.allDay?nextDay(session.endDate || session.date):`${session.endDate || session.date}T${session.endTime}:00+08:00`;
const startField=(session:BasicSession)=>session.allDay?{date:startOf(session),dateTime:null,timeZone:null}:{dateTime:startOf(session),date:null,timeZone:'Asia/Singapore'};
const endField=(session:BasicSession)=>session.allDay?{date:endOf(session),dateTime:null,timeZone:null}:{dateTime:endOf(session),date:null,timeZone:'Asia/Singapore'};
const eventDate=(event:calendar_v3.Schema$Event)=>event.start?.date || sgt(event.start?.dateTime).slice(0,10);
const scheduleHash = (session: BasicSession) => basicHash([session.date,session.endDate,session.allDay, session.startTime, session.endTime, session.mode, session.venue]);
const protectedEvent = (event: calendar_v3.Schema$Event, owner: string) => (event.description || '').includes('<!-- TMS CLASS')
  || !!event.extendedProperties?.private?.lmsClassOwner && event.extendedProperties.private.lmsClassOwner !== owner;
function updateBookingRunLabel(event: calendar_v3.Schema$Event, input: BasicCalendarClass): string | undefined {
  const description = event.description || '';
  if (!input.courseCode.startsWith('TGS-') || event.extendedProperties?.private?.lmsBookingClassKey !== input.key
    || !pendingRunLabel.test(description)) return undefined;
  if (!input.courseRunId) {
    const pending = description.replace(pendingRunLabel, 'Course Run ID: Pending');
    return pending !== description ? pending : undefined;
  }
  const enriched = enrichCalendarCourseDescription(description, { courseRunId: input.courseRunId }, new Date());
  if (enriched.status !== 'updated') return undefined;
  if (!input.tentativeBooking) return enriched.description;
  return enriched.description.replace(/^Class ID:[ \t]*$/im, 'Class ID: ' + input.courseRunId)
    .replace(/^Schedule: booking details; pending staff verification\r?\n?/im, '');
}
function desiredSnapshot(input: BasicCalendarClass, session: BasicSession, index: number): BasicSnapshot {
  // Only Virtual has a delivery label; Physical and Hybrid keep the course/day wording.
  const day = input.sessions.length > 1 ? `Day ${index + 1} - ` : '';
  const virtual = session.mode === 'Virtual';
  return { start: startOf(session), end: endOf(session),
    summary: input.courseCode.startsWith('TGS-')
      ? classTitleForMode(`${day}WSQ - ${input.title}`, virtual)
      : `${day}${virtual ? '[VIRTUAL] ' : ''}${input.title}`,
    location: session.mode === 'Virtual' ? 'Virtual Classroom' : session.venue, colorId: session.mode === 'Virtual' ? '5' : /\bexternal\b/i.test(input.title) ? '8' : '9' };
}
const snapshotMatches = (event: calendar_v3.Schema$Event, snapshot: BasicSnapshot) => Date.parse(event.start?.dateTime || event.start?.date || '') === Date.parse(snapshot.start)
  && Date.parse(event.end?.dateTime || event.end?.date || '') === Date.parse(snapshot.end) && event.summary === snapshot.summary
  && (event.location || '') === snapshot.location && event.colorId === snapshot.colorId;
function identity(event: calendar_v3.Schema$Event, input: BasicCalendarClass): boolean {
  const info = readCalendarCourseInfo(event.description || '');
  if (info.courseRunId.some(id => id !== input.courseRunId) || info.mmsClassId.some(id => id !== input.mmsClassId)
    || info.courseCode.some(code => !classCode(code.toUpperCase(), input, info.courseRunId))) return false;
  return true;
}
/** The class's current code, or an earlier code of its renewed course on an event naming this course run ID. */
function classCode(code: string, input: BasicCalendarClass, runs: string[]) {
  return code === input.courseCode.toUpperCase()
    || !!input.courseRunId && runs.includes(input.courseRunId) && !!input.courseCodeAliases?.includes(code);
}
function exactSchedule(event: calendar_v3.Schema$Event, session: BasicSession) {
  return session.allDay?event.start?.date===session.date && event.end?.date===nextDay(session.endDate || session.date)
    :sgt(event.start?.dateTime) === `${session.date}T${session.startTime}:00` && sgt(event.end?.dateTime) === `${session.endDate || session.date}T${session.endTime}:00`;
}
function startsInSsgBand(event: calendar_v3.Schema$Event, session: BasicSession) {
  if (event.start?.date) return true; // A provisional all-day event can acquire its verified hours.
  const start = sgt(event.start?.dateTime).slice(11);
  if (!start) return false;
  if (session.startTime < '12:00') return start < '12:00:00';
  if (session.startTime > '17:00') return start > '17:00:00';
  return start === `${session.startTime}:00`;
}
function matchesSsgRunOrBand(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession) {
  return readCalendarCourseInfo(event.description || '').courseRunId.includes(input.courseRunId || '')
    || startsInSsgBand(event, session);
}
function legacyCodes(event: calendar_v3.Schema$Event) {
  return (event.description || '').replace(/<br\b[^>]*>|<\/(?:p|div)>/gi,'\n').replace(/<[^>]*>/g,'').split(/\r?\n/)
    .map(line=>line.trim().toUpperCase()).filter(line=>/^(?:TGS-[A-Z0-9-]+|C[A-Z0-9-]+|P\d+|TPG-[A-Z0-9-]+|K\d+)$/.test(line));
}
function registrationEvent(event:calendar_v3.Schema$Event,input:BasicCalendarClass,session:BasicSession,seriesStarts:Map<string,string>,mapped=false) {
  if(event.status==='cancelled' || eventDate(event)!==session.date)return false;
  if (input.courseRunId && !identity(event, input)) return false;
  const fields=readCalendarCourseInfo(event.description || '');
  const codes=[...fields.courseCode.map(code=>code.toUpperCase()),...legacyCodes(event)];
  if(!codes.includes(input.courseCode.toUpperCase()))return false;
  const title=calendarCourseTitle(input.title);
  if(!fields.title.some(value=>calendarCourseTitle(value)===title) && calendarCourseTitle(event.summary || '')!==title)return false;
  if(mapped || event.extendedProperties?.private?.lmsBookingClassKey===input.key)return true;
  if(input.courseRunId && fields.courseRunId.includes(input.courseRunId))return true;
  if (!input.tentativeBooking && input.usesSsgSchedule && !startsInSsgBand(event, session)) return false;
  const first=event.extendedProperties?.private?.lmsClassStartDate
    || (event.recurringEventId?seriesStarts.get(event.recurringEventId):eventDate(event));
  return first===(input.classStartDate || input.sessions[0].date);
}
/** Booking cancellation must not follow a repurposed event or cancel a numbered run. */
export function matchesUnnumberedBooking(event: calendar_v3.Schema$Event, input: BasicCalendarClass) {
  const fields = readCalendarCourseInfo((event.description || '') + '\n' + (event.location || ''));
  const properties = event.extendedProperties?.private;
  return !event.recurringEventId && !event.recurrence?.length && !fields.courseRunId.length && !fields.mmsClassId.length &&
    !fields.courseCode.some(code => code.toUpperCase() !== input.courseCode) &&
    (!properties?.lmsBookingClassKey || properties.lmsBookingClassKey === input.key) &&
    (!properties?.lmsClassStartDate || properties.lmsClassStartDate === input.classStartDate) &&
    registrationEvent({ ...event, status: 'confirmed' }, input, input.sessions[0], new Map());
}
function ssgClassEvent(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession,
  seriesStarts: Map<string,string>, mapped = false): boolean {
  if (!input.usesSsgSchedule || !input.canUpdateBasicFields || !input.courseRunId || !/^TGS-\d+$/.test(input.courseCode)
    || event.status === 'cancelled' || eventDate(event) !== session.date || !identity(event,input)) return false;
  const fields = readCalendarCourseInfo(event.description || '');
  const codes = [...fields.courseCode.map(code=>code.toUpperCase()), ...legacyCodes(event)];
  if (!codes.length || codes.some(code=>!classCode(code, input, fields.courseRunId))) return false;
  const title = calendarCourseTitle(input.title);
  if (fields.title.some(value=>calendarCourseTitle(value)!==title)
    || !fields.title.length && calendarCourseTitle(event.summary || '')!==title) return false;
  // Exact native mappings / run labels establish the class start date. Otherwise
  // inspect the actual series parent, not the first occurrence in this date window.
  return mapped || fields.courseRunId.includes(input.courseRunId)
    || (event.recurringEventId ? seriesStarts.get(event.recurringEventId) : session.date) === input.sessions[0].date;
}
function candidate(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession, seriesStarts: Map<string,string>) {
  if(input.registrationFirst)return registrationEvent(event,input,session,seriesStarts);
  if (input.usesSsgSchedule) return matchesSsgRunOrBand(event, input, session) && ssgClassEvent(event,input,session,seriesStarts);
  if (event.status === 'cancelled' || !exactSchedule(event, session) || !identity(event, input)) return false;
  const fields = readCalendarCourseInfo(event.description || '');
  return !!(input.courseRunId && fields.courseRunId.includes(input.courseRunId)
    || input.mmsClassId && fields.mmsClassId.includes(input.mmsClassId)
    || fields.courseCode.some(code=>code.toUpperCase()===input.courseCode) || legacyCodes(event).includes(input.courseCode));
}
function unresolvedNearbyClass(event: calendar_v3.Schema$Event, input: BasicCalendarClass, session: BasicSession) {
  if (event.status==='cancelled' || eventDate(event)!==session.date) return false;
  const fields=readCalendarCourseInfo(event.description || '');
  // A verified different funded run is a separate class; an unlabelled legacy
  // event with the same code/title may instead have a corrected schedule.
  if (input.courseRunId && fields.courseRunId.length && fields.courseRunId.every(id=>id!==input.courseRunId)
    && !(input.usesSsgSchedule && (fields.title.some(title=>calendarCourseTitle(title)===calendarCourseTitle(input.title))
      || calendarCourseTitle(event.summary || '')===calendarCourseTitle(input.title)))) return false;
  const codes=[...fields.courseCode.map(code=>code.toUpperCase()),...legacyCodes(event)];
  const sameIdentity=fields.courseRunId.includes(input.courseRunId || '') || fields.mmsClassId.includes(input.mmsClassId || '');
  if (codes.length && codes.every(code=>code!==input.courseCode) && !sameIdentity) return false;
  const words=(value:string)=>value.toLowerCase().replace(/\b(?:day\s+\d+|wsq|virtual|hybrid|external)\b/g,'').replace(/[^a-z0-9]+/g,'');
  return codes.includes(input.courseCode) || sameIdentity
    || !!event.summary && words(event.summary)===words(input.title);
}
export function validateBasicClass(input: BasicCalendarClass): void {
  if (!input.key || input.key.length > 200 || !input.title?.trim() || input.title.length > 500
    || !/^(?:TGS-[A-Z0-9-]+|C[A-Z0-9-]+|P\d+|TPG-[A-Z0-9-]+|K\d+)$/.test(input.courseCode) || !input.sessions.length || input.sessions.length > 120) throw new Error('invalid_basic_class');
  const keys = new Set<string>();
  for (const session of input.sessions) {
    if (!session.key || keys.has(session.key) || !validDay(session.date) || session.endDate && (!validDay(session.endDate) || session.endDate<session.date)
      || !session.allDay && (!time(session.startTime) || !time(session.endTime) || (!session.endDate || session.endDate===session.date) && session.endTime<=session.startTime)
      || !['Physical', 'Virtual', 'Hybrid','Unspecified'].includes(session.mode) || session.venue.length > 2000) throw new Error('invalid_basic_session');
    keys.add(session.key);
  }
  if (input.courseRunId && !/^\d+$/.test(input.courseRunId) || input.mmsClassId && !/^(?:C|[A-Z]{2})\d{6,}$/.test(input.mmsClassId)) throw new Error('invalid_basic_class_identity');
  if ((input.attendees || []).length > 1000 || (input.attendees || []).some(value => !email(value))) throw new Error('invalid_basic_attendee');
  if ((input.removeAttendees || []).some(value => !email(value))) throw new Error('invalid_basic_attendee');
}

/** Use the parent for shared details and the occurrences for SSG hours and roster exceptions. */
async function writeFundedSeries(input: BasicCalendarClass, deps: BasicCalendarDependencies,
  inventory: calendar_v3.Schema$Event[], starts: Map<string, string>, out: BasicCalendarResult, options: BasicCalendarWriteOptions,
  separate: ReadonlySet<string>) {
  const { dryRun, restoring, missingDates } = options;
  if (input.movedDays || !input.usesSsgSchedule || !input.courseRunId || input.sessions.length < 2 || !deps.events.instances) return false;
  const [first, ...later] = input.sessions;
  const { calendarId, events } = deps;
  const bindings = await Promise.all(input.sessions.map(session => deps.binding(session)));
  const firstBinding = bindings[0];
  const owner = basicHash([calendarId, input.key]);
  const ids = new Set(bindings.map(binding => binding?.eventId).filter(Boolean));
  const matching = inventory.filter(event => ids.has(event.id!) || input.sessions.some(session =>
    (input.tentativeBooking || matchesSsgRunOrBand(event, input, session)) && ssgClassEvent(event, input, session, starts)));
  const firstMatch = matching.find(event => event.id === firstBinding?.eventId) || matching.find(event => eventDate(event) === first.date);
  const parentId = firstBinding?.seriesId || firstMatch?.recurringEventId || firstBinding?.eventId || firstMatch?.id
    || basicHash(['class-event', calendarId, input.key, first.key]);

  // Keep independently edited legacy day events available for a reviewed consolidation.
  if (matching.some(event => event.id !== parentId && event.recurringEventId !== parentId)
    || bindings.slice(1).some(binding => binding && binding.seriesId !== parentId && !matching.some(event => event.id === binding.eventId && event.recurringEventId === parentId))) {
    out.warnings.push('legacy_class_events_require_consolidation');
    return false;
  }
  const get = async (eventId: string) => (await events.get({ calendarId, eventId })).data;
  let parent = await get(parentId).catch(error => {
    if (errorCode(error) === 404 || ((restoring || missingDates) && errorCode(error) === 410)) return undefined;
    throw error;
  });
  if (missingDates && parent) return false;
  if (!parent && firstBinding && (restoring || (missingDates && (firstBinding.seriesId || firstBinding.eventId.includes('_'))))) return false;
  if (parent && (parent.status === 'cancelled' || !identity(parent, input) || protectedEvent(parent, firstBinding?.owner || owner))) return false;
  if (!parent && (input.removeAttendees?.length || inventory.some(event => !separate.has(event.id || '') && unresolvedNearbyClass(event, input, first)))) return false;

  const recurrence = ['RDATE:' + later.map(session => new Date(startOf(session)).toISOString().replace(/[-:]|\.000/g, '')).join(',')];
  const readInstances = async () => {
    const page = (await events.instances!({ calendarId, eventId: parentId, maxResults: 250, showDeleted: true })).data;
    if (page.nextPageToken) throw new Error('series_inventory_incomplete');
    return page.items || [];
  };
  const dateOfOccurrence = (event: calendar_v3.Schema$Event) => sgt((input.adminStatus && event.start?.dateTime) || event.originalStartTime?.dateTime || event.start?.dateTime).slice(0, 10);
  let sameDates = false;
  let priorInstances: calendar_v3.Schema$Event[] = [];
  if (parent?.recurrence?.length) {
    priorInstances = await readInstances();
    const expected = new Set(input.sessions.map(session => session.date));
    // Replacing recurrence could erase operator overrides. Retain existing recurrence
    // when it covers these dates, and route an extra or cancelled day for review.
    if (input.adminStatus && bindings.every(b => b?.seriesId === parentId) &&
        priorInstances.some(event => !expected.has(dateOfOccurrence(event)) || event.status === 'cancelled')) {
      // Only change mapped occurrences. A removed day is handled separately
      // without rewriting the parent recurrence or its other exceptions.
      return false;
    }
    if (priorInstances.some(event => !expected.has(dateOfOccurrence(event)) || event.status === 'cancelled')) {
      out.reviews++; out.reasons.push('series_dates_require_review');
      return true;
    }
    sameDates = new Set(priorInstances.map(dateOfOccurrence)).size === expected.size;
  }
  const snapshot = desiredSnapshot(input, first, 0);
  const attendeesFor = (event: calendar_v3.Schema$Event) => {
    if (event.attendeesOmitted) throw new Error('incomplete_guest_inventory');
    const guests = event.attendees || [];
    const removed = new Set(input.removeAttendees || []);
    const wanted = guests.filter(guest => guest.organizer || guest.self || !removed.has(guest.email?.toLowerCase() || ''));
    const have = new Set(wanted.map(guest => guest.email?.toLowerCase()));
    const added = [...new Set(input.attendees || [])].filter(email => !have.has(email));
    return { added, removed: guests.length - wanted.length, attendees: [...wanted, ...added.map(email => ({ email, responseStatus: 'needsAction' }))] };
  };
  const patch = async (event: calendar_v3.Schema$Event, update: calendar_v3.Schema$Event, conferenceDataVersion?: number) => {
    if (!event.id || !event.etag) throw new Error('missing_calendar_version');
    return (await events.applyPatch({ calendarId, eventId: event.id, conferenceDataVersion, sendUpdates: 'none', requestBody: update }, { headers: { 'If-Match': event.etag } })).data;
  };
  if (dryRun) {
    if (!parent) { out.created++; return true; }
    out.kept++;
    if (!sameDates || !exactSchedule(parent, first)) out.updated++;
    for (const instance of priorInstances) {
      const session = input.sessions.find(day => day.date === dateOfOccurrence(instance));
      if (!session || !instance.id) continue;
      const guests = attendeesFor(instance);
      out.attendeesAdded += guests.added.length;
      out.attendeesRemoved += guests.removed;
      if (!exactSchedule(instance, session) || guests.added.length || guests.removed) out.updated++;
      out.eventIds.push(instance.id);
    }
    return true;
  }
  const created = !parent;
  if (!parent) {
    await deps.save(first, { eventId: parentId, owned: true, scheduleHash: scheduleHash(first), snapshot });
    const courseware = calendarCoursewareLoginUrl(process.env.NEXT_PUBLIC_BASE_URL, 'tms');
    const description = [`Course Title: ${input.title}`, `Course Code: ${input.courseCode}`, `Course Run ID: ${input.courseRunId}`,
      ...(courseware ? [`\nCourseware/LMS: ${courseware}`] : [])].join('\n');
    try {
      await events.createEvent({ calendarId, sendUpdates: 'none', requestBody: { id: parentId, summary: snapshot.summary,
        description: stampCalendarDescriptionUpdate(description), location: snapshot.location, colorId: snapshot.colorId,
        start: startField(first), end: endField(first), recurrence, guestsCanSeeOtherGuests: false, guestsCanInviteOthers: false,
        ...(missingDates ? { attendees: (input.attendees || []).map(email => ({ email })) } : {}),
        extendedProperties: { private: { ...(input.adminStatus ? { tmsAdminStatus: input.adminStatus } : {}), lmsClassOwner: owner } } } });
    } catch (error) {
      parent = await get(parentId).catch(() => { throw error; });
      if (missingDates && (parent.status === 'cancelled' || !exactSchedule(parent, first) ||
          JSON.stringify(parent.recurrence) !== JSON.stringify(recurrence))) throw new Error('created_event_readback_mismatch');
    }
    parent ||= await get(parentId);
    if (parent.id !== parentId || parent.extendedProperties?.private?.lmsClassOwner !== owner || !identity(parent, input)) throw new Error('created_event_readback_mismatch');
  }
  const parentGuests = attendeesFor(parent);
  if (missingDates) {
    out.attendeesAdded += parent.attendees?.filter(guest => input.attendees?.includes(guest.email?.toLowerCase() || '')).length || 0;
  }
  const parentUpdate: calendar_v3.Schema$Event = {};
  if (input.adminStatus && parent.extendedProperties?.private?.tmsAdminStatus !== input.adminStatus)
    parentUpdate.extendedProperties = { private: { ...parent.extendedProperties?.private, tmsAdminStatus: input.adminStatus } };
  if (input.adminStatus && firstBinding?.owned && firstBinding.snapshot) {
    if (parent.summary === firstBinding.snapshot.summary) parentUpdate.summary = snapshot.summary;
    if ((parent.location || '') === firstBinding.snapshot.location && firstBinding.snapshot.location !== snapshot.location)
      parentUpdate.location = snapshot.location;
    if (parentUpdate.summary === parent.summary) delete parentUpdate.summary;
  }
  const parentDescription = updateBookingRunLabel(parent, input);
  if (parentDescription) parentUpdate.description = parentDescription;
  // Moving the start of a series rebuilds its days on Google and loses the ones set one by one. When its
  // own first day is already at the class's day and time there is nothing to move.
  const firstDayRight = sameDates && priorInstances.some(event => event.status !== 'cancelled' && exactSchedule(event, first));
  if (!firstDayRight && !exactSchedule(parent, first)) { parentUpdate.start = startField(first); parentUpdate.end = endField(first); }
  if (!created && !sameDates && JSON.stringify(parent.recurrence) !== JSON.stringify(recurrence)) parentUpdate.recurrence = recurrence;
  if (parentGuests.added.length || parentGuests.removed) parentUpdate.attendees = parentGuests.attendees;
  if (Object.keys(parentUpdate).length) parent = await patch(parent, parentUpdate);
  out.attendeesAdded += parentGuests.added.length; out.attendeesRemoved += parentGuests.removed;
  out.addedEmails.push(...parentGuests.added);
  if (created) out.created++; else out.kept++;
  // An older series carries the class's room on each day, not on the series itself. Learners hold that
  // link, so it stays the class's room: never ask for a second one.
  const dayRoom = eventGoogleMeet(parent) ? undefined : priorInstances
    .filter(event => event.status !== 'cancelled' && eventGoogleMeet(event) && event.conferenceData?.entryPoints?.length)
    .sort((a, b) => dateOfOccurrence(a).localeCompare(dateOfOccurrence(b)))[0];
  let meetLink = dayRoom && eventGoogleMeet(dayRoom) || undefined;
  if (!dayRoom) try {
    const meet = await ensureEventMeet(parent, { calendarId, get,
      request: async (_id, _etag, requestId) => { await patch(parent!, { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }, 1); } });
    parent = meet.event;
    meetLink = meet.link;
    if (meetLink) {
      const description = addCalendarMeetDescription(parent.description || '', meetLink);
      if (description !== parent.description) parent = await patch(parent, { description });
    } else out.warnings.push(`series_meet_${meet.status}`);
  } catch { out.warnings.push('series_meet_retry'); }

  if (input.tentativeBooking && meetLink) out.meetLink = meetLink;
  const occurrences = await readInstances();
  const conference = (dayRoom || parent).conferenceData;
  for (const [index, session] of input.sessions.entries()) {
    const matches = occurrences.filter(event => event.status !== 'cancelled' && dateOfOccurrence(event) === session.date);
    if (matches.length !== 1 || !matches[0].id) throw new Error('series_occurrence_requires_review');
    let occurrence = matches[0];
    const update: calendar_v3.Schema$Event = {};
    if (!exactSchedule(occurrence, session)) { update.start = startField(session); update.end = endField(session); }
    // Keep independently edited titles. The inherited title is the only one that needs a day number.
    if (index && occurrence.summary === parent.summary) update.summary = desiredSnapshot(input, session, index).summary;
    const old = bindings[index]?.snapshot;
    if (input.adminStatus && old && bindings[index]?.owned) {
      const wanted = desiredSnapshot(input,session,index);
      if (occurrence.summary === old.summary && old.summary !== wanted.summary) update.summary = wanted.summary;
      if ((occurrence.location || '') === old.location && old.location !== wanted.location) update.location = wanted.location;
    }
    const guests = attendeesFor(occurrence);
    if (guests.added.length || guests.removed) update.attendees = guests.attendees;
    const occurrenceMeet = eventGoogleMeet(occurrence);
    if (meetLink && occurrenceMeet !== meetLink && conference?.entryPoints?.length) update.conferenceData = conference;
    if (Object.keys(update).length) { occurrence = await patch(occurrence, update, update.conferenceData ? 1 : undefined); out.updated++; }
    const verifiedGuests = attendeesFor(occurrence);
    if (!occurrence.id || !exactSchedule(occurrence, session) || verifiedGuests.added.length || verifiedGuests.removed) throw new Error('series_occurrence_readback_mismatch');
    if (meetLink && eventGoogleMeet(occurrence) !== meetLink) out.warnings.push('series_meet_unverified');
    await deps.save(session, { eventId: occurrence.id, seriesId: parentId, replacesEventId: bindings[index]?.eventId || (index === 0 && created ? parentId : undefined),
      owned: parent.extendedProperties?.private?.lmsClassOwner === owner, scheduleHash: scheduleHash(session), snapshot: desiredSnapshot(input, session, index) });
    out.eventIds.push(occurrence.id);
    out.attendeesAdded += guests.added.length; out.attendeesRemoved += guests.removed; out.addedEmails.push(...guests.added);
  }
  return true;
}

/** One basic event writer for MMS, native LMS and DA/CA callers. Enrichment is a separate caller step.
 * The caller serializes all operations for input.key. Google writes use conditional versions/readback.
 * A deterministic reserved event ID survives a lost insert response without creating another event.
 */
export async function ensureBasicClassCalendar(input: BasicCalendarClass, deps: BasicCalendarDependencies,
  options: BasicCalendarWriteOptions = {}): Promise<BasicCalendarResult> {
  validateBasicClass(input);
  const out = emptyBasicResult();out.warnings=[...(input.warnings || [])];
  const { missingDates } = options;
  if (missingDates && !input.sessions.some(session => missingDates.has(session.date))) return out;
  const dates = input.sessions.map(s => s.date).sort();
  const inventory: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  const pages = new Set<string>();
  do {
    const page = await deps.events.list({ calendarId: deps.calendarId, timeMin: dates[0] + 'T00:00:00+08:00',
      timeMax: new Date(Date.parse(input.sessions.map(s=>s.endDate || s.date).sort().at(-1)! + 'T00:00:00+08:00') + 86400000).toISOString(), singleEvents: true, maxResults: 2500, pageToken });
    inventory.push(...(page.data.items || []));
    pageToken = page.data.nextPageToken || undefined;
    if (pageToken && (pages.has(pageToken) || pages.size >= 100)) throw new Error('incomplete_calendar_inventory');
    if (pageToken) pages.add(pageToken);
  } while (pageToken);
  const seriesStarts = new Map<string,string>();
  if (input.usesSsgSchedule || input.registrationFirst) for (const event of inventory) {
    if (!event.recurringEventId || seriesStarts.has(event.recurringEventId)
      || !input.sessions.some(session=>input.registrationFirst?registrationEvent(event,input,session,seriesStarts,true):ssgClassEvent(event,input,session,seriesStarts,true))) continue;
    try {
      const parent = (await deps.events.get({calendarId:deps.calendarId,eventId:event.recurringEventId})).data;
      seriesStarts.set(event.recurringEventId,eventDate(parent));
    }catch(error){if(!input.registrationFirst)throw error;out.warnings.push('series_start_unavailable');}
  }
  // An event of another course run is not this class under an older schedule when that run is a live
  // class of its own: it starts on another date, or the TMS links the event to it.
  const others = input.courseRunId && deps.separate ? inventory.flatMap(event => {
    const runs = readCalendarCourseInfo(event.description || '').courseRunId;
    return event.id && event.status !== 'cancelled' && runs.length && !runs.includes(input.courseRunId!)
      ? [{ id: event.id, seriesId: event.recurringEventId || undefined, runs }] : [];
  }) : [];
  const separate: ReadonlySet<string> = others.length ? await deps.separate!(others) : new Set<string>();
  const alreadyMatched = new Map<string, calendar_v3.Schema$Event>();
  const activeEvents = missingDates ? inventory.filter(event => event.status !== 'cancelled') : [];
  if (missingDates) {
    for (const session of input.sessions) {
      if (!missingDates.has(session.date)) continue;
      const match = findEventOnDate(activeEvents, { courseRunId: input.courseRunId || '', courseTitle: input.title, dateIso: session.date });
      if (match?.id) alreadyMatched.set(session.date, match);
    }
  }
  if ((!missingDates || !alreadyMatched.size && input.sessions.every(session => missingDates.has(session.date))) &&
      await writeFundedSeries(input, deps, inventory, seriesStarts, out, options, separate)) return out;
  const existingMeetEvent = activeEvents.find(event =>
    identity(event, input) && readCalendarCourseInfo(event.description || '').courseRunId.includes(input.courseRunId || '') &&
    !!eventGoogleMeet(event));
  const existingMeet = existingMeetEvent && eventGoogleMeet(existingMeetEvent);
  const existingConference = existingMeetEvent?.conferenceData?.conferenceSolution && existingMeetEvent.conferenceData.entryPoints?.length
    ? existingMeetEvent.conferenceData : undefined;
  const owner = basicHash([deps.calendarId, input.key]);
  const pendingSsgSchedule = input.warnings?.includes('ssg_schedule_pending');
  for (const [index, session] of input.sessions.entries()) {
    if (missingDates && !missingDates.has(session.date)) continue;
    const matched = alreadyMatched.get(session.date);
    if (matched?.id) { out.kept++; out.eventIds.push(matched.id); continue; }
    try {
      let createdHere = false;
      const desired = desiredSnapshot(input, session, index);
      let binding = await deps.binding(session);
      if (binding?.manuallyCancelled) {
        (out.suppressedSessionKeys ||= []).push(session.key);
        continue;
      }
      const inheritedBinding = !binding && !!input.existingEventId && input.sessions.length === 1;
      if (inheritedBinding) binding = { eventId: input.existingEventId!, owned: false, scheduleHash: '' };
      let event: calendar_v3.Schema$Event | undefined;
      let displacedEventId:string | undefined;
      if (binding) {
        try { event = (await deps.events.get({ calendarId: deps.calendarId, eventId: binding.eventId })).data; }
        catch (error) {
          const code = errorCode(error);
          const vanished = (options.restoring && [404, 410].includes(code)) ||
            (missingDates && (code === 410 || (code === 404 && (binding.seriesId || binding.eventId.includes('_')))));
          if (vanished) {
            displacedEventId = binding.eventId;
            binding = null;
          } else if (code !== 404) throw error;
        }
        if (missingDates && event?.id && event.status !== 'cancelled') {
          if (identity(event, input) && eventDate(event) === session.date) {
            out.kept++;
            out.eventIds.push(event.id);
          } else {
            out.reviews++;
            out.reasons.push('mapped_schedule_changed');
          }
          continue;
        }
        if (options.bookingStatusSync && event && !(event.status === 'cancelled' && (!event.start || !event.end)) &&
            (!matchesUnnumberedBooking(event, input) || event.status === 'cancelled')) {
          out.reviews++; out.reasons.push('booking_event_requires_review'); continue;
        }
        if(input.registrationFirst && event && !registrationEvent(event,input,session,seriesStarts,true)) {
          out.warnings.push('mapped_identity_for_human_review');displacedEventId=event.id || undefined;event=undefined;binding=null;
        } else {
          if (event?.status === 'cancelled') {
            // The class is live in the TMS and has someone to add, so it gets a new event: Google Calendar
            // follows the TMS (one way). An event staff cancelled in the TMS is manuallyCancelled, above.
            const expired = (options.restoring || missingDates) && (!event.start || !event.end);
            if (!input.lmsRunId || input.registrationFirst || (!expired && !input.attendees?.length)) { out.reviews++; out.reasons.push('mapped_event_cancelled'); continue; }
            displacedEventId = event.id || binding!.eventId; event = undefined; binding = null;
          }
          if (event && binding && protectedEvent(event,binding.owner || owner) && !input.registrationFirst) { out.reviews++; out.reasons.push('other_calendar_writer_owns_event'); continue; }
          if (event && !identity(event, input) && !input.registrationFirst) { out.reviews++; out.reasons.push('mapped_identity_conflict'); continue; }
          if (event && binding?.owned && event.extendedProperties?.private?.lmsClassOwner !== (binding.owner || owner) && !input.registrationFirst) { out.reviews++; out.reasons.push('mapped_owner_conflict'); continue; }
        }
      }
      if (!event) {
        const replaces = displacedEventId && (!input.registrationFirst || options.restoring) ? { replacesEventId: displacedEventId } : {};
        const matches = inventory.filter(item => candidate(item, input, session, seriesStarts))
          .sort((a,b)=>(a.created || '').localeCompare(b.created || '') || (a.id || '').localeCompare(b.id || ''));
        if (options.bookingStatusSync && (matches.length > 1 || matches.some(match => !matchesUnnumberedBooking(match, input)))) {
          out.reviews++; out.reasons.push('booking_event_requires_review'); continue;
        }
        if (matches.length > 1) {
          if(!input.registrationFirst){out.reviews++; out.reasons.push('multiple_calendar_matches'); continue;}
          out.warnings.push('duplicate_events_for_human_review');
        }
        if (matches.length) {
          if (missingDates && matches[0].id) {
            out.kept++;
            out.eventIds.push(matches[0].id);
            continue;
          }
          // The TMS made this event for the booking that became this run (its key changes with the course
          // title), and it names this course run ID: it is the class's own event.
          const known = !input.registrationFirst && input.courseRunId
            && readCalendarCourseInfo(matches[0].description || '').courseRunId.includes(input.courseRunId)
            ? await deps.known?.(matches[0].id!) : null;
          if (known?.manuallyCancelled) { (out.suppressedSessionKeys ||= []).push(session.key); continue; }
          if (protectedEvent(matches[0],known?.owner || owner) && !input.registrationFirst) { out.reviews++; out.reasons.push('other_calendar_writer_owns_event'); continue; }
          event = matches[0]; binding = { ...(known || { owned: false }), eventId: event.id!, scheduleHash: scheduleHash(session), ...replaces };
          if (!options.dryRun) await deps.save(session, binding);
          out.adopted++;
        } else {
          if (inventory.some(item=>!separate.has(item.id || '') && unresolvedNearbyClass(item,input,session))) {
            if(!input.registrationFirst){out.reviews++; out.reasons.push('existing_class_schedule_or_identity_requires_review'); continue;}
            out.warnings.push('nearby_event_identity_for_human_review');
          }
          if (!input.adminStatus && input.removeAttendees?.length) { out.reviews++; out.reasons.push('withdrawal_event_not_found'); continue; }
          const identityParts=['class-event', deps.calendarId, input.key, session.key];
          // A human may have repurposed the previously reserved event. Keep it
          // for rectification and reserve a different stable ID for this class.
          const eventId = binding?.eventId || basicHash(displacedEventId?[...identityParts,'replacement',displacedEventId]:identityParts);
          binding = { eventId, owned: true, scheduleHash: scheduleHash(session), snapshot: desired, ...replaces };
          if (options.dryRun) { out.created++; continue; }
          // Persist reservation BEFORE Google. A failed response never loses the intended ID.
          await deps.save(session, binding);
          const courseDescription = `Course Title: ${input.title}\nCourse Code: ${input.courseCode}`;
          const mmsClassIdLine = input.mmsClassId ? `\nMMS Class ID: ${input.mmsClassId}` : '';
          let description: string;
          if (input.registrationFirst && /^C\d+$/.test(input.courseCode)) {
            // Booking details stay on the receipt. Keep any joining link shown to the guest.
            const meetingLine = input.bookingDetails?.match(/^Booking meeting link: https:\/\/\S+$/m)?.[0];
            description = courseDescription + mmsClassIdLine + (meetingLine ? `\n${meetingLine}` : '');
          } else {
            description = courseDescription
              + (input.courseRunId ? `\nCourse Run ID: ${input.courseRunId}` : input.registrationFirst
                ? input.courseCode.startsWith('TGS-') ? '\nCourse Run ID: Pending' : '\nCourse Run ID:' : '')
              + mmsClassIdLine
              + (input.registrationFirst ? `\nClass ID: ${input.courseRunId || input.mmsClassId || ''}` : '')
              + (input.bookingDetails ? `\n${input.bookingDetails}` : '')
              + (input.registrationFirst && !input.usesSsgSchedule ? '\nSchedule: booking details; pending staff verification' : '');
          }
          try {
            if (existingMeet) description = addCalendarMeetDescription(description, existingMeet);
            event = (await deps.events.createEvent({ calendarId: deps.calendarId, sendUpdates: 'none',
              ...(existingConference ? { conferenceDataVersion: 1 } : {}), requestBody: {
              id: eventId, summary: desired.summary, description: pendingSsgSchedule ? stampCalendarDescriptionUpdate(description) : description, location: desired.location,
              colorId: desired.colorId, start:startField(session),end:endField(session), guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: false,
              ...(missingDates ? { attendees: (input.attendees || []).map(email => ({ email })), conferenceData: existingConference } : {}),
              extendedProperties: { private: { ...(input.adminStatus ? { tmsAdminStatus: input.adminStatus } : {}), lmsClassOwner: owner,...(input.registrationFirst?{lmsBookingClassKey:input.key,lmsClassStartDate:input.classStartDate || input.sessions[0].date}:{}) } },
            } })).data;
          } catch (error) {
            // Includes an insert committed by Google with a lost response. Read the SAME ID.
            try { event = (await deps.events.get({ calendarId: deps.calendarId, eventId })).data; }
            catch { throw error; }
          }
          event = (await deps.events.get({ calendarId: deps.calendarId, eventId })).data;
          if (!event?.id || event.status === 'cancelled' || event.extendedProperties?.private?.lmsClassOwner !== owner || !identity(event, input) || !exactSchedule(event, session)) throw new Error('created_event_readback_mismatch');
          if (missingDates) {
            const acceptedEmails = new Set(event.attendees?.map(guest => guest.email?.toLowerCase()));
            out.attendeesAdded += (input.attendees || []).filter(email => acceptedEmails.has(email)).length;
          }
          out.created++; createdHere=true; inventory.push(event);
        }
      } else out.kept++;
      if (!event?.id || !binding) throw new Error('missing_calendar_binding');
      const eventId = event.id;
      if(input.registrationFirst) {
        if(inventory.some(other=>other.id!==event!.id && candidate(other,input,session,seriesStarts)))out.warnings.push('duplicate_events_for_human_review');
        if(!options.dryRun)await deps.save(session,binding);
      }
      if ((inheritedBinding || input.adminStatus && input.lmsRunId && binding.owned) && !options.dryRun && exactSchedule(event, session)) await deps.save(session,binding);
      const update: calendar_v3.Schema$Event = {};
      let aligned: BasicSnapshot | undefined;
      if(input.registrationFirst && (event.summary!==desired.summary || (event.location || '')!==desired.location))out.warnings.push('event_delivery_or_venue_for_human_review');
      if (input.adminStatus && event.extendedProperties?.private?.tmsAdminStatus !== input.adminStatus)
        update.extendedProperties = { private: { ...event.extendedProperties?.private, tmsAdminStatus: input.adminStatus } };
      const preserveBasic=input.registrationFirst && (protectedEvent(event,binding.owner || owner) || !identity(event,input));
      if(preserveBasic)out.warnings.push('existing_event_details_for_human_review');
      const description = !preserveBasic ? updateBookingRunLabel(event, input) : undefined;
      if (description) update.description = description;
      const correctSsgTime = !(input.adminStatus && binding.owned && binding.snapshot && snapshotMatches(event,binding.snapshot)) && !preserveBasic && !exactSchedule(event,session) && ssgClassEvent(event,input,session,seriesStarts,true);
      const basicChanged = !input.registrationFirst && !correctSsgTime && !!binding.owned && !!binding.snapshot && !snapshotMatches(event, desired);
      // The class's day is the TMS's to decide (Google Calendar is one way): an event the TMS made for this
      // course run, dragged to another day on Google, goes back to the class day.
      const movedByHand = basicChanged && !!input.adminStatus && !!input.courseRunId && !event.recurringEventId
        && eventDate(event) !== session.date && sgt(binding.snapshot!.start).slice(0, 10) === session.date
        && readCalendarCourseInfo(event.description || '').courseRunId.includes(input.courseRunId);
      if (basicChanged && binding.snapshot && basicHash(binding.snapshot)!==basicHash(desired) && !input.canUpdateBasicFields) {
        out.reviews++; out.reasons.push('booking_cannot_change_shared_class'); continue;
      }
      // A previous conditional update may have committed before its reply was lost.
      // Exact desired readback repairs only the local snapshot, without another Google write.
      if (!input.registrationFirst && binding.owned && binding.snapshot && !basicChanged && !correctSsgTime && basicHash(binding.snapshot) !== basicHash(desired) && !options.dryRun) {
        await deps.save(session,{...binding, snapshot:desired, scheduleHash:scheduleHash(session)});
      }
      if (correctSsgTime) {
        // The agreed SSG time rule applies to adopted legacy events too. Only
        // change the clock fields; retain title, venue, notes, guests and Meet.
        update.start = startField(session);
        update.end = endField(session);
      } else if (basicChanged && (snapshotMatches(event, binding.snapshot!) ||
        // A staff class-type change can already have patched just the title.
        (input.usesSsgSchedule && snapshotMatches(event, { ...binding.snapshot!,
          summary: classTitleForMode(binding.snapshot!.summary, session.mode === 'Virtual') })))) {
        update.summary = desired.summary; update.location = desired.location; update.colorId = desired.colorId;
        update.start = startField(session);
        update.end = endField(session);
      } else if (basicChanged && input.adminStatus && (exactSchedule(event, session) || movedByHand)) {
        // The class is already at the right day and time, so nothing holds its guests back. A field
        // edited on Google since the last sync keeps that wording; the others follow the class.
        const old = binding.snapshot!;
        if (movedByHand) { update.start = startField(session); update.end = endField(session); }
        if (event.summary === old.summary && old.summary !== desired.summary) update.summary = desired.summary;
        if ((event.location || '') === old.location && old.location !== desired.location) update.location = desired.location;
        if (event.colorId === old.colorId && old.colorId !== desired.colorId) update.colorId = desired.colorId;
        // Edited fields keep the old record, so a later sync still sees them as edited.
        const now = { summary: update.summary ?? event.summary, location: update.location ?? event.location ?? '', colorId: update.colorId ?? event.colorId };
        aligned = { ...desired, ...(now.summary === desired.summary ? {} : { summary: old.summary }),
          ...(now.location === desired.location ? {} : { location: old.location }), ...(now.colorId === desired.colorId ? {} : { colorId: old.colorId }) };
      } else if (basicChanged || !exactSchedule(event, session)) {
        // A registration cannot reschedule a pre-existing/manual event or overwrite independent edits.
        if(!input.registrationFirst){out.reviews++; out.reasons.push('mapped_schedule_changed'); continue;}
        out.warnings.push('event_schedule_for_human_review');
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
      if (Object.keys(update).length && !options.dryRun) {
        if (!event.etag) throw new Error('missing_calendar_version');
        await deps.events.applyPatch({ calendarId: deps.calendarId, eventId: event.id, sendUpdates: 'none', requestBody: update }, { headers: { 'If-Match': event.etag } });
        const verified = (await deps.events.get({ calendarId: deps.calendarId, eventId: event.id })).data;
        if (update.extendedProperties && verified.extendedProperties?.private?.tmsAdminStatus !== input.adminStatus) throw new Error('admin_status_readback_mismatch');
        if (update.description && verified.description !== update.description) throw new Error('course_run_label_readback_mismatch');
        if (verified.status === 'cancelled' || !missing.every(value => verified.attendees?.some(a => a.email?.toLowerCase() === value))
          || kept.some(a => !verified.attendees?.some(v=>v.email?.toLowerCase()===a.email?.toLowerCase() && v.responseStatus===a.responseStatus))
          || verified.attendees?.some(a=>remove.has(a.email?.toLowerCase() || '') && !a.organizer && !a.self)) throw new Error('attendee_readback_mismatch');
        if (update.start) {
          if (correctSsgTime || aligned ? !exactSchedule(verified,session) : !snapshotMatches(verified, desired)) throw new Error('basic_event_readback_mismatch');
          await deps.save(session, { ...binding, scheduleHash: scheduleHash(session),
            snapshot: aligned || (correctSsgTime && binding.snapshot ? { ...binding.snapshot,start:desired.start,end:desired.end } : binding.snapshot ? desired : undefined) });
        }
        // Learners are never notified of a calendar change (user rule, 2026-12-14): options.notify is ignored.
        event = verified;
      }
      if (aligned && !options.dryRun && basicHash(aligned) !== basicHash(binding.snapshot)) {
        await deps.save(session, { ...binding, scheduleHash: scheduleHash(session), snapshot: aligned });
      }
      if (!options.dryRun && pendingSsgSchedule && !event.recurringEventId && !event.recurrence?.length && !preserveBasic) {
        const calendarId = deps.calendarId;
        const get = async (eventId: string) => (await deps.events.get({ calendarId, eventId })).data;
        try {
          const meet = await ensureEventMeet(event, {
            calendarId, get,
            request: async (eventId, etag, requestId) => {
              await deps.events.applyPatch({ calendarId, eventId, conferenceDataVersion: 1, sendUpdates: 'none',
                requestBody: { conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } },
              }, { headers: { 'If-Match': etag } });
            },
          });
          if (meet.link && meet.event.etag) {
            const currentDescription = meet.event.description || '';
            const descriptionWithMeet = addCalendarMeetDescription(currentDescription, meet.link);
            if (descriptionWithMeet !== currentDescription) {
              await deps.events.applyPatch({ calendarId, eventId, sendUpdates: 'none',
                requestBody: { description: descriptionWithMeet },
              }, { headers: { 'If-Match': meet.event.etag } });
            }
            out.meetLink = meet.link;
          } else out.warnings.push(`provisional_meet_${meet.status}`);
        } catch { out.warnings.push('provisional_meet_retry'); }
      }
      out.attendeesAdded += missing.length;
      out.attendeesRemoved += removed;
      out.addedEmails.push(...missing);
      if (missing.length || removed || update.start || update.description || update.extendedProperties) out.updated++;
      else if (!createdHere) out.unchanged++;
      out.eventIds.push(eventId);
    } catch (error) {
      out.errors++; out.reasons.push(errorCode(error) === 412 ? 'calendar_event_changed' : 'calendar_write_requires_reconciliation');
    }
  }
  out.warnings=[...new Set(out.warnings)];
  return out;
}
