import pool from '../db';
import type { BookingStatus, BookingStatusChange } from './classStatusRules';

// The key is the existing funded booking identity (code, normalized title, start).
// Never put it into a course_run UUID or an order state. Keep the Google original for restoration.
const schema = `
  CREATE TABLE IF NOT EXISTS public.admin_booking_status (
    booking_key text PRIMARY KEY,
    status text NOT NULL CHECK (status IN ('Pending','Cancelled','Unconfirmed')),
    calendar_id text,
    event_id text,
    previous_status text CHECK (previous_status IN ('confirmed','tentative')),
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`;

export async function bookingStatuses(keys: string[], db: Pick<typeof pool, 'query'> = pool) {
  const statuses = new Map<string, BookingStatus>();
  if (!keys.length) return statuses;
  const table = await db.query("SELECT to_regclass('public.admin_booking_status') AS existing");
  if (!table.rows[0]?.existing) return statuses;
  const { rows } = await db.query<{ booking_key: string; status: BookingStatus }>(
    'SELECT booking_key, status FROM public.admin_booking_status WHERE booking_key = ANY($1::text[])', [keys]);
  for (const row of rows) statuses.set(row.booking_key, row.status);
  return statuses;
}

export async function currentBooking(change: Pick<BookingStatusChange, 'bookingKey' | 'startDate'>) {
  // Recheck the same schedule matcher used by both admin views before saving stale screens.
  const { loadClassSchedule } = await import('./adminClassDays');
  const end = new Date(Date.parse(change.startDate) + 86400000).toISOString().slice(0, 10);
  const { events } = await loadClassSchedule(change.startDate, end, 'upcoming', true);
  const current = events.find(row => 'displayOnly' in row && row.displayOnly === 'booking' &&
    !row.cancelledBookingRun && row.sessionDate === change.startDate && row.courseRunUuid === change.bookingKey);
  return current && 'booking' in current && current.booking ? current : null;
}

export async function saveBookingStatus(change: BookingStatusChange & { status: BookingStatus }, actor: string) {
  const current = await currentBooking(change);
  if (!current || current.classStatus !== change.expected) return false;

  // Only the first edit needs the table. The compare-and-set also handles simultaneous first edits.
  const table = await pool.query("SELECT to_regclass('public.admin_booking_status') AS existing");
  if (!table.rows[0]?.existing) await pool.query(schema);
  const result = await pool.query(`
    INSERT INTO public.admin_booking_status AS previous (booking_key, status, updated_by)
    SELECT $1, $2, $3 FROM pg_advisory_xact_lock(hashtext('class-cal:' || $1::text))
    ON CONFLICT (booking_key) DO UPDATE
      SET status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()
      WHERE previous.status = $4
    RETURNING status`, [change.bookingKey, change.status, actor, change.expected]);
  return result.rows[0]?.status === change.status;
}
