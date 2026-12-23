/**
 * Data Sanitisation Agentic Flow: every place a learner's NRIC or phone number is kept, and when that copy
 * is old enough to mask (user rule, 2026-12-22). Pure data: the sweep is ./dataSanitisation.ts, the mask
 * ./piiMaskRule.ts. A new table that keeps a learner's NRIC or phone number is added here.
 *
 * "Older than the window" (Company Settings → Security Setting → Auto Sanitise Data, default 6 months) means
 * the learner's class ended before the cutoff; a copy with no class falls back to its own date (when the
 * application, form, import or log row was made). A learner's own profile and signature are masked only
 * when the learner has no class ending after the cutoff and is not a trainer.
 *
 * Never masked: trainers, assessors and staff (trainer_profile, the trainer's NRIC on an ASR, staff
 * profiles), and company contacts (employer phone numbers): the rule is for learners.
 *
 * `aged` is SQL over alias `t`, with $1 = the cutoff date (YYYY-MM-DD, Singapore).
 */
export type MaskKind = 'nric' | 'phone' | 'json';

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
}

/** The end date of the TMS class with this TPGateway course run ID (one hash join, not a lookup per row). */
const RUN_END_JOIN = (col: string) =>
  `LEFT JOIN (SELECT course_run_id AS run_no, MAX(end_date) AS end_date FROM course_run GROUP BY course_run_id) cre ON cre.run_no = ${col}`;
/** The end date of the TMS class by its uuid. */
const RUN_BY_ID_JOIN = (col: string) => `LEFT JOIN course_run cre ON cre.id = ${col}`;

/** A learner with no class ending on or after the cutoff, an account older than it, and no trainer profile. */
const learnerIdle = (userCol: string) => `
  NOT EXISTS (SELECT 1 FROM trainer_profile tp WHERE tp.user_id = ${userCol})
  AND NOT EXISTS (SELECT 1 FROM enrollment e JOIN course_run r ON r.id = e.course_run_id
                   WHERE e.user_id = ${userCol} AND (r.end_date IS NULL OR r.end_date >= $1::date))
  AND COALESCE((SELECT MAX(r.end_date) FROM enrollment e JOIN course_run r ON r.id = e.course_run_id WHERE e.user_id = ${userCol}),
               (SELECT au.created_at::date FROM app_user au WHERE au.id = ${userCol})) < $1::date`;

export const SANITISE_TARGETS: SanitiseTarget[] = [
  { table: 'enrollment', label: 'Class enrolments', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: 'JOIN course_run cr ON cr.id = t.course_run_id', aged: 'cr.end_date < $1::date' },
  { table: 'course_attendance', label: 'Attendance marks', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }],
    join: 'JOIN course_session cs ON cs.id = t.session_id JOIN course_run cr ON cr.id = cs.course_run_id', aged: 'cr.end_date < $1::date' },
  { table: 'ssg_enrolments', label: 'SSG enrolments', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: 'COALESCE(cre.end_date, t.completion_date::date, t.enrolment_date::date) < $1::date' },
  { table: 'ssg_enrolment_record', label: 'SSG enrolment records', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: 'COALESCE(cre.end_date, t.start_date, t.enrolment_date) < $1::date' },
  { table: 'ssg_claims', label: 'SkillsFuture Credit claims', key: 'id', keyType: 'uuid',
    columns: [{ name: 'individual_nric', kind: 'nric' }, { name: 'raw_data', kind: 'json' }],
    aged: 'COALESCE(t.course_start_date, t.submission_date, t.imported_at)::date < $1::date' },
  { table: 'da_application', label: 'Direct Applications', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_id', kind: 'nric' }, { name: 'trainee_phone', kind: 'phone' }],
    aged: 'COALESCE(t.course_end_date, t.course_start_date, t.created_at::date) < $1::date' },
  { table: 'company_application', label: 'Company applications', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }, { name: 'trainee_phone', kind: 'phone' }, { name: 'ca_cancellation_snapshot', kind: 'json' }],
    join: RUN_END_JOIN('t.course_run_id'), aged: 'COALESCE(cre.end_date, t.created_at::date) < $1::date' },
  { table: 'enrolment_detail_request', label: 'SWDA / IBF Personal Forms', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'contact_number', kind: 'phone' }],
    join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: 'COALESCE(cre.end_date, t.submitted_at::date) < $1::date' },
  { table: 'order_intake', label: 'Website orders', key: 'id', keyType: 'uuid',
    columns: [{ name: 'buyer_phone', kind: 'phone' }, { name: 'source_payload', kind: 'json' }],
    aged: 'COALESCE(t.end_date, t.start_date, t.created_at::date) < $1::date' },
  { table: 'order_intake_company_submission', label: 'Company Form document checks', key: 'id', keyType: 'uuid',
    columns: [{ name: 'document_check', kind: 'json' }], aged: 't.submitted_at::date < $1::date' },
  { table: 'order_intake_document', label: 'Company Form documents', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }], aged: 't.created_at::date < $1::date' },
  { table: 'proforma_invoice', label: 'Proforma invoices', key: 'id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }], join: RUN_BY_ID_JOIN('t.course_run_uuid'), aged: 'COALESCE(cre.end_date, t.created_at::date) < $1::date' },
  { table: 'sfec_claim_trainee', label: 'Enhanced SFEC claim learners', key: 'id', keyType: 'uuid',
    columns: [{ name: 'trainee_nric', kind: 'nric' }], aged: 't.created_at::date < $1::date' },
  { table: 'assessment_summary_record', label: 'Assessment Summary Records (learner)', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_nric', kind: 'nric' }], join: RUN_BY_ID_JOIN('t.course_run_id'), aged: 'COALESCE(cre.end_date, t.created_at::date) < $1::date' },
  // Per learner: only when none of the learner's classes ends after the cutoff.
  { table: 'learner_profile', label: 'Learner profiles', key: 'user_id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }, { name: 'tel', kind: 'phone' }], aged: learnerIdle('t.user_id') },
  { table: 'learner_signature', label: 'Learner saved signatures', key: 'user_id', keyType: 'uuid',
    columns: [{ name: 'nric', kind: 'nric' }], aged: learnerIdle('t.user_id') },
  { table: 'signin_help_request', label: 'Sign-in help requests', key: 'id', keyType: 'uuid',
    columns: [{ name: 'phone', kind: 'phone' }], aged: 't.created_at::date < $1::date' },
  { table: 'storefront_class_change', label: 'Website reschedule and withdrawal requests', key: 'id', keyType: 'uuid',
    columns: [{ name: 'learner_phone', kind: 'phone' }], aged: 't.received_at::date < $1::date' },
  { table: 'masterlist_table', label: 'Master List', key: 'id', keyType: 'uuid',
    columns: [{ name: 'contact_no', kind: 'phone' }], aged: 'COALESCE(t.list_date, t.created_at::date) < $1::date' },
  // Logs and import rows last: the bulk of the rows, so a run that hits its time limit has masked the learners first.
  { table: 'auto_create_certificates_log', label: 'Certificate log', key: 'id', keyType: 'int4',
    columns: [{ name: 'nric', kind: 'nric' }], aged: 't.created_at::date < $1::date' },
  { table: 'enrolment_sync_log', label: 'Enrolment sync log', key: 'id', keyType: 'int4',
    columns: [{ name: 'nric', kind: 'nric' }], aged: 't.created_at::date < $1::date' },
  { table: 'sfc_import_rows', label: 'SkillsFuture Credit import rows', key: 'id', keyType: 'int4',
    columns: [{ name: 'individual_nric', kind: 'nric' }, { name: 'validation_errors', kind: 'json' }], aged: 't.created_at::date < $1::date' },
  { table: 'grant_import_rows', label: 'Grant import rows', key: 'id', keyType: 'uuid',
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
