import type { Pool, PoolClient } from 'pg';
import { classMemberSql } from '../enrolment/classMembership';
import { calendarWsqCourseSql } from '../calendar/myCalendarRule';
import {
  type BookingTables, UPCOMING_SSG_ENROLMENTS_CTE,
  upcomingBookingsCteSql, upcomingLearnerCountsSql,
} from './upcomingClassLearners';

export interface ClassLearner {
  user_id?: string;
  full_name: string;
  email: string | null;
  tel?: string | null;
  sponsorship_type?: string | null;
  secondary_email?: string | null;
  nric?: string | null;
  enrolment_id?: string | null;
  grant_id?: string | null;
  grant_amount?: number | null;
  sf_claim_amount?: number | null;
  moveKey?: string;
  corporateSeat?: boolean;
  formSeat?: number;
}
interface LocalLearner extends ClassLearner {
  enrollment_uuid: string;
  enrolment_status: string | null;
}
interface Person {
  id: string;
  ref?: string | null;
  kind: 'personal' | 'company';
  name: string | null;
  phone?: string | null;
  email: string | null;
}
interface Booking {
  item: string;
  away?: number[] | null;
  seat_no?: number | null;
  intake_id: string | null;
  seats: number;
  quantity: number;
  company: boolean;
  name: string | null;
  email: string | null;
  phone: string | null;
  people: Person[] | null;
}
interface Official {
  ref: string;
  nric: string | null;
  email: string | null;
  name: string | null;
}
interface Breakdown {
  managed: boolean;
  pending_ids: string[];
  bookings: Booking[] | null;
  official_people: Official[] | null;
}

export function classRoster(rows: LocalLearner[], details: Breakdown) {
  const enrolled: ClassLearner[] = [], pending: ClassLearner[] = [];
  const pendingIds = new Set(details.pending_ids);
  const official = details.official_people || [];
  const normalized = (value?: string | null) => value?.trim().toLowerCase() || '';
  const matches = (row: ClassLearner, person: Official) => {
    if (row.enrolment_id && normalized(person.ref) === normalized(row.enrolment_id)) return true;
    if (row.nric && person.nric) return normalized(person.nric) === normalized(row.nric);
    return !!person.email && normalized(person.email) === normalized(row.email);
  };
  for (const { enrollment_uuid, enrolment_status, ...row } of rows) {
    const isPending = pendingIds.has(enrollment_uuid);
    const candidates = isPending ? [] : official.filter(person => matches(row, person));
    const ref = row.enrolment_id?.trim() || (candidates.length === 1 ? candidates[0].ref : null);
    const movable = details.managed && !/^(cancelled|canceled)$/i.test(enrolment_status || '') && (ref || candidates.length < 2);
    (isPending ? pending : enrolled).push({
      ...row, enrolment_id: ref || null,
      moveKey: movable ? 'enrollment/' + enrollment_uuid : undefined,
    });
  }
  // SSG can arrive before the local account. Show a single row across both mirrors.
  for (const person of official) {
    if (enrolled.some(row => matches(row, person))) continue;
    enrolled.push({ full_name: person.name || person.email || 'Name unavailable', nric: person.nric,
      email: person.email, enrolment_id: person.ref,
      moveKey: details.managed ? 'ssg/' + person.ref : undefined });
  }
  let corporate = 0;
  for (const booking of details.bookings || []) {
    // Submitted and covered learners use the first slots. The display number is
    // local to this list. A move always addresses the original item and slot.
    const away = new Set(booking.away);
    let slot = 0;
    let covered = booking.quantity - booking.seats - away.size;
    const nextSlot = () => {
      do { slot++; } while (away.has(slot));
      return slot;
    };
    if (!booking.seat_no) while (covered-- > 0) nextSlot();
    for (let i = 0; i < booking.seats; i++) {
      const seat = booking.seat_no ?? nextSlot();
      const person = booking.people?.[i];
      const company = person?.kind === 'company' || booking.company || booking.quantity > 1;
      const name = person?.name?.trim() || (!company && !person ? booking.name?.trim() : '');
      const corporateSeat = company && !name;
      let key: string | undefined;
      if (person) key = person.kind + '/' + person.id;
      else if (booking.intake_id && booking.quantity === 1 && !booking.seat_no) key = 'order/' + booking.intake_id;
      else if (corporateSeat && booking.item.startsWith('tentative:')) {
        key = 'tentative/' + booking.item.slice('tentative:'.length) + '/' + booking.quantity + '/' + seat;
      } else if (corporateSeat) key = 'seat/' + booking.item + '/' + seat;
      pending.push({
        full_name: name || (company ? 'Corporate booking ' + (++corporate) : 'Name pending'),
        email: person?.email || booking.email, tel: person?.phone || booking.phone,
        enrolment_id: person?.ref?.trim() || null,
        sponsorship_type: company ? 'Employer' : 'Individual',
        corporateSeat,
        formSeat: key?.startsWith('seat/') ? seat : undefined,
        moveKey: details.managed && (name || corporateSeat) ? key : undefined,
      });
    }
  }
  return { enrolled, pending };
}

export function classBreakdownSql(tables: BookingTables) {
  return `WITH candidate_runs AS (SELECT id, course_run_id, start_date FROM course_run WHERE id = $1),
    ${UPCOMING_SSG_ENROLMENTS_CTE}, ${upcomingBookingsCteSql(tables, true)}
    SELECT ${calendarWsqCourseSql('cr')} AS managed, learners.pending_ids, learners.bookings,
      (SELECT jsonb_agg(person) FROM (
        SELECT o.ref, COALESCE(max(o.email), max(se.raw_data#>>'{trainee,email,full}')) AS email, max(o.nric) AS nric,
               COALESCE(max(sr.learner_name), max(se.trainee_name)) AS name
          FROM jsonb_to_recordset(learners.official_people) o(ref text, nric text, email text)
          LEFT JOIN ssg_enrolment_record sr ON sr.enrolment_reference = o.ref AND sr.course_run_id = cr.course_run_id
          LEFT JOIN ssg_enrolments se ON se.enrolment_id = o.ref AND se.course_run_id = cr.course_run_id
         GROUP BY o.ref ORDER BY o.ref
      ) person) AS official_people
    FROM course_run cr JOIN course c ON c.id = cr.course_id
    ${upcomingLearnerCountsSql(tables, true)} WHERE cr.id = $1`;
}

export async function loadClassRoster(db: Pool | PoolClient, run: string, tables: BookingTables, rows?: LocalLearner[]) {
  const { rows: [details] } = await db.query<Breakdown>(classBreakdownSql(tables), [run]);
  if (!details) return { enrolled: [], pending: [] };
  // The move handler rechecks the same list under lock, without loading financial details.
  if (!rows) rows = (await db.query<LocalLearner>(`SELECT e.id AS enrollment_uuid, e.user_id, e.enrolment_status,
      e.enrolment_id, u.full_name, u.email, COALESCE(NULLIF(e.nric,''),lp.nric) AS nric
      FROM enrollment e JOIN app_user u ON u.id = e.user_id LEFT JOIN learner_profile lp ON lp.user_id = u.id
      WHERE e.course_run_id = $1 AND ${classMemberSql('e')} FOR UPDATE OF e`, [run])).rows;
  return classRoster(rows, details);
}
