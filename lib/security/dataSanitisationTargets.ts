/**
 * Data Sanitisation Agentic Flow: every place a learner's NRIC, phone number or date of birth is kept, and when that copy
 * is old enough to mask (user rules, 2026-12-22 and 2026-12-23: "only mask those old enrollment > 6 months
 * ago"; "do not mask any new enrollment or registration that are less than 6 months"). Pure data: the sweep
 * is ./dataSanitisation.ts, the mask ./piiMaskRule.ts. A new table that keeps a learner's NRIC or phone
 * number is added here.
 *
 * Old enough (Company Settings → Security Setting → Auto Sanitise Data, default 6 months) means:
 *   - the class of the enrolment ended before the cutoff;
 *   - a copy whose class is not known: its own date (application, form, import, log) is OWN_DATE_MARGIN_DAYS
 *     older still, so a class that ran some weeks after the copy was made has also ended before the cutoff;
 *   - and in every case the row itself was made before the cutoff: a registration of the last 6 months is
 *     never masked, whatever class it names;
 *   - a learner's own profile and signature: the learner has no class ending after the cutoff, no attendance in
 *     one, and no form, Direct Application, company application or SSG enrolment of the last 6 months, matched
 *     by NRIC and by every email of their account.
 * A row with no date at all is never masked.
 *
 * Never masked: trainers, assessors and staff (trainer_profile, the trainer's NRIC on an ASR, staff
 * profiles), and the contacts of companies that enrolled learners (employer phone numbers). A lead's phone
 * number is masked like a learner's (user request, 2027-01-01): tentative_class_booking here, every enquiry
 * form on the storefront (ai-mms MMD_WorkflowGuides_Model_DataSanitisation).
 *
 * `aged` is SQL over alias `t`, with $1 = the cutoff date (YYYY-MM-DD, Singapore).
 */
/** `dob`: a text date of birth, kept as its year. `dobDate`: a DATE column, which cannot hold a bare year: the
 * date is cleared and its year kept in the `<column>_year` text column beside it (created on first use). */
export type MaskKind = 'nric' | 'phone' | 'json' | 'dob' | 'dobDate';

export interface SanitiseTarget {
  table: string;
  /** What the rows are, for the Execution tab and the log. */
  label: string;
  key: string;
  keyType: 'uuid' | 'int4';
  columns: { name: string; kind: MaskKind }[];
  /** JOINs (optional) and the WHERE condition that says the copy is older than the cutoff. */
  join?: string;
  aged: string;
  /** Other tables the age test reads; without one of them the table is skipped (never masked unchecked). */
  requires?: string[];
}

/** How much older than the cutoff a copy's own date must be when its class end date is not known. */
export const OWN_DATE_MARGIN_DAYS = 90;

/**
 * The age test. `classEnd`: the class end date, when the row can name its class. `own`: the row's own date,
 * used only when the class end is not known, with the margin. `made`: when the row was made; it must be
 * before the cutoff too.
 */
export function agedSql(classEnd: string | null, own: string, made?: string): string {
  const byOwn = `(${own})::date + ${OWN_DATE_MARGIN_DAYS} < $1::date`;
  const age = classEnd ? `(CASE WHEN (${classEnd}) IS NOT NULL THEN (${classEnd})::date < $1::date ELSE ${byOwn} END)` : `(${byOwn})`;
  return made ? `(${age} AND (${made})::date < $1::date)` : age;
}

/** The end date of the TMS class with this TPGateway course run ID (one hash join, not a lookup per row). */
const RUN_END_JOIN = (col: string) =>
  `LEFT JOIN (SELECT course_run_id::text AS run_no, MAX(end_date) AS end_date FROM course_run GROUP BY course_run_id) cre ON cre.run_no = (${col})::text`;
/** The end date of the TMS class by its uuid. */
const RUN_BY_ID_JOIN = (col: string) => `LEFT JOIN course_run cre ON cre.id = ${col}`;

/** Every NRIC (or `_uid_` placeholder) marked present in a class ending after the cutoff, or on a recent company application. */
const seenIds = `SELECT upper(a.nric) FROM course_attendance a JOIN course_session cs ON cs.id = a.session_id JOIN course_run r ON r.id = cs.course_run_id
     WHERE a.nric IS NOT NULL AND r.end_date >= $1::date
    UNION SELECT upper(c.trainee_nric) FROM company_application c WHERE c.trainee_nric IS NOT NULL AND c.created_at >= $1::date`;

/**
 * The learner is not one seen since the cutoff under another record: marked present (by NRIC or `_uid_` placeholder)
 * in a class ending after it, or named by any of their emails, or by NRIC, on a form, Direct Application, company
 * application or SSG enrolment. 2026-12-26: 22 such profiles would have been masked, because a recent record was
 * matched on NRIC only. The subqueries do not depend on the row, so each runs once.
 */
const notSeenSince = (userCol: string, nricCol: string) => `
  ${userCol} NOT IN (SELECT lp.user_id FROM learner_profile lp WHERE upper(lp.nric) IN (${seenIds}) OR upper('_uid_' || lp.user_id::text) IN (${seenIds}))
  AND COALESCE(upper(${nricCol}), '') NOT IN (${seenIds})
  AND ${userCol} NOT IN (
    SELECT au.id FROM app_user au CROSS JOIN LATERAL unnest(ARRAY[au.email, au.secondary_email]::text[] || COALESCE(au.additional_emails, '{}')::text[]) AS m(email)
     WHERE lower(m.email) IN (
       SELECT lower(r.email) FROM enrolment_detail_request r WHERE r.submitted_at >= $1::date
       UNION SELECT lower(d.trainee_email) FROM da_application d WHERE d.created_at >= $1::date OR d.course_end_date >= $1::date
       UNION SELECT lower(c.trainee_email) FROM company_application c WHERE c.created_at >= $1::date
       UNION SELECT lower(s.learner_email) FROM ssg_enrolment_record s WHERE COALESCE(s.start_date, s.enrolment_date, $1::date) >= $1::date))`;

/** A learner with no class ending on or after the cutoff, an account older than it, and no trainer profile. */
const learnerIdle = (userCol: string, nricCol: string) => `
  NOT EXISTS (SELECT 1 FROM trainer_profile tp WHERE tp.user_id = ${userCol})
  AND NOT EXISTS (SELECT 1 FROM enrollment e JOIN course_run r ON r.id = e.course_run_id
                   WHERE e.user_id = ${userCol} AND (r.end_date IS NULL OR r.end_date >= $1::date OR e.created_at >= $1::date))
  AND COALESCE((SELECT MAX(r.end_date) FROM enrollment e JOIN course_run r ON r.id = e.course_run_id WHERE e.user_id = ${userCol}),
               (SELECT au.created_at::date FROM app_user au WHERE au.id = ${userCol})) < $1::date
  AND (SELECT au.created_at::date FROM app_user au WHERE au.id = ${userCol}) < $1::date
  AND (${nricCol} IS NULL OR (
    NOT EXISTS (SELECT 1 FROM enrolment_detail_request r WHERE upper(r.nric) = upper(${nricCol}) AND r.submitted_at >= $1::date)
    AND NOT EXISTS (SELECT 1 FROM da_application d WHERE upper(d.trainee_id) = upper(${nricCol})
                     AND (d.created_at >= $1::date OR d.course_end_date >= $1::date OR d.course_end_date IS NULL))
    AND NOT EXISTS (SELECT 1 FROM ssg_enrolment_record s WHERE upper(s.learner_nric) = upper(${nricCol})
                     AND COALESCE(s.start_date, s.enrolment_date, $1::date) >= $1::date)))
  AND ${notSeenSince(userCol, nricCol)}`;
const LEARNER_GUARD_TABLES = ['trainer_profile', 'enrollment', 'course_run', 'app_user', 'enrolment_detail_request', 'da_application', 'ssg_enrolment_record',
  'course_attendance', 'course_session', 'company_application'];

/** A DD/MM/YYYY text date (the SkillsFuture Credit import's course start), else NULL. */
const ddmmyyyy = (col: string) => `(CASE WHEN ${col} ~ '^\\d{2}/\\d{2}/\\d{4}$' THEN to_date(${col}, 'DD/MM/YYYY') END)`;

/** A YYYY-MM-DD date kept as text (in a saved JSON copy), else NULL. */
const isoDate = (col: string) => `(CASE WHEN ${col} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN to_date(${col}, 'YYYY-MM-DD') END)`;

export const SANITISE_TARGETS: SanitiseTarget[] = [
  { table: 'enrollment', label: 'Class enrolments', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: 'JOIN course_run cr ON cr.id = t.course_run_id', aged: 'cr.end_date < $1::date AND COALESCE(t.created_at::date, cr.end_date) < $1::date' },
  { table: 'course_attendance', label: 'Attendance marks', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }], requires: ['course_session'],
    join: 'JOIN course_session cs ON cs.id = t.session_id JOIN course_run cr ON cr.id = cs.course_run_id', aged: 'cr.end_date < $1::date' },
  { table: 'ssg_enrolments', label: 'SSG enrolments', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 'COALESCE(t.completion_date, t.enrolment_date)', 'COALESCE(t.enrolment_date, t.completion_date)') },
  { table: 'ssg_enrolment_record', label: 'SSG enrolment records', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 'COALESCE(t.start_date, t.enrolment_date)', 'COALESCE(t.enrolment_date, t.start_date)') },
  { table: 'ssg_claims', label: 'SkillsFuture Credit claims', key: 'id', keyType: 'uuid',
    columns: [{ name: 'individual_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    aged: agedSql(null, 'COALESCE(t.course_start_date, t.submission_date, t.imported_at)', 'COALESCE(t.submission_date, t.created_date, t.imported_at)') },
  { table: 'da_application', label: 'Direct Applications', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_id', kind: 'nric' }, { name: 'trainee_phone', kind: 'phone' }, { name: 'date_of_birth', kind: 'dobDate' }],
    aged: agedSql('t.course_end_date', 'COALESCE(t.course_start_date, t.created_at)', 't.created_at') },
  // The saved copy of each Direct Application email: the phone number in its field and again in the email text.
  { table: 'direct_application_email_ingest_log', label: 'Direct Application emails received', key: 'id', keyType: 'uuid',
    columns: [{ name: 'payload', kind: 'json' }], aged: agedSql(isoDate("t.payload->>'courseEndDate'"), 't.created_at', 't.created_at') },
  // A lead: a company that asked to hold places in a class (user request, 2027-01-01: leads follow the same rule).
  { table: 'tentative_class_booking', label: 'Company enquiries for a class (tentative bookings)', key: 'id', keyType: 'uuid',
    columns: [{ name: 'contact_phone', kind: 'phone' }], join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'company_application', label: 'Company applications', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }, { name: 'trainee_phone', kind: 'phone' }, { name: 'date_of_birth', kind: 'dob' }, { name: 'ca_cancellation_snapshot', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'enrolment_detail_request', label: 'SWDA / IBF Personal Forms', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'contact_number', kind: 'phone' }, { name: 'date_of_birth', kind: 'dobDate' }],
    join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: agedSql('cre.end_date', 't.submitted_at', 't.submitted_at') },
  { table: 'order_intake', label: 'Website orders', key: 'id', keyType: 'uuid',
    columns: [{ name: 'buyer_phone', kind: 'phone' }, { name: 'source_payload', kind: 'json' }],
    aged: agedSql('t.end_date', 'COALESCE(t.start_date, t.created_at)', 't.created_at') },
  { table: 'order_intake_company_submission', label: 'Company Form document checks', key: 'id', keyType: 'uuid',
    columns: [{ name: 'document_check', kind: 'json' }, { name: 'held_form', kind: 'json' }], requires: ['order_intake'],
    join: 'LEFT JOIN order_intake oi ON oi.id = t.order_intake_id', aged: agedSql('oi.end_date', 't.submitted_at', 't.submitted_at') },
  { table: 'order_intake_document', label: 'Company Form documents', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }], requires: ['order_intake_company_submission', 'order_intake'],
    join: 'LEFT JOIN order_intake_company_submission s ON s.id = t.submission_id LEFT JOIN order_intake oi ON oi.id = s.order_intake_id',
    aged: agedSql('oi.end_date', 't.created_at', 't.created_at') },
  { table: 'proforma_invoice', label: 'Proforma invoices', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }], join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'sfec_claim_trainee', label: 'Enhanced SFEC claim learners', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }], requires: ['sfec_claim'],
    join: 'LEFT JOIN sfec_claim c ON c.id = t.sfec_claim_id', aged: agedSql('c.course_end_date', 'COALESCE(c.course_start_date, t.created_at)', 't.created_at') },
  { table: 'assessment_summary_record', label: 'Assessment Summary Records (learner)', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }], join: RUN_BY_ID_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  // Per learner: only when nothing of the learner's is newer than the cutoff.
  { table: 'learner_profile', label: 'Learner profiles', key: 'user_id', keyType: 'uuid', requires: LEARNER_GUARD_TABLES,
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'tel', kind: 'phone' }, { name: 'dob', kind: 'dobDate' }], aged: learnerIdle('t.user_id', 't.nric') },
  { table: 'learner_signature', label: 'Learner saved signatures', key: 'user_id', keyType: 'uuid', requires: LEARNER_GUARD_TABLES,
    columns: [{ name: 'nric', kind: 'nric' }], aged: learnerIdle('t.user_id', 't.nric') },
  { table: 'signin_help_request', label: 'Sign-in help requests', key: 'id', keyType: 'uuid',
    columns: [{ name: 'phone', kind: 'phone' }], join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'storefront_class_change', label: 'Website reschedule and withdrawal requests', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_phone', kind: 'phone' }], join: RUN_END_JOIN('COALESCE(t.target_run_id, t.current_run_id)'),
    aged: agedSql('cre.end_date', 't.received_at', 't.received_at') },
  { table: 'masterlist_table', label: 'Master List', key: 'id', keyType: 'uuid',
    columns: [{ name: 'contact_no', kind: 'phone' }], join: RUN_END_JOIN('t.course_run_no'),
    aged: agedSql('cre.end_date', 'COALESCE(t.list_date, t.created_at)', 't.created_at') },
  // Logs and import rows last: the bulk of the rows, so a run that hits its time limit has masked the learners first.
  { table: 'auto_create_certificates_log', label: 'Certificate log', key: 'id', keyType: 'int4',
    columns: [{ name: 'nric', kind: 'nric' }], join: RUN_END_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'enrolment_sync_log', label: 'Enrolment sync log', key: 'id', keyType: 'int4',
    columns: [{ name: 'nric', kind: 'nric' }], join: RUN_END_JOIN('t.course_run_id'), aged: agedSql('cre.end_date', 't.created_at', 't.created_at') },
  { table: 'sfc_import_rows', label: 'SkillsFuture Credit import rows', key: 'id', keyType: 'int4',
    columns: [{ name: 'individual_nric', kind: 'nric' }, { name: 'validation_errors', kind: 'json' }],
    aged: agedSql(null, `COALESCE(${ddmmyyyy('t.course_start_date')}, t.created_at::date)`, 't.created_at') },
  { table: 'sfc_cancelled_cleanup_rows', label: 'Cancelled SkillsFuture Credit import rows', key: 'id', keyType: 'int4',
    columns: [{ name: 'individual_nric', kind: 'nric' }, { name: 'validation_errors', kind: 'json' }],
    aged: agedSql(null, `COALESCE(${ddmmyyyy('t.course_start_date')}, t.created_at::date)`, 't.created_at') },
  // A grant is paid after the class has ended, so a batch uploaded before the cutoff is of classes that ended before it.
  { table: 'grant_import_rows', label: 'Grant import rows', key: 'id', keyType: 'uuid', requires: ['grant_import_batches'],
    columns: [{ name: 'trainee_id', kind: 'nric' }, { name: 'raw_row_json', kind: 'json' }, { name: 'validation_errors', kind: 'json' }],
    join: 'JOIN grant_import_batches b ON b.id = t.batch_id', aged: 'b.uploaded_at::date < $1::date' },
];

/** Tables that hold an NRIC or phone number on purpose left out, and why (tests check nothing is forgotten). */
export const SANITISE_EXEMPT: Record<string, string> = {
  trainer_profile: 'Trainers: long-term partners, needed for TPGateway',
  trainer_assessor_signature: 'Assessors (trainers)',
  developer_profile: 'Staff', admin_profile: 'Staff', finance_profile: 'Staff',
  trainer_whatsapp_notification: 'Trainers',
  sync_trainer_tpg_log: 'Trainers, already masked',
  company_invoice_batch: 'Company contact, not a learner',
};
