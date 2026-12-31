import type { Pool } from 'pg';
import pool from '../db';
import { ensureColumns } from '../dbSchemaGuard';

let ready: Promise<unknown> | undefined;

export function ensureTentativeClassBookings() {
  ready ??= pool.query(`
    CREATE TABLE IF NOT EXISTS public.tentative_class_booking (
      id uuid PRIMARY KEY,
      course_run_uuid uuid NOT NULL REFERENCES public.course_run(id) ON DELETE CASCADE,
      company_name text NOT NULL,
      company_uen text NOT NULL,
      contact_name text NOT NULL,
      contact_email text NOT NULL,
      contact_phone text NOT NULL,
      quantity integer NOT NULL CHECK (quantity > 0),
      calendar_pending boolean,
      created_by uuid REFERENCES public.app_user(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS tentative_class_booking_run_idx
      ON public.tentative_class_booking (course_run_uuid)
  `).then(async () => {
    await ensureColumns(pool, 'tentative_class_booking', { calendar_pending: 'boolean' });
    // Attach the watcher before the first insert on tenants that create this table lazily.
    await pool.query(`DO $$ BEGIN IF to_regprocedure('public.install_admin_calendar_watchers()') IS NOT NULL
      THEN PERFORM public.install_admin_calendar_watchers(); END IF; END $$`);
  }).catch((error) => { ready = undefined; throw error; });
  return ready;
}

export interface TentativeClassBooking {
  id: string;
  companyName: string;
  companyUen: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  quantity: number;
}

export async function tentativeCalendarBookings(db: Pick<Pool, 'query'>, from: string, until: string) {
  const byRun = new Map<string, TentativeClassBooking[]>();
  const { rows: [table] } = await db.query("SELECT to_regclass('public.tentative_class_booking') AS name");
  if (!table?.name) return byRun;
  const { rows } = await db.query<TentativeClassBooking & { runUuid: string }>(`
    SELECT b.id, b.course_run_uuid AS "runUuid", b.company_name AS "companyName",
           b.company_uen AS "companyUen", b.contact_name AS "contactName",
           b.contact_email AS "contactEmail", b.contact_phone AS "contactPhone", b.quantity
      FROM tentative_class_booking b
      JOIN course_run cr ON cr.id = b.course_run_uuid
     WHERE cr.is_deleted IS NOT TRUE AND cr.start_date <= $2::date
       AND COALESCE(cr.end_date, cr.start_date) >= $1::date
     ORDER BY b.created_at, b.id
  `, [from, until]);
  for (const { runUuid, ...booking } of rows) {
    const bookings = byRun.get(runUuid) ?? [];
    bookings.push(booking);
    byRun.set(runUuid, bookings);
  }
  return byRun;
}
