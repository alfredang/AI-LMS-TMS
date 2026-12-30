-- The recording steps of each class on the Execution tab of the Delivery and Assessment Agentic Flow (user
-- request, 2026-12-30): the last check of the class's Meet room, and each recording file saved or failed.
-- Created by the app on first use (lib/google-drive/classRecordingLog.ts); this is its twin.
CREATE TABLE IF NOT EXISTS class_recording_room (
  course_run_id UUID PRIMARY KEY,
  ok            BOOLEAN NOT NULL,
  message       TEXT,
  on_since      TIMESTAMPTZ,
  first_checked TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS class_recording_file (
  file_id       TEXT PRIMARY KEY,
  course_run_id UUID NOT NULL,
  file_name     TEXT NOT NULL,
  recorded_on   DATE NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('saved', 'failed')),
  error         TEXT,
  saved_at      TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS class_recording_file_run_idx ON class_recording_file (course_run_id);
