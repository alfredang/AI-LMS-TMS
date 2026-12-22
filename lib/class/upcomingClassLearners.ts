import { classMemberSql } from '../enrolment/classMembership';
import { currentCourseCodeSql } from '../google-drive/classFolderRule';

interface BookingTables {
  orderIntake: boolean;
  legacyReceipts: boolean;
  personalOrderLinks: boolean;
  companyOrderLinks: boolean;
  tentativeBookings: boolean;
}

const normalizedTitle = (column: string) => String.raw`lower(btrim(regexp_replace(
  regexp_replace(btrim(normalize(${column}, NFKC)),
    '^(\*+\s*|Day\s+[0-9]+\s*-\s*|\[(VIRTUAL|HYBRID|PHYSICAL|EXTERNAL)\]\s*|(WSQ|CASL|IBF)\s*-\s*)+', '', 'i'),
  '\s+', ' ', 'g')))`;

/** One active booking per sales item, assigned to one TMS run. An intake row supersedes its older receipt. */
export function upcomingBookingsCteSql({ orderIntake, legacyReceipts }: BookingTables): string {
  const intake = orderIntake ? `
    SELECT o.id AS intake_id, o.course_run_uuid::text AS run_uuid, o.external_run_id AS run_id,
           o.course_code, o.course_title, o.start_date::text AS start_date,
           lower(btrim(o.buyer_email)) AS email, greatest(o.quantity, 1) AS seats,
           o.state = 'enrolled' AS completed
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
           lower(btrim(m.receipt#>>'{person,email}')) AS email,
           CASE WHEN m.receipt#>>'{facts,quantity}' ~ '^[0-9]{1,8}([.][0-9]+)?$'
                THEN greatest(round((m.receipt#>>'{facts,quantity}')::numeric)::int, 1) ELSE 1 END AS seats,
           false AS completed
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
      0 AS seats, false AS completed WHERE false`}
  ), bookings_by_run AS MATERIALIZED (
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
export function upcomingLearnerCountsSql({ personalOrderLinks, companyOrderLinks, tentativeBookings }: BookingTables): string {
  const needsSsgEnrolment = `${currentCourseCodeSql('c')} ILIKE 'TGS-%'`;
  const orderLearners = [
    personalOrderLinks && `SELECT lower(btrim(r.email)) AS email, r.enrolment_ref AS ref,
                                  r.enrollment_uuid AS roster_id, r.status = 'dismissed' AS removed
                             FROM enrolment_detail_request r WHERE r.order_intake_id = b.intake_id`,
    companyOrderLinks && `SELECT lower(btrim(a.trainee_email)) AS email, a.enrolment_id AS ref,
                                 NULL::uuid AS roster_id, to_jsonb(a)->>'ca_cancelled_at' IS NOT NULL AS removed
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
    ), booked AS (
      -- Submitted learners already on the roster or in SSG consume booked seats. Older bookings only have a contact email.
      SELECT COALESCE(SUM(CASE WHEN b.completed AND covered.seats = 0 THEN 0
                              ELSE greatest(b.seats - covered.seats, 0) END), 0)::int AS seats
      FROM bookings_by_run b
      CROSS JOIN LATERAL (SELECT greatest(
        ${orderLearners ? `(SELECT count(*) FROM (${orderLearners}) matched_learner
          WHERE matched_learner.removed
             OR EXISTS (SELECT 1 FROM roster r WHERE r.id = matched_learner.roster_id
                          OR r.ref = upper(btrim(matched_learner.ref)) OR r.email = matched_learner.email)
             OR EXISTS (SELECT 1 FROM official s WHERE s.ref = upper(btrim(matched_learner.ref)) OR s.email = matched_learner.email)
        )` : '0'},
        CASE WHEN NULLIF(b.email, '') IS NOT NULL AND (
          EXISTS (SELECT 1 FROM roster r WHERE r.email = b.email)
          OR EXISTS (SELECT 1 FROM official s WHERE s.email = b.email)
        ) THEN 1 ELSE 0 END
      ) AS seats) covered
      WHERE b.course_run_uuid = cr.id
    )
    SELECT (SELECT count(*)::int FROM roster) AS roster_count,
           CASE WHEN ${needsSsgEnrolment}
                THEN (SELECT count(DISTINCT COALESCE(nric, email, ref))::int FROM (
                  SELECT ref, max(nric) AS nric, max(NULLIF(email, '')) AS email FROM official GROUP BY ref
                ) official_people)
                ELSE (SELECT count(*)::int FROM roster WHERE member) END AS enrolled,
           booked.seats ${tentativeBookings ? `+ COALESCE((
             SELECT SUM(greatest(company.seats - (SELECT count(DISTINCT o.ref)
                       FROM official o WHERE o.employer_uen = company.uen), 0))::int
               FROM (SELECT NULLIF(upper(btrim(b.company_uen)), '') AS uen, SUM(b.quantity) AS seats
                       FROM tentative_class_booking b WHERE b.course_run_uuid = cr.id GROUP BY 1) company
           ), 0)` : ''} + CASE WHEN ${needsSsgEnrolment}
                THEN (SELECT count(*)::int FROM roster r WHERE r.member AND NOT EXISTS (
                  SELECT 1 FROM official s WHERE s.ref = r.ref OR s.email = r.email OR s.nric = r.nric
                )) ELSE 0 END AS provisional
      FROM booked
  ) learners`;
}
