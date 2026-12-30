/**
 * A class's Google Meet recordings are kept in its class folder on Google Drive (user request, 2026-12-30:
 * "Make sure the Google Meet for the class are auto recorded and store in the Google Drive ... in the class
 * folder ... Save the recording after the recording ended"):
 *
 *   <course folder> / Assessment Records / <class folder> / Class Recordings
 *
 * Google Meet saves a finished recording in "Meet Recordings" of the room owner's My Drive (the app's Google
 * account), minutes to hours after the recording ends, and attaches the file to the calendar event of that
 * day. The attachment says which class it is, never the title alone: two classes of one course share a title.
 * The recording must also fall on a day of that class, because a room can be reused by a later class.
 * A recording that fits no class, or more than one, stays where Google put it and is listed for staff.
 *
 * Pure (no Drive, Calendar or database). `classRecordings.ts` applies it.
 */

export const CLASS_RECORDINGS_FOLDER = 'Class Recordings';
/** How far back a run looks for finished recordings, and how far ahead it checks the rooms. */
export const RECORDING_LOOKBACK_DAYS = 7;
export const RECORDING_LOOKBACK_MAX_DAYS = 500;   // the backlog goes back to October 2025
export const RECORDING_ROOM_DAYS_AHEAD = 14;

export interface RecordingName { title: string; date: string }

/** "Day 1 - WSQ - Course - 2026/12/27 09:07 GMT+08:00 - Recording 2" → the event title and the day it was recorded. */
export function parseRecordingName(name: string | null | undefined): RecordingName | null {
  const m = /^(.*) - (\d{4})\/(\d{2})\/(\d{2}) \d{2}:\d{2} GMT[+-]\d{2}:\d{2} - Recording(?: \d+)?(?:\.mp4)?$/.exec((name || '').trim());
  return m ? { title: m[1].trim(), date: `${m[2]}-${m[3]}-${m[4]}` } : null;
}

export interface RecordingEvent {
  id: string;
  title: string;
  /** Singapore calendar day of the event. */
  date: string;
  /** Drive ids of the files Google attached to the event. */
  attachments: string[];
  /** The course run ID written in the event, when there is one. */
  runCode: string | null;
}

export interface RecordingRun {
  id: string;
  runCode: string;
  courseCode: string;
  title: string;
  startDate: string;
  endDate: string;
  /** The class's own calendar events (course_run_calendar_event). */
  eventIds: string[];
}

export type RecordingClass = { run: RecordingRun } | { run: null; reason: string };

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The one class a recording belongs to, or why it cannot be said. */
export function classOfRecording(fileId: string, name: RecordingName, events: RecordingEvent[], runs: RecordingRun[]): RecordingClass {
  let own = events.filter((e) => e.attachments.includes(fileId));
  // Google does not always attach the file (4 of 63 in December 2026): the event of that title on that day.
  if (!own.length) own = events.filter((e) => e.date === name.date && sameText(e.title, name.title));
  if (!own.length) return { run: null, reason: 'no calendar event for it' };
  const found = new Map<string, RecordingRun>();
  for (const e of own) {
    for (const r of runs) {
      if (r.eventIds.includes(e.id) || (e.runCode && r.runCode.toLowerCase() === e.runCode.toLowerCase())) found.set(r.id, r);
    }
  }
  if (!found.size) return { run: null, reason: 'its calendar event names no class in the TMS' };
  const held = [...found.values()].filter((r) => r.startDate <= name.date && name.date <= r.endDate);
  if (!held.length) return { run: null, reason: `recorded on ${name.date}, not a day of run ${[...found.values()].map((r) => r.runCode).join(', ')}` };
  if (held.length > 1) return { run: null, reason: `fits more than one class (runs ${held.map((r) => r.runCode).join(', ')})` };
  // A non-WSQ (C-code) class is run on ai-mms and has no class folder here.
  if (!/^TGS-/i.test(held[0].courseCode)) return { run: null, reason: `${held[0].courseCode} is not a funded class` };
  return { run: held[0] };
}

/**
 * A class video is never put where anyone holding a link can open it. In a folder limited to named people Drive
 * still lists the course folder's link access, with view "metadata": it no longer opens the folder.
 */
export const isOpenToAnyone = (permissions: Array<{ type?: string | null; view?: string | null }> | null | undefined): boolean =>
  (permissions || []).some((p) => p.type === 'anyone' && p.view !== 'metadata');
