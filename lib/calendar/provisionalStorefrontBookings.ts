import { activeBookingsSql, BOOKING_TABLES_SQL, splitBookingSql, type BookingTables } from '../class/upcomingClassLearners';
import type { Pool } from 'pg';
import { bookingClassKey } from './mmsCalendarResolution';

export interface CalendarClassIdentity {
  runUuid: string | null;
  courseCode: string;
  renewalCode?: string | null;
  title: string;
  startDate: string;
}

export function calendarBookingKeys({ runUuid, courseCode, renewalCode, title, startDate }: CalendarClassIdentity): string[] {
  const codes = new Set([courseCode?.trim().toUpperCase(), renewalCode?.trim().toUpperCase()]);
  return [...codes].filter((code): code is string => !!code).flatMap(code => [
    bookingClassKey(code, title, startDate),
    ...(runUuid ? [`run:${runUuid}:${code}:${startDate}`] : []),
  ]);
}

export interface StorefrontBookingRow {
  seats?: number;
  runUuid: string | null;
  courseCode: string;
  title: string;
  startDate: string;
  endDate: string;
  buyerName: string | null;
  buyerEmail: string | null;
  cancelledRunId?: string | null;
}

interface ProvisionalBooking {
  key: string;
  classKeys: Set<string>;
  linkedRuns: Map<string, string | null>;
  courseCode: string;
  title: string;
  startDate: string;
  endDate: string;
  count: number;
  contacts: Map<string, { name: string; email: string }>;
}

/** A booking can use its linked run, or a unique scheduled match by code, title and start date. */
export function matchScheduledStorefrontBookings(bookings: ProvisionalBooking[], scheduled: CalendarClassIdentity[]) {
  const runsByKey = new Map<string, Set<string>>();
  for (const run of scheduled) {
    if (!run.runUuid) continue;
    for (const key of calendarBookingKeys(run)) {
      const candidates = runsByKey.get(key) ?? new Set<string>();
      candidates.add(run.runUuid);
      runsByKey.set(key, candidates);
    }
  }

  const byRun = new Map<string, ProvisionalBooking[]>();
  const unmatched: (ProvisionalBooking & { ambiguous?: boolean })[] = [];
  for (const booking of bookings) {
    const linkedKeys = [...booking.classKeys].filter(key => key.startsWith('run:'));
    const candidates = new Set((linkedKeys.length ? linkedKeys : [booking.key]).flatMap(key => [...(runsByKey.get(key) ?? [])]));
    const [runUuid] = candidates;
    if (candidates.size !== 1) {
      unmatched.push(candidates.size > 1 ? { ...booking, ambiguous: true } : booking);
      continue;
    }
    const matches = byRun.get(runUuid) ?? [];
    matches.push(booking);
    byRun.set(runUuid, matches);
  }
  return { byRun, unmatched };
}

/** A scheduled class represents the booking. Otherwise keep one all-day span per booking class. */
export function provisionalStorefrontBookings(rows: StorefrontBookingRow[], scheduled: CalendarClassIdentity[]): ProvisionalBooking[] {
  const scheduledKeys = new Set(scheduled.flatMap(calendarBookingKeys));
  const groups = new Map<string, ProvisionalBooking>();
  for (const row of rows) {
    const key = bookingClassKey(row.courseCode, row.title, row.startDate);
    let group = groups.get(key);
    if (!group) {
      group = { key, classKeys: new Set(), linkedRuns: new Map(), courseCode: row.courseCode, title: row.title,
        startDate: row.startDate, endDate: row.endDate, count: 0, contacts: new Map() };
      groups.set(key, group);
    }
    for (const classKey of calendarBookingKeys(row)) group.classKeys.add(classKey);
    if (row.runUuid) group.linkedRuns.set(row.runUuid, row.cancelledRunId ?? null);
    if (row.endDate > group.endDate) group.endDate = row.endDate;
    group.count += row.seats ?? 1;
    const email = row.buyerEmail?.trim();
    if (email && !group.contacts.has(email.toLowerCase())) {
      group.contacts.set(email.toLowerCase(), { name: row.buyerName?.trim() || email, email });
    }
  }
  return [...groups.values()].filter(group => ![...group.classKeys].some(key => scheduledKeys.has(key)));
}

/** Read storefront orders already received by TMS, including those linked to a run. */
export async function loadStorefrontCalendarBookings(
  db: Pick<Pool, 'query'>, from: string, until: string, includeContacts = false, guestsOnly = false,
): Promise<StorefrontBookingRow[]> {
  const { rows: [tables] } = await db.query<BookingTables>(`SELECT ${BOOKING_TABLES_SQL}`);
  if (!tables.orderIntake && !tables.seatMoves) return [];
  const split = splitBookingSql(tables, includeContacts);
  const moved = tables.seatMoves;
  const sources = [
    moved && activeBookingsSql(tables, false, includeContacts),
    split && `split_places AS MATERIALIZED (${split})`,
  ].filter(Boolean).join(', ');
  const { rows } = await db.query<StorefrontBookingRow>(`
    ${sources ? 'WITH ' + sources : ''}
    ${tables.orderIntake ? `
    SELECT course_run_uuid AS "runUuid", UPPER(BTRIM(course_code)) AS "courseCode",
           COALESCE(NULLIF(BTRIM(course_title), ''), course_code) AS title,
           start_date::text AS "startDate",
           GREATEST(start_date, end_date)::text AS "endDate",
           ${includeContacts ? 'buyer_name' : 'NULL::text'} AS "buyerName",
           ${guestsOnly ? "CASE WHEN booking.form_kind IS DISTINCT FROM 'company' THEN buyer_email END" : includeContacts ? 'buyer_email' : 'NULL::text'} AS "buyerEmail",
           ${includeContacts ? `(SELECT cr.course_run_id
                                  FROM course_run cr JOIN course c ON c.id = cr.course_id
                                 WHERE cr.id = booking.course_run_uuid AND cr.start_date = booking.start_date
                                   AND cr.class_status = 'Cancelled' AND NOT COALESCE(cr.is_deleted, false)
                                   AND cr.course_run_id NOT LIKE 'STAGED-%'
                                   AND UPPER(BTRIM(booking.course_code)) IN (UPPER(BTRIM(c.course_code)), UPPER(BTRIM(c.new_course_code))))`
             : 'NULL::text'} AS "cancelledRunId",
           greatest(booking.quantity,1) - away.n AS seats
      FROM order_intake booking
      CROSS JOIN LATERAL (SELECT
        ${moved ? '(SELECT count(*)::int FROM moved_seats s WHERE s.item_id = booking.order_item_id)' : '0'}
        + ${split ? '(SELECT count(*)::int FROM split_places p WHERE p.order_intake_id = booking.id)' : '0'} AS n
      ) away
     WHERE cancelled_at IS NULL AND state <> 'cancelled'
       AND away.n < greatest(booking.quantity,1)
       AND UPPER(BTRIM(course_code)) LIKE 'TGS-%'
       AND start_date < $2::date AND GREATEST(start_date, end_date) >= $1::date
    ` : ''}
    ${moved ? `${tables.orderIntake ? 'UNION ALL' : ''}
       SELECT cr.id AS "runUuid", UPPER(BTRIM(m.course_code)) AS "courseCode", COALESCE(m.course_title,c.title) AS title,
              cr.start_date::text AS "startDate", COALESCE(cr.end_date,cr.start_date)::text AS "endDate",
              NULL::text AS "buyerName", m.email AS "buyerEmail", NULL::text AS "cancelledRunId", 1 AS seats
         FROM moved_seats m JOIN course_run cr ON cr.id = m.target_run JOIN course c ON c.id = cr.course_id
        WHERE cr.is_deleted IS NOT TRUE AND cr.start_date < $2::date AND COALESCE(cr.end_date,cr.start_date) >= $1::date
          AND UPPER(BTRIM(m.course_code)) LIKE 'TGS-%'` : ''}
     ${split ? `UNION ALL
       SELECT cr.id, UPPER(BTRIM(p.course_code)), COALESCE(p.course_title,p.course_code),
              cr.start_date::text, COALESCE(cr.end_date,cr.start_date)::text,
              ${includeContacts ? 'p.name, COALESCE(p.email,p.buyer_email)' : 'NULL::text, NULL::text'}, NULL::text, 1
       FROM split_places p JOIN course_run cr ON cr.id = p.course_run_uuid
       WHERE cr.is_deleted IS NOT TRUE AND cr.start_date < $2::date AND COALESCE(cr.end_date,cr.start_date) >= $1::date
         AND UPPER(BTRIM(p.course_code)) LIKE 'TGS-%'` : ''}
     ORDER BY "startDate", "runUuid"
  `, [from, until]);
  return rows;
}
