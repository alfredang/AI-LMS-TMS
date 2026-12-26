/**
 * Course end dates the due dates of the grant, SFEC and SkillsFuture Credit invoices are worked out from
 * (lib/quickbooks/invoiceDueDateRule.ts). Each lookup throws when no end date is on record: an invoice
 * is never made with a guessed due date, and the caller reports the failure as it does any other.
 */
import pool from '../db';

/**
 * Direct Application: the course end date on the learner's application, by enrolment ID. A website
 * order has no application: its billing passes the class's own end date (`courseEndDate`) instead.
 */
export async function daCourseEndDate(enrolmentId: string): Promise<string> {
  const { rows } = await pool.query(
    `SELECT course_end_date::text AS end_date
       FROM public.da_application
      WHERE LOWER(TRIM(COALESCE(enrolment_id, ''))) = LOWER(TRIM($1::text))
        AND course_end_date IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 1`,
    [enrolmentId]
  );
  const end = String(rows[0]?.end_date || '').slice(0, 10);
  if (!end) throw new Error(`No course end date on record for enrolment ${enrolmentId}; the invoice due date needs it.`);
  return end;
}

/**
 * Company Application: the course end date of the course run each enrolment is on. Several enrolments
 * (an SFEC claim covers a company's trainees) give the latest end date among them.
 */
export async function caCourseEndDate(enrolmentIds: string[]): Promise<string> {
  const ids = enrolmentIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean);
  if (!ids.length) throw new Error('No enrolment on the company invoice; the due date needs its course end date.');
  const { rows } = await pool.query(
    `SELECT MAX(cr.end_date)::text AS end_date
       FROM public.company_application ca
       LEFT JOIN public.course_run cr
         ON cr.course_run_id::text = ca.course_run_id::text
         OR cr.id::text = ca.course_run_id::text
      WHERE upper(trim(COALESCE(ca.enrolment_id, ''))) = ANY($1::text[])
        AND ca.ca_cancelled_at IS NULL`,
    [ids]
  );
  const end = String(rows[0]?.end_date || '').slice(0, 10);
  if (!end) throw new Error(`No course end date on record for enrolment(s) ${ids.join(', ')}; the invoice due date needs it.`);
  return end;
}
