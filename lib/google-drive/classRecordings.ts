/**
 * Records every class on Google Meet and files the recording in its class folder
 * (rules: ../calendar/meetRecordingRule.ts and ./classRecordingRule.ts). Hourly job `save_class_recordings`:
 *
 *   1. Auto-recording is turned ON for the Meet room of every class that is on now or starts within two weeks.
 *   2. Each finished recording in the app account's Drive is moved to <class folder> / Class Recordings.
 *
 * It reads Google Calendar only to learn which class a recording belongs to, and copies nothing from it into
 * the TMS (../calendar/oneWayCalendarRule.ts). A recording is moved, never copied or deleted: its link, and the
 * link on the calendar event, stay the same. The file is stamped with its home, so the hourly
 * restore_stray_assessment_files job brings it back when a trainer takes it out of the folder.
 */
import type { drive_v3 } from 'googleapis';
import pool from '../db';
import { getGoogleDriveFolderId } from '../googleDriveFolder';
import { calendarWritesAllowed } from '../calendar/calendarGuard';
import { getCalendarReadClient } from '../calendar/calendarClient';
import { extractEventRunId } from '../calendar/eventMatch';
import { ensureMeetAutoRecording, meetAccessToken } from '../calendar/meetRecording';
import { autoRecordingOk, roomsNeedingAutoRecording } from '../calendar/meetRecordingRule';
import { runStopRequested } from '../sop/workflowStop';
import { maskPersonalIds, type ExecutionStep } from '../sop/workflowExecutionRule';
import { getClassRunDetails } from '../assessment/summaryRecordBundle';
import { getDriveClient } from './drive-helpers';
import { ensureClassRecordingsFolder } from './assessmentRecordFolder';
import { assessmentHomeProperties, homeFromProperties } from './assessmentFileHomeRule';
import { currentCourseCodeSql } from './classFolderRule';
import {
  CLASS_RECORDINGS_FOLDER, RECORDING_LOOKBACK_DAYS, RECORDING_LOOKBACK_MAX_DAYS, RECORDING_ROOM_DAYS_AHEAD,
  classOfRecording, isOpenToAnyone, parseRecordingName, type RecordingEvent, type RecordingName, type RecordingRun,
} from './classRecordingRule';

const DAY_MS = 86_400_000;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sgDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

export interface ClassRecordingOptions { dryRun?: boolean; days?: number; courseRunId?: string }

export interface ClassRecordingSummary {
  success: boolean;
  error?: string;
  dryRun: boolean;
  stopped: boolean;
  roomsChecked: number;
  turnedOn: number;
  found: number;
  saved: number;
  failures: { id: string; error: string }[];
  recordings: { file: string; run?: string; result: 'saved' | 'would_save' | 'left' | 'failed'; reason?: string }[];
  executionSteps: ExecutionStep[];
}

async function turnOnRecording(out: ClassRecordingSummary, courseRunId?: string): Promise<void> {
  const step = 'Turn on auto-recording for every class';
  const { rows } = await pool.query(
    `SELECT cr.course_run_id, cr.class_type, cr.virtual_meeting_link
       FROM course_run cr
      WHERE cr.is_deleted IS NOT TRUE AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
        AND COALESCE(cr.end_date, cr.start_date) >= (NOW() AT TIME ZONE 'Asia/Singapore')::date
        AND cr.start_date <= (NOW() AT TIME ZONE 'Asia/Singapore')::date + $1::int
        AND COALESCE(cr.virtual_meeting_link, '') <> ''
        AND ($2::text IS NULL OR cr.course_run_id = $2)
      ORDER BY cr.start_date`,
    [RECORDING_ROOM_DAYS_AHEAD, courseRunId || null],
  );
  const rooms = new Map<string, string>();
  for (const r of rows) for (const room of roomsNeedingAutoRecording(r.class_type, [r.virtual_meeting_link])) if (!rooms.has(room)) rooms.set(room, r.course_run_id);

  const token = rooms.size ? await meetAccessToken() : null;
  const problems: string[] = [];
  const turned: string[] = [];
  for (const [room, run] of rooms) {
    if (await runStopRequested()) { out.stopped = true; break; }
    const r = await ensureMeetAutoRecording(room, { dryRun: out.dryRun, token: token || undefined });
    out.roomsChecked++;
    if (r.status === 'turned_on' || r.status === 'would_turn_on') { out.turnedOn++; turned.push(run); }
    else if (!autoRecordingOk(r.status)) {
      problems.push(`Run ${run}: ${r.message || r.status}`);
      if (r.status === 'scope_missing' || r.status === 'api_disabled') break;   // the same answer for every room
    }
  }
  for (const p of problems) out.failures.push({ id: 'Meet room', error: p });
  const verb = out.dryRun ? 'would be turned on' : 'turned on';
  out.executionSteps.push({
    name: step, status: problems.length ? 'failed' : 'completed',
    detail: [`${out.roomsChecked} Google Meet room(s) checked, ${out.turnedOn} ${verb}${turned.length ? ` (runs ${turned.join(', ')})` : ''}`, ...problems].join('\n'),
  });
}

interface FinishedRecording { id: string; fileName: string; parents: string[]; name: RecordingName }

/** Recordings the app's account owns that are not in a class folder yet. */
async function finishedRecordings(drive: drive_v3.Drive, since: Date): Promise<FinishedRecording[]> {
  const out: FinishedRecording[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await drive.files.list({
      q: `mimeType = 'video/mp4' and trashed = false and 'me' in owners and name contains 'Recording' and createdTime > '${since.toISOString()}'`,
      fields: 'nextPageToken, files(id, name, parents, size, properties)', orderBy: 'createdTime', pageSize: 200, pageToken,
    });
    for (const f of data.files || []) {
      const name = parseRecordingName(f.name);
      if (!f.id || !name || !Number(f.size) || homeFromProperties(f.properties)) continue;
      out.push({ id: f.id, fileName: f.name!, parents: f.parents || [], name });
    }
    pageToken = data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

async function calendarEvents(from: Date, to: Date): Promise<RecordingEvent[]> {
  const client = await getCalendarReadClient();
  if (!client) throw new Error('Google Calendar is off for this company, so a recording cannot be matched to its class');
  const out: RecordingEvent[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await client.calendar.events.list({
      calendarId: client.calendarId, timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, maxResults: 2500, pageToken,
    });
    for (const e of data.items || []) {
      if (!e.id || e.status === 'cancelled') continue;
      out.push({
        id: e.id, title: e.summary || '', runCode: extractEventRunId(e),
        date: e.start?.dateTime ? sgDay(new Date(e.start.dateTime)) : e.start?.date || '',
        attachments: (e.attachments || []).map((a) => a.fileId || '').filter(Boolean),
      });
    }
    pageToken = data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

async function classesHeld(from: string, to: string): Promise<RecordingRun[]> {
  const { rows } = await pool.query(
    `SELECT cr.id::text AS id, cr.course_run_id, ${currentCourseCodeSql('c')} AS course_code, c.title,
            to_char(cr.start_date, 'YYYY-MM-DD') AS start_date, to_char(COALESCE(cr.end_date, cr.start_date), 'YYYY-MM-DD') AS end_date,
            ARRAY(SELECT ce.google_event_id FROM course_run_calendar_event ce WHERE ce.course_run_id = cr.id AND ce.google_event_id IS NOT NULL) AS event_ids
       FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.is_deleted IS NOT TRUE AND cr.start_date <= $2::date AND COALESCE(cr.end_date, cr.start_date) >= $1::date`,
    [from, to],
  );
  return rows.map((r) => ({ id: r.id, runCode: String(r.course_run_id || ''), courseCode: r.course_code || '', title: r.title || '',
    startDate: r.start_date, endDate: r.end_date, eventIds: r.event_ids || [] }));
}

/** A recording that must not go in the class folder: left where it is and listed, the job itself has not failed. */
class LeaveRecording extends Error {}

/** The class's Class Recordings folder; throws LeaveRecording when anyone with a link could open it. */
async function recordingsFolder(drive: drive_v3.Drive, rootFolderId: string, run: RecordingRun): Promise<string> {
  const d = await getClassRunDetails(run.id);
  if (!d) throw new Error('Class not found');
  const folderId = await ensureClassRecordingsFolder(drive, rootFolderId, {
    courseCode: d.folderCourseCode, courseTitle: d.courseTitle, startDate: d.startDate, endDate: d.endDate,
    trainerName: d.trainerName || 'Unknown Trainer', trainerCommonName: d.trainerCommonName,
  });
  const { data } = await drive.files.get({ fileId: folderId, fields: 'permissions(type)', supportsAllDrives: true });
  if (isOpenToAnyone(data.permissions)) {
    throw new LeaveRecording('its class folder can be opened by anyone with the link. Take "Anyone with the link" off the course folder on Google Drive; the next run then saves it');
  }
  return folderId;
}

async function saveRecordings(out: ClassRecordingSummary, options: ClassRecordingOptions): Promise<void> {
  const find = 'Find finished recordings on Google Drive';
  const days = Math.max(1, Math.min(options.days || RECORDING_LOOKBACK_DAYS, RECORDING_LOOKBACK_MAX_DAYS));
  const drive = await getDriveClient();
  const files = await finishedRecordings(drive, new Date(Date.now() - days * DAY_MS));
  out.found = files.length;
  out.executionSteps.push({ name: find, status: 'completed', detail: `${files.length} not in a class folder yet, last ${days} day(s)` });
  if (!files.length) return;

  const rootFolderId = await getGoogleDriveFolderId();
  if (!rootFolderId) throw new Error('Google Drive Root Folder ID is not configured (Company Setting → Integration → Google)');
  const dates = files.map((f) => f.name.date).sort();
  const first = new Date(`${dates[0]}T00:00:00+08:00`);
  const last = new Date(`${dates[dates.length - 1]}T00:00:00+08:00`);
  // Google can attach a recording to another day of the class, so the days around are read too.
  const events = await calendarEvents(new Date(first.getTime() - 14 * DAY_MS), new Date(last.getTime() + 14 * DAY_MS));
  const runs = await classesHeld(sgDay(new Date(first.getTime() - 14 * DAY_MS)), sgDay(new Date(last.getTime() + 14 * DAY_MS)));

  const byRun = new Map<string, { run: RecordingRun; files: FinishedRecording[] }>();
  const left: string[] = [];
  for (const f of files) {
    const match = classOfRecording(f.id, f.name, events, runs);
    if (options.courseRunId && match.run?.runCode !== options.courseRunId) continue;
    if (!match.run) {
      left.push(`${f.fileName}: ${match.reason}`);
      out.recordings.push({ file: f.fileName, result: 'left', reason: match.reason });
      continue;
    }
    const group = byRun.get(match.run.id) || { run: match.run, files: [] };
    group.files.push(f);
    byRun.set(match.run.id, group);
  }

  for (const { run, files: own } of byRun.values()) {
    const saved: string[] = [];
    const problems: string[] = [];
    let folderId = '';
    for (const f of own) {
      if (await runStopRequested()) { out.stopped = true; break; }
      if (out.dryRun) { saved.push(f.fileName); out.recordings.push({ file: f.fileName, run: run.runCode, result: 'would_save' }); continue; }
      try {
        folderId ||= await recordingsFolder(drive, rootFolderId, run);
        await drive.files.update({
          fileId: f.id, addParents: folderId, removeParents: f.parents.filter((p) => p !== folderId).join(',') || undefined,
          requestBody: { properties: assessmentHomeProperties({ folderId, courseRunId: run.id }) }, supportsAllDrives: true, fields: 'id',
        });
        out.saved++;
        saved.push(f.fileName);
        out.recordings.push({ file: f.fileName, run: run.runCode, result: 'saved' });
      } catch (e) {
        if (e instanceof LeaveRecording) {
          for (const x of own) {
            left.push(`${x.fileName}: run ${run.runCode}, ${e.message}`);
            out.recordings.push({ file: x.fileName, run: run.runCode, result: 'left', reason: e.message });
          }
          break;
        }
        problems.push(`${f.fileName}: ${errorText(e)}`);
        out.failures.push({ id: `Run ${run.runCode}`, error: errorText(e) });
        out.recordings.push({ file: f.fileName, run: run.runCode, result: 'failed', reason: errorText(e) });
        if (!folderId) break;   // the folder is the problem, so it is the same for the class's other parts
      }
    }
    if (saved.length || problems.length) {
      out.executionSteps.push({
        name: `Save to the class folder: run ${run.runCode}, ${run.title}`, status: problems.length ? 'failed' : 'completed',
        detail: [`${saved.length} recording(s) ${out.dryRun ? 'would be saved' : 'saved'} in ${CLASS_RECORDINGS_FOLDER}`, ...saved, ...problems].join('\n'),
      });
    }
    if (out.stopped) break;
  }
  if (left.length) {
    out.executionSteps.push({ name: 'Recordings left in Meet Recordings', status: 'skipped', detail: left.join('\n') });
  }
}

export async function saveClassRecordings(options: ClassRecordingOptions = {}): Promise<ClassRecordingSummary> {
  const out: ClassRecordingSummary = {
    success: true, dryRun: !!options.dryRun || !calendarWritesAllowed(), stopped: false,   // a dev machine holds the live Google sign-in
    roomsChecked: 0, turnedOn: 0, found: 0, saved: 0, failures: [], recordings: [], executionSteps: [],
  };
  // One part failing never stops the other: a finished recording is saved even when Meet cannot be reached.
  for (const [name, part] of [
    ['Turn on auto-recording for every class', () => turnOnRecording(out, options.courseRunId)],
    ['Save the recordings', () => saveRecordings(out, options)],
  ] as const) {
    if (out.stopped) break;
    try { await part(); } catch (e) {
      out.failures.push({ id: name, error: errorText(e) });
      out.executionSteps.push({ name, status: 'failed', detail: maskPersonalIds(errorText(e)) });
    }
  }
  if (out.failures.length) { out.success = false; out.error = `Class recordings: ${out.failures.map((f) => `${f.id}: ${f.error}`).slice(0, 3).join('; ')}`; }
  return out;
}
