import { adminCalendarClassShownSql } from '../calendar/myCalendarRule';

const confirmedCompanyPlacementSql = (runId: '$2' | 'cr.id') => `
  e.course_run_id = ${runId}
  AND e.enrolment_status = 'Confirmed'
  AND ca.enrolment_id ILIKE 'ENR-%'
  AND UPPER(TRIM(e.enrolment_id)) = UPPER(TRIM(ca.enrolment_id))`;

/** Tag only confirmed placements for the website company's learners, preserving existing provenance. */
export const TAG_COMPANY_ORDER_CLASS_PLACES_SQL = `UPDATE enrollment e
    SET raw_data = COALESCE(e.raw_data, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object('source', $3::text,
           'first_source', COALESCE(e.raw_data->>'first_source', e.raw_data->>'source')))
   FROM company_application ca
  WHERE ca.order_intake_id = $1 AND ca.ca_cancelled_at IS NULL
    AND ${confirmedCompanyPlacementSql('$2')}
    AND e.raw_data->>'source' IS DISTINCT FROM $3`;

/** Both the run and each active company applicant's confirmed roster place must be present. */
export function companyOrderOnAdminCalendarSql(order: 'oi' | 'o' = 'oi'): string {
  return `(cr.is_deleted IS NOT TRUE AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
    AND ${adminCalendarClassShownSql('cr')}
    AND EXISTS (SELECT 1 FROM company_application ca WHERE ca.order_intake_id = ${order}.id AND ca.ca_cancelled_at IS NULL)
    AND NOT EXISTS (
      SELECT 1 FROM company_application ca
      WHERE ca.order_intake_id = ${order}.id AND ca.ca_cancelled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM enrollment e WHERE ${confirmedCompanyPlacementSql('cr.id')})
    ))`;
}
