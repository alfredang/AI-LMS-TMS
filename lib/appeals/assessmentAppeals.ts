/**
 * Candidate assessment appeals store. Rule: ./assessmentAppealRule.ts. The table is created on first
 * use (migrations do not run on deploy); twin: database/migrations/assessment_appeal.sql.
 */
import pool from '../db';
import type { AssessmentAppeal } from './assessmentAppealRule';

export const ASSESSMENT_APPEAL_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS assessment_appeal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL DEFAULT 'ai-mms',
  source_site TEXT NOT NULL,
  source_id BIGINT NOT NULL,
  candidate_name TEXT NOT NULL,
  nric TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  course_code TEXT NOT NULL DEFAULT '',
  course_title TEXT NOT NULL DEFAULT '',
  class_start_date TEXT NOT NULL DEFAULT '',
  class_end_date TEXT NOT NULL DEFAULT '',
  assessment_date DATE NOT NULL,
  assessment_time TEXT NOT NULL DEFAULT '',
  assessor_name TEXT NOT NULL,
  reasons TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Lodged',
  outcome TEXT NOT NULL DEFAULT '',
  outcome_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_site, source_id)
);
CREATE INDEX IF NOT EXISTS assessment_appeal_email_idx ON assessment_appeal (lower(email));
CREATE INDEX IF NOT EXISTS assessment_appeal_course_idx ON assessment_appeal (course_code);`;

let ensured: Promise<void> | null = null;
export function ensureAssessmentAppealTable(): Promise<void> {
  if (!ensured) ensured = pool.query(ASSESSMENT_APPEAL_SCHEMA_SQL).then(() => undefined).catch((e) => { ensured = null; throw e; });
  return ensured;
}

/**
 * Save one appeal. Sending the same storefront appeal again (a retry) updates its details and
 * never makes a second row; the status and outcome the staff set are kept.
 */
export async function saveAssessmentAppeal(a: AssessmentAppeal): Promise<{ id: string; created: boolean }> {
  await ensureAssessmentAppealTable();
  const { rows } = await pool.query(
    `INSERT INTO assessment_appeal (source_site, source_id, candidate_name, nric, email, phone, course_code, course_title,
       class_start_date, class_end_date, assessment_date, assessment_time, assessor_name, reasons, submitted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14,$15)
     ON CONFLICT (source, source_site, source_id) DO UPDATE SET
       candidate_name = EXCLUDED.candidate_name, nric = EXCLUDED.nric, email = EXCLUDED.email, phone = EXCLUDED.phone,
       course_code = EXCLUDED.course_code, course_title = EXCLUDED.course_title,
       class_start_date = EXCLUDED.class_start_date, class_end_date = EXCLUDED.class_end_date, assessment_date = EXCLUDED.assessment_date,
       assessment_time = EXCLUDED.assessment_time, assessor_name = EXCLUDED.assessor_name,
       reasons = EXCLUDED.reasons, submitted_at = COALESCE(EXCLUDED.submitted_at, assessment_appeal.submitted_at),
       updated_at = NOW()
     RETURNING id, (xmax = 0) AS created`,
    [a.sourceSite, a.sourceId, a.candidateName, a.nric, a.email, a.phone, a.courseCode, a.courseTitle,
      a.classStartDate, a.classEndDate, a.assessmentDate, a.assessmentTime, a.assessorName, a.reasons, a.submittedAt],
  );
  return { id: String(rows[0].id), created: rows[0].created === true };
}

/** The latest appeals, newest first (no NRIC or reasons text: those stay in the record). */
export async function listAssessmentAppeals(limit = 50) {
  await ensureAssessmentAppealTable();
  const { rows } = await pool.query(
    `SELECT id, source_site, source_id, candidate_name, email, course_code, course_title, assessment_date::text AS assessment_date,
            assessor_name, status, outcome, submitted_at, created_at
       FROM assessment_appeal ORDER BY created_at DESC LIMIT $1`,
    [Math.max(1, Math.min(200, Math.trunc(limit) || 50))],
  );
  return rows;
}
