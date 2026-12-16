import pool from '../db';
import { tenantClassHours, type ClassHours } from './classEmailHoursRule';

let ensured = false;
async function ensureColumns() {
  if (ensured) return;
  await pool.query('ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS class_email_start_time TEXT');
  await pool.query('ALTER TABLE training_provider ADD COLUMN IF NOT EXISTS class_email_end_time TEXT');
  ensured = true;
}

/** The tenant's class hours for the class emails (rule: classEmailHoursRule.ts); null = use the session timing. */
export async function loadTenantClassHours(): Promise<ClassHours | null> {
  await ensureColumns();
  const row = (await pool.query('SELECT class_email_start_time, class_email_end_time FROM training_provider ORDER BY id LIMIT 1')).rows[0];
  return tenantClassHours(row?.class_email_start_time, row?.class_email_end_time)
    ?? tenantClassHours(process.env.CLASS_EMAIL_START_TIME, process.env.CLASS_EMAIL_END_TIME);
}

/** Saves the hours; two empty values clear them (emails go back to the session timing). */
export async function saveTenantClassHours(start: string, end: string): Promise<ClassHours | null> {
  await ensureColumns();
  const hours = tenantClassHours(start, end);
  if (!hours && (String(start || '').trim() || String(end || '').trim())) {
    throw new Error('Class hours must be two times as HH:MM, the end after the start');
  }
  await pool.query('UPDATE training_provider SET class_email_start_time = $1, class_email_end_time = $2',
    [hours?.startTime ?? null, hours?.endTime ?? null]);
  return hours;
}
