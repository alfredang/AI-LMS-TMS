/**
 * What the hourly job save_class_recordings found and did, per class: the last check of the class's Meet room
 * and each recording file. Read by the Execution tab (rule: ./classRecordingTrackRule.ts). Keeping the record
 * never stops the job: an error here is logged and dropped.
 */
import pool from '../db';

let ready: Promise<void> | null = null;
/** Twin: database/migrations/class_recording_tracking.sql. */
export function ensureClassRecordingTables(): Promise<void> {
  ready ??= (async () => {
    if ((await pool.query(`SELECT to_regclass('public.class_recording_file') AS t`)).rows[0]?.t) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS class_recording_room (
      course_run_id UUID PRIMARY KEY,
      ok            BOOLEAN NOT NULL,
      message       TEXT,
      on_since      TIMESTAMPTZ,
      first_checked TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      checked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE TABLE IF NOT EXISTS class_recording_file (
      file_id       TEXT PRIMARY KEY,
      course_run_id UUID NOT NULL,
      file_name     TEXT NOT NULL,
      recorded_on   DATE NOT NULL,
      status        TEXT NOT NULL CHECK (status IN ('saved', 'failed')),
      error         TEXT,
      saved_at      TIMESTAMPTZ,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS class_recording_file_run_idx ON class_recording_file (course_run_id)`);
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

async function keep(what: string, sql: string, values: unknown[]): Promise<void> {
  try { await ensureClassRecordingTables(); await pool.query(sql, values); }
  catch (e) { console.warn(`[class-recordings] ${what} not recorded:`, e instanceof Error ? e.message : e); }
}

export const logRoomCheck = (courseRunId: string, ok: boolean, message?: string | null): Promise<void> => keep('room check',
  `INSERT INTO class_recording_room (course_run_id, ok, message, on_since) VALUES ($1::uuid, $2::boolean, $3, CASE WHEN $2::boolean THEN NOW() END)
   ON CONFLICT (course_run_id) DO UPDATE SET ok = EXCLUDED.ok, message = EXCLUDED.message, checked_at = NOW(),
     on_since = CASE WHEN EXCLUDED.ok THEN COALESCE(class_recording_room.on_since, NOW()) END`,
  [courseRunId, ok, ok ? null : message || null]);

export interface RecordingLogEntry { fileId: string; courseRunId: string; fileName: string; day: string; error?: string | null }

export const logRecording = (r: RecordingLogEntry): Promise<void> => keep('recording',
  `INSERT INTO class_recording_file (file_id, course_run_id, file_name, recorded_on, status, error, saved_at) VALUES ($1, $2::uuid, $3, $4::date, $5::text, $6, CASE WHEN $5::text = 'saved' THEN NOW() END)
   ON CONFLICT (file_id) DO UPDATE SET course_run_id = EXCLUDED.course_run_id, file_name = EXCLUDED.file_name, recorded_on = EXCLUDED.recorded_on,
     status = EXCLUDED.status, error = EXCLUDED.error, saved_at = EXCLUDED.saved_at, updated_at = NOW()`,
  [r.fileId, r.courseRunId, r.fileName, r.day, r.error ? 'failed' : 'saved', r.error || null]);

/** Recordings already in their class folder (filed before the TMS kept track, or by hand): when is not on record. */
export const logFiledRecordings = (list: RecordingLogEntry[]): Promise<void> => (list.length ? keep('filed recordings',
  `INSERT INTO class_recording_file (file_id, course_run_id, file_name, recorded_on, status)
     SELECT x.id, x.run::uuid, x.name, x.day::date, 'saved'
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, run text, name text, day text)
   ON CONFLICT (file_id) DO UPDATE SET status = 'saved', error = NULL, updated_at = NOW() WHERE class_recording_file.status = 'failed'`,
  [JSON.stringify(list.map((r) => ({ id: r.fileId, run: r.courseRunId, name: r.fileName, day: r.day })))]) : Promise.resolve());
