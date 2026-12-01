-- Default off: deploying the feed and sender does not activate participant mail.
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS mms_courseware_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS courseware_attendance_email_subject text;
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS courseware_attendance_email_body text;
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS courseware_attendance_email_cc text;
-- Ownership remains MMS when delivery is paused; pausing must not reactivate the legacy C-code sender.
ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS mms_courseware_owned boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS auto_send_courseware_attendance_log (
    id serial PRIMARY KEY, run_id text NOT NULL, course_run_id text, course_title text, course_code text,
    learner_name text, learner_email text, status text NOT NULL, error_message text, created_at timestamptz DEFAULT now()
);
ALTER TABLE auto_send_courseware_attendance_log ADD COLUMN IF NOT EXISTS source_system text NOT NULL DEFAULT 'lms';
ALTER TABLE auto_send_courseware_attendance_log ADD COLUMN IF NOT EXISTS mms_run_id bigint;
ALTER TABLE auto_send_courseware_attendance_log ADD COLUMN IF NOT EXISTS mms_class_id text;
CREATE TABLE IF NOT EXISTS mms_courseware_delivery (
    id bigserial PRIMARY KEY,
    provider_id text NOT NULL,
    mms_origin text NOT NULL,
    mms_run_id bigint NOT NULL,
    class_id text NOT NULL,
    course_code text NOT NULL,
    course_title text NOT NULL,
    learner_email text NOT NULL,
    learner_name text NOT NULL DEFAULT '',
    purpose text NOT NULL DEFAULT 'courseware_start_day',
    processing_date date NOT NULL,
    batch_id text NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','sending','sent','failed','skipped','review')),
    attempts integer NOT NULL DEFAULT 1,
    message_id text,
    last_error text,
    requested_by text NOT NULL DEFAULT 'scheduler',
    resend_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(provider_id,mms_origin,mms_run_id,learner_email,purpose)
);
CREATE INDEX IF NOT EXISTS mms_courseware_delivery_date_idx ON mms_courseware_delivery(processing_date,updated_at DESC);
CREATE TABLE IF NOT EXISTS mms_courseware_resend (
    id bigserial PRIMARY KEY, delivery_id bigint NOT NULL REFERENCES mms_courseware_delivery(id),
    actor text NOT NULL, previous_status text NOT NULL, previous_message_id text, created_at timestamptz NOT NULL DEFAULT now()
);
