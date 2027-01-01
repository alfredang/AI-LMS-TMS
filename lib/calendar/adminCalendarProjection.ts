import pool from '../db';
import { RUN_COURSE_CODE_SQL } from '../courseCode';
import { formatClassVenue } from '../class/classVenueRule';
import { getTenantDefaultClassVenue } from '../class/classVenue';
import { adminClassDisplay, assignedTrainersOf, storefrontDayRows, type ClassDayEvent } from '../class/adminClassDisplay';
import { loadAdminClassDays } from '../class/adminClassDays';
import { classMemberSql } from '../enrolment/classMembership';
import { calendarHasLearnersSql, calendarWsqCourseSql } from './myCalendarRule';
import { basicHash } from './basicClassCalendar';
import { bookingClassKey } from './mmsCalendarResolution';
import { storefrontGuests } from '../storefrontClass/storefrontClassRule';

export interface Change {
  class_key: string;
  revision: string;
  previous_status: string;
  saved_status: string;
  booking_start: string | null;
  booking_identity: { code: string; title: string; start: string; end?: string } | null;
  membership_change: boolean;
  details_changed: boolean;
  previous_guests: string[];
}
export interface Applied {
  digest: string;
  guests: string[];
  dates: string[];
  status: string;
  identity?: string;
  calendarId?: string;
}
export interface Projection {
  key: string;
  rows: ClassDayEvent[];
  snapshot: Applied;
  mayRemove: boolean;
  start: string;
  end: string;
  venue: string;
  stored: string;
}

export function normalizedGuests(values: (string | null | undefined)[]) {
  return [...new Set(values.map(v => v?.trim().toLowerCase() || '')
    .filter(v => v.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v)))].sort();
}

export function displaySnapshot(rows: ClassDayEvent[], guests: string[], venue: string, status: string, identity?: string): Applied {
  const days = rows.map(r => ({
    date: r.sessionDate, until: r.endDate, from: r.startTime, to: r.endTime, day: r.dayNumber,
    status: r.classStatus, code: r.courseCode, title: r.courseTitle, mode: r.classType,
    count: r.calendarLearners ?? r.numLearners, seats: r.provisionalBookingCount,
    tentative: r.tentativeBookings?.reduce((sum, b) => sum + b.quantity, 0) || 0,
    trainers: assignedTrainersOf(r.taggedTrainers).map(t => t.name).sort(),
    noSessions: !!r.noSessions,
  })).sort((a,b) => a.date.localeCompare(b.date));
  const addresses = normalizedGuests(guests);
  return { digest: basicHash([days, venue, status, identity, addresses]), status, identity,
    dates: days.map(d => d.date), guests: addresses };
}

const next = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0,10);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

// Registration sources overlap. Choose actual addresses, never assume the seat
// count is an email list. Only previously managed guests may subsequently leave.
async function runGuests(id: string, external: string) {
  const { rows } = await pool.query<{ email: string }>(`
    SELECT coalesce(nullif(trim(u.email),''),e.email) AS email FROM enrollment e
      LEFT JOIN app_user u ON u.id=e.user_id WHERE e.course_run_id=$1 AND ${classMemberSql('e')}
    UNION SELECT trainee_email FROM da_application WHERE course_run_id=$2
      AND (lower(trim(application_status))='confirm application' OR lower(trim(application_status)) LIKE 'confirmed%')
    UNION SELECT learner_email FROM ssg_enrolment_record WHERE course_run_id=$2
      AND lower(coalesce(status,'')) NOT IN ('withdrawn','cancelled','admin removed')
    UNION SELECT trainee_email FROM company_application WHERE course_run_id=$2
      AND ca_cancelled_at IS NULL AND coalesce(lower(auto_enrol_status),'') NOT IN ('withdrawn','cancelled')
  `, [id, external]);
  return rows.map(r => r.email);
}

export async function readProjection(change: Change): Promise<Projection | null> {
  const { booking_identity: order } = change;
  const key = order ? bookingClassKey(order.code, order.title, order.start) : change.class_key;
  if (key.startsWith('storefront:')) {
    const split = key.lastIndexOf(':');
    const row = (await pool.query(`SELECT snapshot, status, start_date::text AS first, end_date::text AS last
      FROM storefront_class WHERE site=$1 AND run_id=$2`, [key.slice(11,split),key.slice(split+1)])).rows[0];
    if (!row) throw Error('Storefront class unavailable');
    const c = row.snapshot;
    const removed = row.status === 'removed';
    if (!removed && !c.cancelled && row.last < today()) return null;
    const end = next(row.last);
    const rows = removed ? [] : adminClassDisplay(storefrontDayRows([c], row.first, end), row.first, end);
    const stored = removed ? 'Removed' : c.cancelled ? 'Cancelled' : c.confirmed ? 'Confirmed' : 'Pending';
    const status = removed || c.cancelled ? stored : rows[0]?.classStatus || 'hidden';
    return { key, rows, start: row.first, end: row.last, venue: c.venue, stored, mayRemove: true,
      snapshot: displaySnapshot(rows, rows.length ? storefrontGuests(c) : [], c.venue, status, c.classId) };
  }
  const booking = key.startsWith('class:');
  const run = booking ? null : (await pool.query(`SELECT cr.course_run_id, ${RUN_COURSE_CODE_SQL} AS code, cr.start_date::text AS first,
    coalesce(cr.end_date,cr.start_date)::text AS last, cr.class_status, cr.is_deleted,
    ${calendarWsqCourseSql('cr')} AS funded, ${calendarHasLearnersSql('cr')} AS registered,
    cr.venue_block, cr.venue_street, cr.venue_building, cr.venue_floor, cr.venue_unit, cr.venue_postal_code
    FROM course_run cr JOIN course c ON c.id=cr.course_id WHERE cr.id=$1`, [key])).rows[0];
  if (!booking && (!run || !run.funded)) return null;
  // The venue as every calendar, email and class page of the app writes it: the centre's own address, or the
  // client's premises. Never the bare SSG parts ("07, 85-87, Training room, 737715").
  const venue = run ? formatClassVenue(run, await getTenantDefaultClassVenue()) : '';
  const start = run?.first || change.booking_start;
  if (!start) throw Error('Calendar change lacks a class date');
  const end = run?.last || start;
  const stored = run?.class_status || change.saved_status;
  if (end < today() && !booking && stored !== 'Cancelled') return null;
  // Provisional orders can span several days even without planned sessions.
  if (booking && order && change.booking_start && order.end && order.end < today() && stored !== 'Cancelled') return null;
  const display = await loadAdminClassDays(start, next(end), 'upcoming', true);
  if (display.storefrontMissing) throw Error('Incomplete Admin Calendar');
  if (booking) {
    const match = display.events.find(r => r.calendarBookings?.some(b => b.key === key));
    // The provisional booking has become a native run. Use its full schedule and roster.
    if (match) return readProjection({ ...change, class_key: match.courseRunUuid, booking_identity: null });
    if (!display.events.some(r => r.courseRunUuid === key)) {
      // An unlinked company's final withdrawal no longer has a display row to
      // match. Resolve the previously applied run from its booking identity.
      const old = (await pool.query(`SELECT class_key FROM admin_calendar_applied
        WHERE snapshot->>'identity'=$1 AND class_key NOT LIKE '%:%' LIMIT 2`,[key])).rows;
      if (old.length > 1) throw Error('Ambiguous previous booking assignment');
      if (old.length) return readProjection({ ...change, class_key: old[0].class_key, booking_identity: null });
    }
  }
  const rows = display.events.filter(r => r.courseRunUuid === key && !r.cancelledBookingRun)
    .sort((a,b) => a.sessionDate.localeCompare(b.sessionDate));
  const first = rows[0];
  const last = first?.endDate || end;
  if (last < today() && stored !== 'Cancelled') return null;
  const status = stored === 'Cancelled' && !order ? 'Cancelled' : first?.classStatus || 'hidden';
  const identity = first && bookingClassKey(first.courseCode, first.courseTitle, first.runStart || start);
  const emails = first ? [
    ...(run ? await runGuests(key, run.course_run_id) : []),
    ...assignedTrainersOf(first.taggedTrainers).map(t => t.email || ''),
    ...(first.provisionalBookingContacts || []).map(c => c.email),
    ...(first.calendarBookings || []).flatMap(b => b.emails),
    ...(first.tentativeBookings || []).map(b => b.contactEmail),
  ] : [];
  // A missing session feed, provisional handoff or ended-class filter is not a withdrawal.
  const replaced = display.events.some(r => r.cancelledBookingRun?.uuid === key ||
    r.courseRunUuid !== key && r.displayOnly === 'booking' && r.sessionDate === start &&
    run && r.courseCode === run.code);
  return { key, rows, start, end: last, stored, venue,
    mayRemove: change.membership_change && !replaced && (!run || run.is_deleted || !run.registered),
    snapshot: displaySnapshot(rows, emails, venue, status, identity) };
}
