import { adminCalendarClassShownSql } from '../calendar/myCalendarRule';

// One company form may now contain learners assigned to different dates.
const confirmedCompanyPlacementSql = (original: 'original' | 'cr') => `
  e.course_run_id = placed.id AND placed.course_id = ${original}.course_id
  AND placed.course_run_id = COALESCE(NULLIF(btrim(ca.course_run_id), ''), ${original}.course_run_id)
  AND e.enrolment_status = 'Confirmed'
  AND ca.enrolment_id ILIKE 'ENR-%'
  AND UPPER(TRIM(e.enrolment_id)) = UPPER(TRIM(ca.enrolment_id))`;

/** Tag only confirmed placements for the website company's learners, preserving existing provenance. */
export const TAG_COMPANY_ORDER_CLASS_PLACES_SQL = `UPDATE enrollment e
    SET raw_data = COALESCE(e.raw_data, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object('source', $3::text,
           'first_source', COALESCE(e.raw_data->>'first_source', e.raw_data->>'source')))
   FROM company_application ca, course_run original, course_run placed
  WHERE original.id = $2 AND ca.order_intake_id = $1 AND ca.ca_cancelled_at IS NULL
    AND ${confirmedCompanyPlacementSql('original')}
    AND e.raw_data->>'source' IS DISTINCT FROM $3`;

/** Each active applicant needs a confirmed place on their assigned, visible run. */
export function companyOrderOnAdminCalendarSql(order: 'oi' | 'o' = 'oi'): string {
  return `(cr.is_deleted IS NOT TRUE AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
    AND EXISTS (SELECT 1 FROM company_application ca WHERE ca.order_intake_id = ${order}.id AND ca.ca_cancelled_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM company_application ca
      WHERE ca.order_intake_id = ${order}.id AND ca.ca_cancelled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM enrollment e JOIN course_run placed ON placed.id = e.course_run_id
          WHERE ${confirmedCompanyPlacementSql('cr')} AND placed.is_deleted IS NOT TRUE
            AND placed.class_status IS DISTINCT FROM 'Cancelled' AND ${adminCalendarClassShownSql('placed')})
    ))`;
}
