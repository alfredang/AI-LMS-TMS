/**
 * Direct Application escalation: queries and send. Rule and wording: ./directApplicationEscalationRule.ts.
 */
import pool from './db';
import { enrollableDaStatusSql } from './da-status';
import { classHasNoTrainerSql } from './calendar/myCalendarRule';
import { classMemberSql } from './enrolment/classMembership';
import { ensureClassMembershipTables } from './enrolment/classMembershipTables';
import { ensureClassTrainerSetupTable } from './trainers/classTrainerSetup';
import { daIdFormStatusByApplication } from './directApplicationIdentityRequest';
import { daIdFormEscalationNote } from './directApplicationIdentityRule';
import { loadTrainingProviderEmailConfig, sendGmail } from './trainerInvitationSender';
import { loadOrderEmailTemplates, loadOrderIntakeSettings } from './orderIntake/orderIntakeSettings';
import { DA_CLAIM_WAIT_DAYS } from './directApplicationInvoiceEmailRule';
import { splitAddresses } from './orderIntake/orderIntakeRule';
import { getTrainingPartnerIdentifiers } from './trainingPartnerIdentifiers';
import type { DaAutomationRun } from './directApplicationAutomation';
import { loadStaffTeams } from './staffTeams/staffTeams';
import { recipientsWithEscalationTeams } from './staffTeams/staffTeamRule';
import {
  DA_CLASS_CHECK_DAYS, DA_ESCALATION_RECIPIENTS_ENV, buildDaEscalationEmail, dedupeEscalations, escalationKey, escalationsFromRunErrors,
  splitRecipients, type DaEscalationItem, type DaEscalationKind,
} from './directApplicationEscalationRule';

/** Same id as DA_AUTOMATION_TASK (kept literal to avoid a circular import). */
const DA_TASK_ID = 'auto_retrieve_enrol_direct_applications';

export interface DaEscalationSummary {
  open: number;
  sendNow: number;
  items: DaEscalationItem[];
  to: string | null;
  cc: string[];
  email: string;
  subject?: string;
}

async function ensureEscalationLog(): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
    issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (issue_key, sent_on))`);
}

const SG_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;
const CLASS_IN_TMS = `EXISTS (SELECT 1 FROM course_run cr
  WHERE (cr.course_run_id = da.course_run_id OR cr.id::text = da.course_run_id)
    AND cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text, '') <> 'Cancelled')`;

const LEARNER_ROW = (e: string) => `LOWER(TRIM(da.trainee_email)) IN (LOWER(TRIM(${e}.email)), (SELECT LOWER(TRIM(lu.email)) FROM app_user lu WHERE lu.id = ${e}.user_id))`;
/** Staff took the learner off this class, or moved them to another live class of the course: nothing to chase. */
const LEFT_THE_CLASS = `(
  (EXISTS (SELECT 1 FROM enrollment oe JOIN course_run orun ON orun.id = oe.course_run_id
     WHERE orun.course_run_id = da.course_run_id AND ${LEARNER_ROW('oe')})
   AND NOT EXISTS (SELECT 1 FROM enrollment oe JOIN course_run orun ON orun.id = oe.course_run_id
     WHERE orun.course_run_id = da.course_run_id AND ${LEARNER_ROW('oe')} AND ${classMemberSql('oe')}))
  OR (EXISTS (SELECT 1 FROM enrollment me JOIN course_run mr ON mr.id = me.course_run_id
        JOIN course_run here ON here.course_run_id = da.course_run_id AND here.course_id = mr.course_id AND here.id <> mr.id
       WHERE me.enrolment_status = 'Confirmed' AND mr.is_deleted IS NOT TRUE AND COALESCE(mr.class_status::text, '') <> 'Cancelled'
         AND COALESCE(mr.end_date, mr.start_date)::date >= ${SG_TODAY} AND ${LEARNER_ROW('me')})
      AND NOT EXISTS (SELECT 1 FROM enrollment he JOIN course_run hr ON hr.id = he.course_run_id
       WHERE hr.course_run_id = da.course_run_id AND he.enrolment_status = 'Confirmed' AND ${LEARNER_ROW('he')})))`;

/** The decision points the database shows: confirmed applications for classes from today on. */
export async function loadOpenDaEscalations(): Promise<DaEscalationItem[]> {
  const tp = (await pool.query(
    `SELECT COALESCE(auto_add_learner_to_calendar, false) AS cal, COALESCE(sync_google_calendar, false) AS gcal FROM training_provider LIMIT 1`,
  ).catch(() => ({ rows: [] as { cal: boolean; gcal: boolean }[] }))).rows[0];
  const calendarExpected = !!(tp?.cal && tp?.gcal);
  const cohostExpected = !!(await pool.query(`SELECT 1 FROM scheduler_config WHERE id = 'setup_class_trainers' AND enabled`)
    .catch(() => ({ rowCount: 0 }))).rowCount;
  const settings = await loadOrderIntakeSettings().catch(() => null);
  const invoiceEmailOn = !!settings?.daInvoiceEmailEnabled;
  await Promise.all([ensureClassMembershipTables(), ensureClassTrainerSetupTable()]);
  const { rows } = await pool.query<{
    kind: DaEscalationKind; application_id: string; trainee_name: string | null; course_title: string | null;
    course_run_id: string | null; start: string | null; detail: string | null;
  }>(`
    WITH active AS (
      SELECT da.*, ${CLASS_IN_TMS} AS class_in_tms,
             NULLIF(TRIM(da.enrolment_id), '') ILIKE 'ENR-%' AS enrolled,
             ${LEFT_THE_CLASS} AS left_the_class
        FROM da_application da
       WHERE ${enrollableDaStatusSql("LOWER(COALESCE(da.application_status, ''))")}
         AND da.course_start_date >= ${SG_TODAY}
    ), classes AS (
      -- The classes these applicants are on that start soon: trainer, Google Meet and co-host.
      SELECT cr.id, cr.course_run_id::text AS course_run_id, cr.start_date::text AS start, c.title,
             NULLIF(TRIM(cr.virtual_meeting_link), '') AS meet, ${classHasNoTrainerSql('cr')} AS no_trainer,
             (SELECT string_agg(DISTINCT a.trainee_name, ', ') FROM active a WHERE a.course_run_id = cr.course_run_id::text AND NOT a.left_the_class) AS learners
        FROM course_run cr JOIN course c ON c.id = cr.course_id
       WHERE cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
         AND cr.start_date::date BETWEEN ${SG_TODAY} AND ${SG_TODAY} + ${DA_CLASS_CHECK_DAYS}
         AND EXISTS (SELECT 1 FROM active a WHERE a.course_run_id = cr.course_run_id::text AND NOT a.left_the_class)
    )
    SELECT 'missing_id' AS kind, application_id, trainee_name, course_title, course_run_id, course_start_date::text AS start, auto_enrol_error AS detail
      FROM active WHERE auto_enrol_status = 'pending_identity' AND COALESCE(auto_enrol_error, '') NOT LIKE '%(SSG refused:%'
    UNION ALL
    SELECT 'enrolment_refused', application_id, trainee_name, course_title, course_run_id, course_start_date::text, auto_enrol_error
      FROM active WHERE (auto_enrol_status = 'failed' AND NOT COALESCE(enrolled, false))
         -- SSG refused while a learner detail was missing: the learner is asked for it, and the refusal
         -- still reaches the Finance and Operations teams (daIdentityError writes the marker).
         OR (auto_enrol_status = 'pending_identity' AND COALESCE(auto_enrol_error, '') LIKE '%(SSG refused:%')
    UNION ALL
    SELECT 'grant_missing', application_id, trainee_name, course_title, course_run_id, course_start_date::text,
           'Enrolment ' || TRIM(enrolment_id) || ', subsidy $' || skillsfuture_subsidy::text || ', no grant ID yet'
      FROM active WHERE enrolled AND COALESCE(skillsfuture_subsidy, 0) > 0 AND NULLIF(TRIM(COALESCE(grant_id, '')), '') IS NULL
       AND created_at < NOW() - INTERVAL '1 day'
       AND NOT EXISTS (SELECT 1 FROM ssg_grants g WHERE LOWER(TRIM(g.enrollment_id)) = LOWER(TRIM(active.enrolment_id)))
    UNION ALL
    SELECT 'class_missing', application_id, trainee_name, course_title, course_run_id, course_start_date::text,
           CASE WHEN EXISTS (SELECT 1 FROM course_run x WHERE x.course_run_id = active.course_run_id) THEN 'The class is cancelled or deleted in the TMS'
                ELSE 'No TMS class for run ' || COALESCE(course_run_id, '?') END
           || CASE WHEN enrolled THEN '; enrolment ' || TRIM(enrolment_id) || ' is still confirmed' ELSE '; not enrolled yet' END
      FROM active WHERE NOT class_in_tms AND NOT left_the_class
    UNION ALL
    SELECT 'not_on_calendar', application_id, trainee_name, course_title, course_run_id, course_start_date::text,
           'Learner email ' || COALESCE(trainee_email, '')
      FROM active WHERE $1::boolean AND class_in_tms AND calendar_added IS NOT TRUE AND NOT left_the_class
       AND NULLIF(TRIM(trainee_email), '') IS NOT NULL
    UNION ALL
    SELECT 'trainer_missing', NULL, learners, title, course_run_id, start,
           COALESCE((SELECT 'Last invitation: ' || COALESCE(ti.trainer_name, ti.trainer_email, '') || ', ' || ti.status::text
                       FROM trainer_invitation ti WHERE ti.course_run_id = classes.id ORDER BY ti.created_at DESC LIMIT 1), 'No trainer has been invited')
      FROM classes WHERE no_trainer
    UNION ALL
    SELECT 'meet_missing', NULL, learners, title, course_run_id, start, 'No Google Meet link on the class'
      FROM classes WHERE $1::boolean AND meet IS NULL
    UNION ALL
    SELECT 'cohost_missing', NULL, learners, title, course_run_id, start,
           (SELECT string_agg(COALESCE(t.trainer_name, t.trainer_email), ', ') FROM course_run_trainer t WHERE t.course_run_id = classes.id) || ' is not co-host yet'
      FROM classes WHERE $4::boolean AND meet IS NOT NULL
       AND EXISTS (SELECT 1 FROM course_run_trainer t WHERE t.course_run_id = classes.id AND NULLIF(TRIM(t.trainer_email), '') IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM class_trainer_setup cs WHERE cs.course_run_uuid = classes.id
                              AND LOWER(cs.trainer_email) = LOWER(TRIM(t.trainer_email)) AND cs.cohost_status IN ('added', 'cohost')))
    UNION ALL
    SELECT 'later_step_failed', application_id, trainee_name, course_title, course_run_id, course_start_date::text, auto_enrol_error
      FROM active WHERE auto_enrol_status = 'failed' AND enrolled
    UNION ALL
    -- The learner's invoice email waits for the claim ID (lib/directApplicationInvoiceEmailRule.ts).
    SELECT 'claim_id_waiting', application_id, trainee_name, course_title, course_run_id, course_start_date::text,
           'Invoice ' || COALESCE(NULLIF(TRIM(invoice_doc_number), ''), TRIM(invoice_id)) || ', SkillsFuture Credit $' || skillsfuture_credit::text || ', no claim ID yet'
      FROM active WHERE $2::boolean AND enrolled AND invoice_id ~ '^\\s*[0-9]+\\s*$'
       AND COALESCE(skillsfuture_credit, 0) > 0 AND NULLIF(TRIM(COALESCE(skillsfuture_credit_claim_id, '')), '') IS NULL
       AND created_at < NOW() - INTERVAL '${DA_CLAIM_WAIT_DAYS} days'
    UNION ALL
    SELECT 'invoice_not_emailed', application_id, trainee_name, course_title, course_run_id, course_start_date::text,
           'Invoice ' || COALESCE(NULLIF(TRIM(invoice_doc_number), ''), TRIM(invoice_id)) || '; learner email ' || COALESCE(NULLIF(TRIM(trainee_email), ''), '(none)')
      FROM active WHERE $2::boolean AND $3::date IS NOT NULL AND enrolled AND invoice_id ~ '^\\s*[0-9]+\\s*$'
       AND (created_at AT TIME ZONE 'Asia/Singapore')::date >= $3::date AND created_at < NOW() - INTERVAL '1 day'
       AND (COALESCE(skillsfuture_credit, 0) = 0 OR NULLIF(TRIM(COALESCE(skillsfuture_credit_claim_id, '')), '') IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM da_invoice_email_log l WHERE l.application_id = active.application_id AND l.kind = 'learner')
    UNION ALL
    SELECT 'cancellation_cleanup', da.application_id, da.trainee_name, da.course_title, da.course_run_id, da.course_start_date::text, s.cancellation_error
      FROM da_application da JOIN da_application_source_sync s USING (application_id)
     WHERE s.cancellation_pending AND NULLIF(TRIM(s.cancellation_error), '') IS NOT NULL
       AND da.course_start_date >= ${SG_TODAY}
     ORDER BY 6, 2`, [calendarExpected, invoiceEmailOn, settings?.daInvoiceEmailFrom || null, cohostExpected]);
  // "No NRIC / ID": say whether the learner was already emailed the SWDA form.
  const forms = rows.some((r) => r.kind === 'missing_id') ? await daIdFormStatusByApplication() : null;
  return rows.map((r) => {
    const form = r.kind === 'missing_id' ? forms?.get(r.application_id) : undefined;
    const detail = r.kind === 'missing_id'
      ? daIdFormEscalationNote(form?.sentCount ?? 0, form?.lastSentAt ?? null)
      : r.detail;
    return {
      kind: r.kind, applicationId: r.application_id, learner: r.trainee_name, course: r.course_title,
      runId: r.course_run_id, startDate: r.start, detail,
    };
  });
}

/**
 * Who a Direct Application staff email goes to: the template's To and Cc lists (Training Provider →
 * Templates → Order Enrolment Emails); while its To is empty, the job's Escalation Recipients in
 * Scheduler (first To, others Cc), else env. Never code.
 */
export async function daStaffEmailRecipients(template: { to: string; cc: string }): Promise<string[]> {
  const to = splitAddresses(template.to).valid;
  if (to.length) return [...new Set([...to, ...splitAddresses(template.cc).valid])];
  const fallback = await escalationRecipients();
  return [...new Set([...fallback, ...(fallback.length ? splitAddresses(template.cc).valid : [])])];
}

async function escalationRecipients(): Promise<string[]> {
  const saved = await pool.query(`SELECT alert_recipients FROM scheduler_config WHERE id = $1`, [DA_TASK_ID])
    .then((r) => splitRecipients(r.rows[0]?.alert_recipients)).catch(() => [] as string[]);
  return saved.length ? saved : splitRecipients(process.env[DA_ESCALATION_RECIPIENTS_ENV]);
}

/**
 * Email the admin what the Direct Application automation could not finish by itself.
 * Called after every scheduled run; dryRun lists and sends nothing; previewTo sends only to that address.
 */
export async function escalateDirectApplications(options: {
  reports?: (DaAutomationRun | null | undefined)[]; dryRun?: boolean; previewTo?: string;
} = {}): Promise<DaEscalationSummary> {
  const fromRuns = (options.reports ?? []).filter((r): r is DaAutomationRun => !!r)
    .flatMap((r) => escalationsFromRunErrors(r.errors ?? [], r.status));
  // Why a learner is not on the event comes from the run that tried; a preview reads the last run's report.
  const errors = options.reports ? options.reports.flatMap((r) => r?.errors ?? [])
    : ((await pool.query(`SELECT errors FROM da_automation_run ORDER BY started_at DESC LIMIT 1`).catch(() => ({ rows: [] as any[] }))).rows[0]?.errors ?? []);
  const calendarWhy = new Map<string, string>((Array.isArray(errors) ? errors : [])
    .filter((e: any) => e?.step === 'calendar' && e.applicationId).map((e: any) => [String(e.applicationId), String(e.message)]));
  const open = dedupeEscalations([...fromRuns, ...await loadOpenDaEscalations()])
    .map((i) => (i.kind === 'not_on_calendar' && calendarWhy.has(i.applicationId || '')
      ? { ...i, detail: `${calendarWhy.get(i.applicationId!)} ${i.detail || ''}`.trim() } : i));
  const template = (await loadOrderEmailTemplates()).da_escalation_alert;
  const baseRecipients = options.previewTo ? splitRecipients(options.previewTo) : await daStaffEmailRecipients(template);
  await ensureEscalationLog();
  const sentToday = new Set((await pool.query<{ issue_key: string }>(
    `SELECT issue_key FROM da_escalation_log WHERE sent_on = ${SG_TODAY}`)).rows.map((r) => r.issue_key));
  // A preview shows everything still open; a real send only what was not emailed today.
  const toSend = options.previewTo || options.dryRun ? open : open.filter((i) => !sentToday.has(escalationKey(i)));
  // A failed SSG enrolment is also followed up by the Finance and Operations teams (Company Setting → Teams).
  const recipients = options.previewTo ? baseRecipients
    : recipientsWithEscalationTeams(baseRecipients, toSend.map((i) => i.kind), await loadStaffTeams().catch(() => ({})));
  const siteUrl = process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  const mail = buildDaEscalationEmail({ items: toSend, siteUrl, template, companyName: company?.name || company?.companyShortname || '' });
  const summary: DaEscalationSummary = {
    open: open.length, sendNow: toSend.length, items: toSend, to: recipients[0] ?? null, cc: recipients.slice(1),
    email: 'nothing to report', subject: mail?.subject,
  };
  if (!mail) return summary;
  if (options.dryRun) { summary.email = 'dry run'; return summary; }
  if (!recipients.length) { summary.email = 'skipped: no recipients set (Training Provider → Templates → Order Enrolment Emails → Escalation alert, or Scheduler → Fetch & Enrol Direct Applications → Recipients)'; return summary; }
  const tp = await loadTrainingProviderEmailConfig().catch(() => null);
  if (!tp) { summary.email = 'skipped: Gmail not configured'; return summary; }
  await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
  if (!options.previewTo) {
    await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on) SELECT k, ${SG_TODAY} FROM unnest($1::text[]) k
      ON CONFLICT DO NOTHING`, [toSend.map(escalationKey)]);
  }
  summary.email = 'sent';
  console.log(`📧 [da-escalation] ${toSend.length} item(s) → ${recipients.join(', ')}`);
  return summary;
}
