import type { Pool } from 'pg';

interface SeatRun {
  seat_no: number;
  id: string;
  course_run_id: string;
  start_date: string;
  available: boolean;
}

/** The numbered learner rows on the company form fill the original order's numbered seats. */
export async function companySeatRuns(db: Pick<Pool, 'query'>, item: string, original: string) {
  const assignments = new Map<number, SeatRun>();
  const exists = (await db.query("SELECT to_regclass('public.corporate_booking_seat') AS present")).rows[0]?.present;
  if (!exists) return assignments;
  const { rows } = await db.query<SeatRun>(`SELECT s.seat_no, cr.id, cr.course_run_id, cr.start_date::text,
      (cr.is_deleted IS NOT TRUE AND cr.class_status IS DISTINCT FROM 'Cancelled'
        AND cr.course_id = source.course_id) AS available
    FROM corporate_booking_seat s JOIN course_run cr ON cr.id = s.target_run
    JOIN course_run source ON source.id = s.original_run
    WHERE s.item_id = $1 AND s.original_run = $2 AND s.application_id IS NULL`, [item, original]);
  for (const row of rows) assignments.set(row.seat_no, row);
  return assignments;
}

/** Replace the placeholder with the linked application. Its later moves use the normal learner path. */
export async function claimCompanySeats(db: Pick<Pool, 'query'>, item: string, original: string, ids: string[]) {
  await db.query(`UPDATE corporate_booking_seat s SET application_id = a.id, updated_at = now()
    FROM unnest($3::uuid[]) WITH ORDINALITY AS submitted(id, seat_no)
    JOIN company_application a ON a.id = submitted.id
    JOIN course_run cr ON cr.course_run_id = a.course_run_id
    WHERE s.item_id = $1 AND s.original_run = $2 AND s.seat_no = submitted.seat_no
      AND s.target_run = cr.id AND s.application_id IS NULL`, [item, original, ids]);
}
