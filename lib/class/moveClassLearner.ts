import type { Pool, PoolClient } from 'pg';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { calendarWsqCourseSql } from '../calendar/myCalendarRule';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';
import { BOOKING_TABLES_SQL, type BookingTables } from './upcomingClassLearners';
import { loadClassRoster, type ClassLearner } from './classRoster';

export class MoveConflict extends Error {}

interface Run {
  id: string;
  code: string;
  start: string;
  end: string;
  title: string;
  courseCode: string;
}
export interface LearnerMove {
  source: Run;
  target: Run;
  email: string;
  keepSourceGuest: boolean;
}
interface MoveServices {
  attended: (run: string, row: ClassLearner) => Promise<boolean>;
  repoint: (ref: string, run: string) => Promise<{ ok: boolean; message?: string }>;
}

async function moveSeat(db: PoolClient, tables: BookingTables, from: string, to: string, key: string) {
  const [kind, item, number] = key.split('/');
  if (kind === 'tentative') {
    // Retain the booking's contact and UEN, even if this employer has other bookings.
    const result = await db.query(`UPDATE tentative_class_booking
      SET quantity = greatest(quantity - 1, 1), course_run_uuid = CASE WHEN quantity = 1 THEN $3 ELSE course_run_uuid END
      WHERE id = $1 AND course_run_uuid = $2 AND quantity = $4`, [item, from, to, number]);
    if (!result.rowCount) throw new MoveConflict('This booking changed. Refresh the list.');
    if (Number(number) > 1) await db.query(`INSERT INTO tentative_class_booking
        (id, course_run_uuid, company_name, company_uen, contact_name, contact_email, contact_phone, quantity, created_by)
      SELECT gen_random_uuid(), $2, company_name, company_uen, contact_name, contact_email, contact_phone, 1, created_by
        FROM tentative_class_booking WHERE id = $1`, [item, to]);
    return;
  }
  if (!tables.seatMoves) {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('corporate_booking_seat_schema'))");
    await db.query(await readFile(path.join(process.cwd(), 'database/migrations/corporate_booking_seat.sql'), 'utf8'));
  }
  const { rows: [existing] } = await db.query(`SELECT original_run, target_run, application_id
    FROM corporate_booking_seat WHERE item_id = $1 AND seat_no = $2 FOR UPDATE`, [item, number]);
  if (existing && (existing.target_run !== from || existing.application_id))
    throw new MoveConflict('This seat changed. Refresh the list.');
  if (existing?.original_run === to) {
    await db.query('DELETE FROM corporate_booking_seat WHERE item_id = $1 AND seat_no = $2', [item, number]);
  } else if (existing) {
    await db.query('UPDATE corporate_booking_seat SET target_run = $3, updated_at = now() WHERE item_id = $1 AND seat_no = $2',
      [item, number, to]);
  } else {
    await db.query(`INSERT INTO corporate_booking_seat (item_id, seat_no, original_run, target_run)
      VALUES ($1, $2, $3, $4)`, [item, number, from, to]);
  }
}

async function moveLinks(db: PoolClient, tables: BookingTables, source: Run, target: Run,
  learner: ClassLearner, kind: string, id: string) {
  const ref = learner.enrolment_id || null;
  const orders = new Set<string>();
  if (kind === 'order') orders.add(id);
  const recordLinks = (links: { order_id: string | null }[], required: boolean) => {
    if (required && links.length !== 1) throw new MoveConflict('The application changed. Refresh the list.');
    for (const link of links) if (link.order_id) orders.add(link.order_id);
  };
  const personal = await db.query(`UPDATE enrolment_detail_request SET course_run_uuid = $2, updated_at = now()
    WHERE course_run_uuid = $1 AND status <> 'dismissed' AND
      (id = $3 OR enrollment_uuid = $4 OR enrolment_ref = $5)
    RETURNING ${tables.personalOrderLinks ? 'order_intake_id' : 'NULL'} AS order_id`,
    [source.id, target.id, kind === 'personal' ? id : null, kind === 'enrollment' ? id : null, ref]);
  recordLinks(personal.rows, kind === 'personal');

  const company = await db.query(`UPDATE company_application a SET course_run_id = $2,
      course_start_date = to_char($3::date,'DD-MM-YYYY'), updated_at = now()
    WHERE course_run_id = $1 AND to_jsonb(a)->>'ca_cancelled_at' IS NULL
      AND (id = $4 OR enrolment_id = $5 OR to_jsonb(a)->>'native_enrollment_id' = $6)
    RETURNING ${tables.companyOrderLinks ? 'order_intake_id' : 'NULL'} AS order_id`,
    [source.code, target.code, target.start, kind === 'company' ? id : null, ref,
      kind === 'enrollment' ? id : null]);
  recordLinks(company.rows, kind === 'company');
  if (ref) {
    await db.query(`UPDATE da_application SET course_run_id = $2, course_start_date = $3,
        course_end_date = $4, updated_at = now() WHERE course_run_id = $1 AND enrolment_id = $5`,
      [source.code, target.code, target.start, target.end, ref]);
  }
  // Only a one-seat order follows the learner. A group's other seats and contact stay put.
  if (tables.orderIntake) {
    // A personal purchase can already be on the roster before its form has been linked.
    if (!orders.size && learner.email && kind === 'enrollment') {
      const candidates = await db.query(`SELECT id FROM order_intake
        WHERE course_run_uuid = $1 AND quantity = 1 AND sponsorship = 'self'
          AND lower(trim(buyer_email)) = lower(trim($2)) AND cancelled_at IS NULL
          AND state NOT IN ('cancelled','skipped') LIMIT 2 FOR UPDATE`, [source.id, learner.email]);
      if (candidates.rowCount === 1) orders.add(candidates.rows[0].id);
    }
    const result = await db.query(`UPDATE order_intake SET course_run_uuid = $2, external_run_id = $3,
        start_date = $4, end_date = $5, date_label = NULL, updated_at = now()
      WHERE (course_run_uuid = $1 OR course_run_uuid IS NULL) AND start_date = $6
        AND quantity = 1 AND cancelled_at IS NULL AND state NOT IN ('cancelled','skipped')
        AND id = ANY($7::uuid[])`,
      [source.id, target.id, target.code, target.start, target.end, source.start, [...orders]]);
    if (kind === 'order' && !result.rowCount) throw new MoveConflict('The booking changed. Refresh the list.');
  }
}

/** Lock both runs in the same order for competing moves. Stage local writes first so a
 * conflict cannot occur after the external update. A TPG refusal rolls back all writes. */
export async function moveClassLearner(pool: Pool, from: string, to: string, key: string, services: MoveServices): Promise<LearnerMove> {
  const db = await pool.connect();
  let repointed = false;
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL jit = off');
    const { rows: runs } = await db.query<Run>(`SELECT cr.id, cr.course_run_id AS code, cr.start_date::text AS start,
        cr.end_date::text AS end, c.title, ${currentCourseCodeSql('c')} AS "courseCode"
      FROM course_run cr JOIN course c ON c.id = cr.course_id
      WHERE cr.id IN ($1,$2) AND cr.course_id = (SELECT course_id FROM course_run WHERE id = $1)
        AND cr.is_deleted IS NOT TRUE AND ${calendarWsqCourseSql('cr')}
        AND (cr.id = $1 OR (cr.start_date >= (now() AT TIME ZONE 'Asia/Singapore')::date
          AND cr.class_status IS DISTINCT FROM 'Cancelled' AND cr.course_run_id NOT LIKE 'STAGED-%'))
      ORDER BY cr.id FOR UPDATE OF cr`, [from, to]);
    const source = runs.find(r => r.id === from), target = runs.find(r => r.id === to);
    if (!source || !target || source.start === target.start || source.code === target.code)
      throw new MoveConflict('Choose another active, upcoming run of the same course.');

    const { rows: [tables] } = await db.query<BookingTables>(`SELECT ${BOOKING_TABLES_SQL}`);
    const current = await loadClassRoster(db, from, tables);
    const learner = [...current.enrolled, ...current.pending].find(row => row.moveKey === key);
    if (!learner) throw new MoveConflict('The learner is no longer available on this run. Refresh the list.');
    const [kind, id] = key.split('/');
    const email = learner.email?.trim().toLowerCase() || '';
    const ref = learner.enrolment_id || null;
    // A company contact may represent several seats. It is not a learner identity.
    if (!learner.corporateSeat || ref) {
      const destination = await loadClassRoster(db, to, tables);
      if ([...destination.enrolled, ...destination.pending].some(other =>
        (learner.user_id && learner.user_id === other.user_id) || (ref && ref === other.enrolment_id) ||
        (learner.nric && learner.nric.toUpperCase() === other.nric?.toUpperCase()) ||
        (!other.corporateSeat && email && email === other.email?.trim().toLowerCase() && (other.moveKey || other.user_id))))
        throw new MoveConflict('This learner is already on the selected run.');
      if (await services.attended(from, learner)) throw new MoveConflict('This learner has attendance on the original run.');
    }

    if (kind === 'enrollment') {
      const result = await db.query(`UPDATE enrollment SET course_run_id = $2, updated_at = now(),
          raw_data = COALESCE(raw_data, '{}'::jsonb) || jsonb_build_object('movedToRun', $2::uuid)
        WHERE id = $1 AND course_run_id = $3 RETURNING user_id`, [id, to, from]);
      if (!result.rowCount) throw new MoveConflict('The enrollment changed. Refresh the list.');
      const user = result.rows[0].user_id;
      await db.query(`INSERT INTO course_attendance (session_id, nric, user_id, is_present, updated_at)
        SELECT id, $2, $3, false, now() FROM course_session WHERE course_run_id = $1 AND deleted IS NOT TRUE
        ON CONFLICT (session_id, nric) DO NOTHING`, [to, learner.nric || '_uid_' + user, user]);
      await db.query('UPDATE app_user SET courses_updated_at = now() WHERE id = $1', [user]);
    }
    if (kind === 'seat' || kind === 'tentative') await moveSeat(db, tables, from, to, key);
    else await moveLinks(db, tables, source, target, learner, kind, id);
    const shared = await db.query(`SELECT 1 FROM course_run_trainer WHERE course_run_id = $1 AND lower(trim(trainer_email)) = $2
      UNION ALL SELECT 1 FROM course_run WHERE id = $1 AND lower(trim(tpg_assigned_trainer_email)) = $2
      ${tables.orderIntake ? `UNION ALL SELECT 1 FROM order_intake WHERE course_run_uuid = $1
        AND lower(trim(buyer_email)) = $2 AND cancelled_at IS NULL AND state NOT IN ('cancelled','skipped')
        AND order_item_id IS DISTINCT FROM $3::bigint` : ''}
      LIMIT 1`, tables.orderIntake ? [from, email, kind === 'seat' ? id : null] : [from, email]);
    const keepSourceGuest = !!shared.rowCount || [...current.enrolled, ...current.pending].some(row =>
      row !== learner && row.email?.trim().toLowerCase() === email);
    if (ref) {
      if (!/^ENR-[A-Z0-9-]+$/i.test(ref) || !/^\d+$/.test(target.code))
        throw new MoveConflict('Check the enrollment reference and target SSG run ID before moving.');
      await db.query(`UPDATE ssg_enrolment_record SET course_run_id = $2, start_date = $3, updated_at = now()
        WHERE course_run_id = $1 AND enrolment_reference = $4`, [source.code, target.code, target.start, ref]);
      await db.query('UPDATE ssg_enrolments SET course_run_id = $2 WHERE course_run_id = $1 AND enrolment_id = $3',
        [source.code, target.code, ref]);
      const result = await services.repoint(ref, target.code);
      if (!result.ok) throw new MoveConflict(result.message || 'TPGateway could not move the enrollment.');
      repointed = true;
    }
    await db.query('COMMIT');
    return { source, target, email, keepSourceGuest };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    if (repointed) throw new MoveConflict('TPGateway accepted the move but TMS could not confirm it. Check both runs before retrying.');
    if ((error as { code?: string }).code === '23505') throw new MoveConflict('A record for this learner already exists on that run.');
    throw error;
  } finally {
    db.release();
  }
}
