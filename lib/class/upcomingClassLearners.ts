import { classMemberSql } from '../enrolment/classMembership';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';

export interface BookingTables {
  orderIntake: boolean;
  legacyReceipts: boolean;
  personalOrderLinks: boolean;
  companyOrderLinks: boolean;
  tentativeBookings: boolean;
  seatMoves?: boolean;
}

export const BOOKING_TABLES_SQL = `to_regclass('public.order_intake') IS NOT NULL AS "orderIntake",
  to_regclass('public.mms_calendar_receipt') IS NOT NULL AS "legacyReceipts",
  to_regclass('public.tentative_class_booking') IS NOT NULL AS "tentativeBookings",
  to_regclass('public.corporate_booking_seat') IS NOT NULL AS "seatMoves",
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.enrolment_detail_request')
          AND attname = 'order_intake_id' AND NOT attisdropped) AS "personalOrderLinks",
  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.company_application')
          AND attname = 'order_intake_id' AND NOT attisdropped) AS "companyOrderLinks"`;

const normalizedTitle = (column: string) => String.raw`lower(btrim(regexp_replace(
  regexp_replace(btrim(normalize(${column}, NFKC)),
    '^(\*+\s*|Day\s+[0-9]+\s*-\s*|\[(VIRTUAL|HYBRID|PHYSICAL|EXTERNAL)\]\s*|(WSQ|CASL|IBF)\s*-\s*)+', '', 'i'),
  '\s+', ' ', 'g')))`;

/** A submitted learner can change runs without moving the rest of a group order. */
export function splitBookingSql(tables: BookingTables, contacts = true) {
  if (!tables.orderIntake) return '';
  const people = [
    tables.personalOrderLinks && `SELECT r.id, 'personal' AS kind, r.order_intake_id, r.course_run_uuid,
      ${contacts ? 'r.trainee_name AS name, r.email, r.contact_number AS phone,' : ''} r.enrolment_ref AS ref
      FROM enrolment_detail_request r WHERE r.status <> 'dismissed' AND r.order_intake_id IS NOT NULL`,
    tables.companyOrderLinks && `SELECT a.id, 'company' AS kind, a.order_intake_id, cr.id AS course_run_uuid,
      ${contacts ? "COALESCE(NULLIF(a.trainee_full_name,''),to_jsonb(a)->>'trainee_name') AS name, a.trainee_email AS email, a.trainee_phone AS phone," : ''}
      a.enrolment_id AS ref
      FROM company_application a JOIN course_run cr ON cr.course_run_id = a.course_run_id
      WHERE a.order_intake_id IS NOT NULL AND to_jsonb(a)->>'ca_cancelled_at' IS NULL`,
  ].filter(Boolean).join(' UNION ALL ');
  return people ? `SELECT p.*, o.course_code, o.course_title ${contacts ? ', o.buyer_email' : ''}
    FROM (${people}) p JOIN order_intake o ON o.id = p.order_intake_id
    WHERE o.course_run_uuid <> p.course_run_uuid AND o.source = 'ai-mms'
      AND o.cancelled_at IS NULL AND o.state NOT IN ('cancelled','skipped')` : '';
}

/** An intake row supersedes its older receipt. An unnamed seat stays tied to the sales item across that transition. */
export function activeBookingsSql({ orderIntake, legacyReceipts, seatMoves }: BookingTables, details = false, contacts = true): string {
  const intake = orderIntake ? `
    SELECT o.id AS intake_id, o.course_run_uuid::text AS run_uuid, o.external_run_id AS run_id,
           o.course_code, o.course_title, o.start_date::text AS start_date,
           ${contacts ? 'lower(btrim(o.buyer_email))' : 'NULL::text'} AS email, greatest(o.quantity, 1) AS seats,
           o.order_item_id AS item_id,
           o.state = 'enrolled' AS completed
           ${details ? `, o.buyer_name AS name, o.buyer_phone AS phone, o.sponsorship = 'company' OR o.form_kind = 'company' AS company,
             o.order_item_id::text AS item` : ''}
      FROM order_intake o
     WHERE o.source = 'ai-mms' AND o.cancelled_at IS NULL
       AND o.state NOT IN ('cancelled', 'skipped')
       ${legacyReceipts ? `AND NOT EXISTS (SELECT 1 FROM latest_receipts m WHERE m.item_id = o.order_item_id
         AND m.receipt->>'sourceStatus' = 'Cancelled'
         AND m.source_modified_at >= COALESCE(o.source_payload->>'modifiedAt', ''))` : ''}` : '';
  const legacy = legacyReceipts ? `
    SELECT NULL::uuid AS intake_id, m.result#>>'{class,lmsRunId}' AS run_uuid,
           CASE WHEN m.receipt#>>'{facts,currentAssignment,schedule,startDate}' IS NULL
                THEN m.receipt->>'externalRunId' END AS run_id,
           m.receipt->>'courseCode' AS course_code, m.receipt->>'courseTitle' AS course_title,
           COALESCE(m.receipt#>>'{facts,currentAssignment,schedule,startDate}', m.receipt->>'startDate') AS start_date,
           ${contacts ? "lower(btrim(m.receipt#>>'{person,email}'))" : 'NULL::text'} AS email,
           CASE WHEN m.receipt#>>'{facts,quantity}' ~ '^[0-9]{1,8}([.][0-9]+)?$'
                THEN greatest(round((m.receipt#>>'{facts,quantity}')::numeric)::int, 1) ELSE 1 END AS seats,
           m.item_id AS item_id, false AS completed
           ${details ? `, m.receipt#>>'{person,name}' AS name, NULL::text AS phone,
             COALESCE(m.receipt#>>'{facts,sponsorship}',m.receipt#>>'{facts,deliveryLabels,Sponsorship}','')
               ~* 'employer|company|corporate' AS company, m.item_id::text AS item` : ''}
      FROM latest_receipts m
     WHERE m.receipt->>'sourceStatus' = 'Received'
       AND upper(btrim(m.receipt->>'courseCode')) LIKE 'TGS-%'
       ${orderIntake ? `AND NOT EXISTS (SELECT 1 FROM order_intake o WHERE o.source = 'ai-mms' AND o.order_item_id = m.item_id)` : ''}` : '';
  const sources = [intake, legacy].filter(Boolean).join('\nUNION ALL\n');
  return `${legacyReceipts ? `latest_receipts AS MATERIALIZED (
    SELECT DISTINCT ON (item_id) item_id, receipt, result, source_modified_at
      FROM mms_calendar_receipt ORDER BY item_id, source_modified_at DESC, updated_at DESC, scope
  ), ` : ''}active_bookings AS MATERIALIZED (
    ${sources || `SELECT NULL::uuid AS intake_id, NULL::text AS run_uuid, NULL::text AS run_id,
      NULL::text AS course_code, NULL::text AS course_title, NULL::text AS start_date, NULL::text AS email,
      0 AS seats, NULL::bigint AS item_id, false AS completed
      ${details ? ', NULL::text AS name, NULL::text AS phone, false AS company, NULL::text AS item' : ''} WHERE false`}
  )${seatMoves ? `, moved_seats AS MATERIALIZED (
    SELECT b.*, s.seat_no, s.original_run, s.target_run
      FROM corporate_booking_seat s JOIN active_bookings b ON b.item_id = s.item_id
      JOIN course_run original ON original.id = s.original_run
     WHERE s.application_id IS NULL AND s.seat_no <= b.seats
       AND original.start_date::text = b.start_date
  )` : ''}`;
}

export function upcomingBookingsCteSql(tables: BookingTables, details = false): string {
  return `${activeBookingsSql(tables, details)}, bookings_by_run AS MATERIALIZED (
    SELECT b.*, matched.id AS course_run_uuid
      FROM active_bookings b
      CROSS JOIN LATERAL (
        SELECT r.id FROM course_run r JOIN course course_match ON course_match.id = r.course_id
         WHERE r.is_deleted IS NOT TRUE
           AND r.start_date = CASE WHEN pg_input_is_valid(b.start_date, 'date') THEN b.start_date::date END
           AND (
             r.id = CASE WHEN pg_input_is_valid(b.run_uuid, 'uuid') THEN b.run_uuid::uuid END
             OR (upper(btrim(b.course_code)) IN (upper(btrim(course_match.course_code)), upper(btrim(course_match.new_course_code)))
                 AND (r.course_run_id = b.run_id OR ${normalizedTitle('course_match.title')} = ${normalizedTitle('b.course_title')}))
           )
         ORDER BY (r.id::text IS NOT DISTINCT FROM b.run_uuid) DESC,
                  (r.course_run_id IS NOT DISTINCT FROM b.run_id) DESC, r.created_at, r.id
         LIMIT 1
      ) matched
     WHERE b.start_date BETWEEN (SELECT min(start_date)::text FROM candidate_runs)
                            AND (SELECT max(start_date)::text FROM candidate_runs)
  )`;
}

const activeEnrolment = (column: string) =>
  `lower(btrim(COALESCE(${column}, ''))) NOT IN ('cancelled', 'canceled', 'withdrawn', 'admin removed')`;

/** Read each SSG mirror once for the candidate runs, including on tenants without run indexes. */
export const UPCOMING_SSG_ENROLMENTS_CTE = `mirrored_enrolments AS MATERIALIZED (
  SELECT s.course_run_id, upper(btrim(s.enrolment_id)) AS ref,
         NULLIF(upper(btrim(s.trainee_nric)), '') AS nric, NULL::text AS email,
         NULLIF(upper(btrim(s.raw_data#>>'{trainee,employer,uen}')), '') AS employer_uen
    FROM ssg_enrolments s
   WHERE s.course_run_id IN (SELECT course_run_id FROM candidate_runs)
     AND ${activeEnrolment('s.enrolment_status')} AND NULLIF(btrim(s.enrolment_id), '') IS NOT NULL
  UNION ALL
  SELECT s.course_run_id, upper(btrim(s.enrolment_reference)), NULLIF(upper(btrim(s.learner_nric)), ''), lower(btrim(s.learner_email)),
         NULLIF(upper(btrim(s.raw_data#>>'{trainee,employer,uen}')), '')
    FROM ssg_enrolment_record s
   WHERE s.course_run_id IN (SELECT course_run_id FROM candidate_runs)
     AND ${activeEnrolment('s.status')} AND NULLIF(btrim(s.enrolment_reference), '') IS NOT NULL
)`;

/** Counts for an upcoming class, reading its roster, deduplicated TPGateway references and booked seats. */
export function upcomingLearnerCountsSql(tables: BookingTables, details = false): string {
  const { personalOrderLinks, companyOrderLinks, tentativeBookings } = tables;
  const split = splitBookingSql(tables);
  const needsSsgEnrolment = `${currentCourseCodeSql('c')} ILIKE 'TGS-%'`;
  const orderLearners = [
    personalOrderLinks && `SELECT lower(btrim(r.email)) AS email, r.enrolment_ref AS ref,
                                  r.enrollment_uuid AS roster_id, (r.status = 'dismissed' OR r.course_run_uuid <> cr.id) AS removed
                                  ${details ? ", r.id, 'personal' AS kind, r.trainee_name AS name, r.contact_number AS phone" : ''}
                             FROM enrolment_detail_request r WHERE r.order_intake_id = b.intake_id`,
    companyOrderLinks && `SELECT lower(btrim(a.trainee_email)) AS email, a.enrolment_id AS ref,
                                 NULL::uuid AS roster_id, (to_jsonb(a)->>'ca_cancelled_at' IS NOT NULL OR COALESCE(NULLIF(a.course_run_id,''),cr.course_run_id) <> cr.course_run_id) AS removed
                                 ${details ? ", a.id, 'company' AS kind, COALESCE(NULLIF(a.trainee_full_name,''),to_jsonb(a)->>'trainee_name') AS name, a.trainee_phone AS phone" : ''}
                            FROM company_application a WHERE a.order_intake_id = b.intake_id`,
  ].filter(Boolean).join('\nUNION ALL\n');

  return `CROSS JOIN LATERAL (
    WITH roster AS MATERIALIZED (
      SELECT e.id, NULLIF(upper(btrim(e.enrolment_id)), '') AS ref,
             NULLIF(upper(btrim(e.nric)), '') AS nric,
             lower(COALESCE(NULLIF(btrim(e.email), ''), btrim(u.email))) AS email,
             NULLIF(upper(btrim(e.raw_data#>>'{trainee,employer,uen}')), '') AS employer_uen,
             ${classMemberSql('e')} AS member, ${activeEnrolment('e.enrolment_status')} AS active
        FROM enrollment e LEFT JOIN app_user u ON u.id = e.user_id
       WHERE e.course_run_id = cr.id
    ), official AS MATERIALIZED (
      SELECT ref, nric, email, employer_uen FROM roster WHERE active AND ref IS NOT NULL
      UNION ALL
      SELECT s.ref, s.nric, s.email, s.employer_uen FROM mirrored_enrolments s WHERE s.course_run_id = cr.course_run_id
        AND NOT EXISTS (SELECT 1 FROM roster WHERE ref = s.ref AND NOT active)
    ), outstanding AS (
      SELECT CASE WHEN b.completed AND covered.seats = 0 THEN 0
                  ELSE greatest(b.seats - covered.seats - cardinality(away.numbers), 0) END AS seats
             ${details ? `, b.intake_id, b.name, b.phone, b.email, b.company, b.seats AS quantity, b.item,
               ${orderLearners ? 'submitted.people' : 'NULL::jsonb'} AS people,
               away.numbers AS away, NULL::int AS seat_no` : ''}
      FROM bookings_by_run b
      CROSS JOIN LATERAL (SELECT ${tables.seatMoves ? `ARRAY(SELECT seat_no FROM moved_seats m
        WHERE m.item_id = b.item_id AND m.original_run = cr.id)` : 'ARRAY[]::int[]'} AS numbers) away
      ${orderLearners ? `CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE consumed) AS seats
          ${details ? `, jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'name', name, 'email', email, 'phone', phone, 'ref', ref)
                                ORDER BY id) FILTER (WHERE NOT consumed) AS people` : ''}
        FROM (
          SELECT p.*, p.removed
             OR EXISTS (SELECT 1 FROM roster r WHERE r.id = p.roster_id OR r.ref = upper(btrim(p.ref)) OR r.email = p.email)
             OR EXISTS (SELECT 1 FROM official s WHERE s.ref = upper(btrim(p.ref)) OR s.email = p.email) AS consumed
          FROM (${orderLearners}) p
        ) people
      ) submitted` : ''}
      CROSS JOIN LATERAL (SELECT greatest(
        ${orderLearners ? 'submitted.seats' : '0'},
        CASE WHEN NULLIF(b.email, '') IS NOT NULL AND (
          EXISTS (SELECT 1 FROM roster r WHERE r.email = b.email)
          OR EXISTS (SELECT 1 FROM official s WHERE s.email = b.email)
        ) THEN 1 ELSE 0 END
      ) AS seats) covered
      WHERE b.course_run_uuid = cr.id
      ${tables.seatMoves ? `UNION ALL
        SELECT 1 ${details ? ', m.intake_id, m.name, m.phone, m.email, true, m.seats, m.item, NULL::jsonb, NULL::int[], m.seat_no' : ''}
        FROM moved_seats m WHERE m.target_run = cr.id` : ''}
      ${split ? `UNION ALL
        SELECT 1 ${details ? `, p.order_intake_id, p.name, p.phone, p.email, p.kind = 'company', 1, p.id::text,
            jsonb_build_array(jsonb_build_object('id', p.id, 'kind', p.kind, 'name', p.name, 'email', p.email, 'phone', p.phone, 'ref', p.ref)),
            NULL::int[], NULL::int` : ''}
        FROM (${split}) p WHERE p.course_run_uuid = cr.id
          AND NOT EXISTS (SELECT 1 FROM roster r WHERE r.ref = upper(btrim(p.ref)) OR r.email = lower(btrim(p.email)))
          AND NOT EXISTS (SELECT 1 FROM official s WHERE s.ref = upper(btrim(p.ref)) OR s.email = lower(btrim(p.email)))` : ''}
      ${tentativeBookings ? `UNION ALL
        SELECT least(company.quantity, greatest(company.running_total - (SELECT count(DISTINCT o.ref)
          FROM official o WHERE o.employer_uen = company.uen), 0))
          ${details ? `, NULL::uuid, NULL::text, contact_phone, contact_email, true, company.quantity,
             'tentative:' || company.id, NULL::jsonb, NULL::int[], NULL::int` : ''}
        FROM (SELECT b.*, NULLIF(upper(btrim(b.company_uen)), '') AS uen,
                     sum(b.quantity) OVER (PARTITION BY upper(btrim(b.company_uen)) ORDER BY b.created_at, b.id) AS running_total
                FROM tentative_class_booking b WHERE b.course_run_uuid = cr.id) company` : ''}
    ), pending AS (
      SELECT r.id FROM roster r WHERE ${needsSsgEnrolment} AND r.member AND NOT EXISTS (
        SELECT 1 FROM official s WHERE s.ref = r.ref OR s.email = r.email OR s.nric = r.nric
      )
    )
    SELECT (SELECT count(*)::int FROM roster) AS roster_count,
           CASE WHEN ${needsSsgEnrolment}
                THEN (SELECT count(DISTINCT COALESCE(nric, email, ref))::int FROM (
                  SELECT ref, max(nric) AS nric, max(NULLIF(email, '')) AS email FROM official GROUP BY ref
                ) official_people)
                ELSE (SELECT count(*)::int FROM roster WHERE member) END AS enrolled,
           (SELECT COALESCE(sum(seats), 0)::int FROM outstanding) + (SELECT count(*)::int FROM pending) AS provisional
           ${details ? `, ARRAY(SELECT id FROM pending) AS pending_ids,
             (SELECT jsonb_agg(o ORDER BY item, seat_no) FROM outstanding o WHERE seats > 0) AS bookings,
             (SELECT jsonb_agg(s) FROM official s) AS official_people` : ''}
  ) learners`;
}
