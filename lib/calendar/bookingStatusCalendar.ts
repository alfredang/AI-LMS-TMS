import type { calendar_v3 } from 'googleapis';
import type { PoolClient } from 'pg';
import pool from '../db';
import { currentBooking } from '../class/bookingClassStatus';
import type { BookingStatusChange } from '../class/classStatusRules';
import { getCalendarClient, type CalendarClient } from './calendarClient';
import { ensureMmsCalendarSchema } from './basicCalendarRuntime';
import { matchesUnnumberedBooking, type BasicCalendarClass } from './basicClassCalendar';
import { pendingFundedCalendar } from './mmsCalendarResolution';
import { ensureClassCalendarEvent, withRunLock } from './ensureClassCalendarEvent';
import { manualCalendarAction, patchCalendarStatus, type CalendarReport } from './manualStatusCalendar';

const review = (reason: string): CalendarReport => ({ status: 'review', reason });

async function readEvent({ calendar, calendarId }: CalendarClient, eventId: string) {
  try {
    return (await calendar.events.get({ calendarId, eventId })).data;
  } catch (error: any) {
    if ([404, 410].includes(Number(error.response?.status || error.code))) return null;
    throw error;
  }
}

// For older bookings without a binding, only a unique code/title/start match can be cancelled.
async function findOriginal(client: CalendarClient, input: BasicCalendarClass) {
  const start = Date.parse(input.classStartDate + 'T00:00:00+08:00');
  const matches: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  const seen = new Set<string>();
  do {
    const { data } = await client.calendar.events.list({
      calendarId: client.calendarId, singleEvents: true, maxResults: 2500, pageToken,
      timeMin: new Date(start).toISOString(), timeMax: new Date(start + 86400000).toISOString(),
    });
    for (const event of data.items || []) {
      if (event.status !== 'cancelled' && matchesUnnumberedBooking(event, input)) matches.push(event);
    }
    pageToken = data.nextPageToken || undefined;
    if (pageToken && (seen.has(pageToken) || seen.size >= 100)) throw new Error('Incomplete event search');
    if (pageToken) seen.add(pageToken);
  } while (pageToken);
  if (matches.length > 1) throw new Error('Multiple matching events');
  return matches[0]?.id || null;
}

async function belongsElsewhere(db: PoolClient, calendarId: string, key: string, eventId: string) {
  const result = await db.query(`
    SELECT 1 FROM course_run_calendar_event WHERE google_event_id = $1 OR base_event_id = $1
    UNION ALL SELECT 1 FROM calendar_class_event
      WHERE calendar_id = $2 AND event_id = $1 AND class_key <> $3 LIMIT 1`, [eventId, calendarId, key]);
  return !!result.rowCount;
}

export async function syncBookingStatusCalendar(change: BookingStatusChange): Promise<CalendarReport> {
  try {
    const client = await getCalendarClient(change.bookingKey);
    if (!client) return { status: 'skipped', reason: 'Google Calendar sync is disabled.' };
    await ensureMmsCalendarSchema();
    const { calendarId } = client;
    const action = manualCalendarAction(change.expected, change.status);
    const key = change.bookingKey;
    let expiredId: string | undefined;
    const result = await withRunLock<CalendarReport | BasicCalendarClass>(key, async db => {
      const booking = await currentBooking(change);
      if (!booking || booking.classStatus !== change.status) return review('The booking has changed. Refresh the class.');
      const input = pendingFundedCalendar({ courseCode: booking.courseCode, title: booking.courseTitle,
        startDate: booking.sessionDate, endDate: booking.endDate, email: null });
      if (input.key !== key) return review('The booking identity has changed.');
      input.attendees = booking.provisionalBookingContacts.map(contact => contact.email.toLowerCase());

      const bindings = (await db.query<{ event_id: string; manual_cancelled_at: Date | null }>(`
        SELECT event_id, manual_cancelled_at FROM calendar_class_event
         WHERE calendar_id = $1 AND class_key = $2`, [calendarId, key])).rows;
      const saved = (await db.query(`SELECT calendar_id, event_id, previous_status
        FROM admin_booking_status WHERE booking_key = $1 AND status = $2`, [key, change.status])).rows[0];
      const mapped = bindings[0]?.event_id;
      if (!saved || bindings.length > 1 || bindings[0]?.manual_cancelled_at ||
          (saved.event_id && (saved.calendar_id !== calendarId || (mapped && mapped !== saved.event_id)))) {
        return review('The original event could not be uniquely verified.');
      }
      const id = saved.event_id || mapped || await findOriginal(client, input);
      if (!id) return action === 'remove' ? { status: 'unchanged', reason: 'No matching event found.' } : input;
      if (await belongsElsewhere(db, calendarId, key, id)) return review('The event belongs to another class.');
      const event = await readEvent(client, id);
      if (!event || (event.status === 'cancelled' && (!event.start || !event.end))) {
        if (saved.event_id) expiredId = id;
        return action === 'remove' ? { status: 'removed' } : input;
      }
      if (event.id !== id || !matchesUnnumberedBooking(event, input)) return review('The mapped event now identifies a different class.');

      if (action === 'remove') {
        if (event.status !== 'cancelled') {
          // Store the original before Google so a lost response can still be recovered.
          await db.query(`UPDATE admin_booking_status SET calendar_id = $2, event_id = $3, previous_status = $4
            WHERE booking_key = $1 AND status = 'Cancelled'`,
          [key, calendarId, id, event.status === 'tentative' ? 'tentative' : 'confirmed']);
          await patchCalendarStatus(client, id, event.etag, 'cancelled');
        }
        return { status: 'removed' };
      }
      if (saved.event_id && saved.previous_status) {
        if (event.status === 'cancelled') await patchCalendarStatus(client, id, event.etag, saved.previous_status);
        await db.query(`UPDATE admin_booking_status SET calendar_id = NULL, event_id = NULL, previous_status = NULL
          WHERE booking_key = $1 AND event_id = $2`, [key, id]);
        return { status: 'restored' };
      }
      if (event.status === 'cancelled') return review('The event was cancelled outside this booking.');
      return input;
    });
    if ('status' in result) return result;

    // The standard writer takes the same class lock, so release it first. It checks
    // cancellation again, keeps existing guests and uses the recorded booking span.
    const applied = await ensureClassCalendarEvent(result, { restoring: true, bookingStatusSync: true, notify: false });
    if (applied.status !== 'ok' || applied.errors || applied.reviews || applied.suppressedSessionKeys?.length ||
        !applied.eventIds?.length || applied.warnings?.includes('duplicate_events_for_human_review')) {
      return review(applied.reason || 'The booking event or its guests could not be verified.');
    }
    if (expiredId) {
      await pool.query(`UPDATE admin_booking_status SET calendar_id = NULL, event_id = NULL, previous_status = NULL
        WHERE booking_key = $1 AND event_id = $2 AND status = $3`, [key, expiredId, change.status]);
    }
    return { status: action === 'restore' ? 'restored' : 'synced' };
  } catch (error) {
    console.warn('[booking-calendar] Status saved, Google verification failed', change.bookingKey,
      error instanceof Error ? error.name : 'unknown');
    return review('TMS saved the status but could not verify the Google Calendar update.');
  }
}
