import { loadStaffTeams, type StaffTeams } from './staffTeams/staffTeams';
import { ccWithTeams } from './staffTeams/staffTeamRule';
import crypto from 'crypto';
import pool from './db';
import { enrollableDaStatusSql } from './da-status';
import { ensureDaClassInTms } from './directApplicationClass';
import { sendViaGmailOAuth } from './gmailOauthSend';
import { ensureOrderIntakeSchema } from './orderIntake/orderIntakeSchema';
import { loadOrderEmailTemplates, loadOrderIntakeSettings } from './orderIntake/orderIntakeSettings';
import { baseVars, siteUrl } from './orderIntake/orderIntakeEmail';
import { renderOrderEmail, splitAddresses } from './orderIntake/orderIntakeRule';
import {
  DA_ID_FORM_TOKEN_RE, daIdFormDue, daIdFormLink, daIdFormQrHtml, daIdFormQrUrl, type DaIdFormSkip,
} from './directApplicationIdentityRule';
import { notStoppedSql } from './sop/workflowStop';

/**
 * A Direct Application with no NRIC / ID: email the learner the SWDA form (link + QR), and carry
 * on with the enrolment when the form comes back. Rule: ./directApplicationIdentityRule.ts.
 */
const SG_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;

export interface DaIdFormItem {
  applicationId: string;
  learner: string;
  email: string;
  course: string;
  runId: string;
  startDate: string | null;
  action: 'sent' | 'reminder_sent' | 'would_send' | 'would_remind' | 'skipped' | 'failed';
  reason?: DaIdFormSkip | string;
  formLink?: string;
}

export interface DaIdFormSummary {
  enabled: boolean;
  dryRun: boolean;
  waiting: number;
  sent: number;
  skipped: number;
  failed: number;
  items: DaIdFormItem[];
  note?: string;
}

/**
 * Email the SWDA form to every confirmed application that waits for an NRIC / ID. Runs after each
 * scheduled Fetch & Enrol Direct Applications run; `dryRun` lists what would be sent.
 * `force` (preview only) ignores the tenant switch, so staff can see the list before switching on.
 */
export async function sendDaIdentityForms(options: { dryRun?: boolean; applicationId?: string } = {}): Promise<DaIdFormSummary> {
  const dryRun = options.dryRun !== false;
  const settings = await loadOrderIntakeSettings(); // also creates the tables on first use
  const summary: DaIdFormSummary = { enabled: settings.daIdFormEnabled, dryRun, waiting: 0, sent: 0, skipped: 0, failed: 0, items: [] };
  if (!settings.daIdFormEnabled && !dryRun) {
    summary.note = 'Off: switch on "Email the SWDA form when a Direct Application has no NRIC / ID" in Training Provider → Order Enrolment Emails.';
    return summary;
  }
  const site = siteUrl();
  if (!site) {
    summary.note = 'The site address (NEXT_PUBLIC_BASE_URL) is not set, so the form link cannot be built.';
    return summary;
  }

  const { rows } = await pool.query(
    `SELECT da.id, da.application_id, da.trainee_name, NULLIF(TRIM(da.trainee_email), '') AS email,
            da.course_title, da.course_reference_number, da.course_run_id,
            da.course_start_date::text AS start_date, da.course_end_date::text AS end_date,
            (da.course_start_date >= ${SG_TODAY}) AS upcoming,
            cr.id AS run_uuid,
            r.id AS request_id, r.token, r.sent_count, r.last_sent_at, r.submitted_at
       FROM da_application da
       LEFT JOIN LATERAL (
         SELECT cr.id FROM course_run cr
          WHERE (cr.course_run_id = da.course_run_id OR cr.id::text = da.course_run_id)
            AND cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text, '') <> 'Cancelled'
          ORDER BY cr.created_at DESC NULLS LAST LIMIT 1
       ) cr ON TRUE
       LEFT JOIN da_identity_request r ON r.da_application_id = da.id
      WHERE da.auto_enrol_status = 'pending_identity'
        AND (NULLIF(TRIM(COALESCE(da.trainee_id, '')), '') IS NULL OR da.date_of_birth IS NULL
             OR NULLIF(TRIM(COALESCE(da.trainee_name, '')), '') IS NULL)
        AND ${enrollableDaStatusSql("LOWER(COALESCE(da.application_status, ''))")}
        AND ($1::text IS NULL OR da.application_id = $1 OR da.id::text = $1)
        AND ${await notStoppedSql(`'da:' || da.id::text`)}
      ORDER BY da.course_start_date ASC NULLS LAST, da.created_at ASC`,
    [options.applicationId || null],
  );
  summary.waiting = rows.length;
  if (!rows.length) return summary;

  const template = (await loadOrderEmailTemplates()).da_swda_form_request;
  const templateCc = splitAddresses(template.cc).valid;
  // Copied to the Finance and Operations teams (Company Setting → Teams), beside the template's own Cc.
  const teams = await loadStaffTeams().catch(() => ({} as Partial<StaffTeams>));

  for (const row of rows) {
    const item: DaIdFormItem = {
      applicationId: row.application_id, learner: row.trainee_name || '', email: row.email || '',
      course: row.course_title || '', runId: row.course_run_id || '', startDate: row.start_date, action: 'skipped',
    };
    summary.items.push(item);
    const skip = (reason: DaIdFormSkip | string) => { item.reason = reason; summary.skipped++; };
    if (row.submitted_at) { skip('form_submitted'); continue; }
    if (!row.upcoming) { skip('class_started'); continue; }
    if (!row.email) { skip('no_email'); continue; }
    if (!row.run_uuid) {
      // The form belongs to a class: create the class from TPGateway by its course run ID first.
      if (dryRun) { skip('class_not_in_tms'); item.reason = 'class_not_in_tms (it would be created from TPGateway first)'; continue; }
      const cls = await ensureDaClassInTms(String(row.course_run_id || '')).catch((e) => ({ status: 'failed' as const, reason: String(e?.message || e) }));
      if (cls.status !== 'found') { skip('class_not_in_tms'); continue; }
      row.run_uuid = cls.courseRunUuid;
    }
    const due = daIdFormDue(Number(row.sent_count || 0), row.last_sent_at);
    if (due !== 'first' && due !== 'reminder') { skip(due); continue; }

    const token: string = row.token || crypto.randomBytes(32).toString('base64url');
    const link = daIdFormLink(site, row.run_uuid, token);
    item.formLink = link;
    if (dryRun) { item.action = due === 'first' ? 'would_send' : 'would_remind'; continue; }

    // The token must be stored before the email leaves, or the link in it opens nothing.
    await pool.query(
      `INSERT INTO da_identity_request (da_application_id, application_id, course_run_uuid, token, email)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (da_application_id) DO UPDATE SET course_run_uuid = EXCLUDED.course_run_uuid, email = EXCLUDED.email, updated_at = NOW()`,
      [row.id, row.application_id, row.run_uuid, token, row.email],
    );
    try {
      const vars = {
        ...(await baseVars({
          orderNumber: row.application_id || '', courseTitle: row.course_title || '', courseCode: row.course_reference_number || '',
          startDate: row.start_date, endDate: row.end_date, courseRunId: row.course_run_id || '',
        })),
        LEARNER_NAME: row.trainee_name || 'Learner', APPLICATION_ID: row.application_id || '-',
        FORM_LINK: link, FORM_QR: daIdFormQrHtml(link, daIdFormQrUrl(site, token)),
      };
      const mail = renderOrderEmail(template, vars);
      const subject = due === 'reminder' ? `Reminder: ${mail.subject}` : mail.subject;
      const sent = await sendViaGmailOAuth({ to: row.email, cc: ccWithTeams('da_swda_form_request', templateCc, teams, [String(row.email)]), subject, html: mail.html });
      if (!sent.ok) throw new Error(sent.error || 'The email could not be sent');
      await pool.query(
        `UPDATE da_identity_request SET sent_count = sent_count + 1, last_sent_at = NOW(), last_error = NULL, updated_at = NOW()
          WHERE da_application_id = $1`, [row.id]);
      item.action = due === 'first' ? 'sent' : 'reminder_sent';
      summary.sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await pool.query(`UPDATE da_identity_request SET last_error = $2, updated_at = NOW() WHERE da_application_id = $1`, [row.id, message.slice(0, 500)])
        .catch(() => undefined);
      item.action = 'failed';
      item.reason = message;
      summary.failed++;
    }
  }
  return summary;
}

export interface DaFormAccess {
  /** da_identity_request.id */
  id: string;
  open: boolean;
  prefill: { traineeName: string; email: string; contactNumber: string };
}

/** The application behind a form link's `da` token, when it belongs to this class and still waits for an ID. */
export async function daForSwdaForm(token: string, runUuid: string): Promise<DaFormAccess | null> {
  if (!DA_ID_FORM_TOKEN_RE.test(token)) return null;
  try {
    await ensureOrderIntakeSchema();
    const row = (await pool.query(
      `SELECT r.id, da.trainee_name, da.trainee_email, da.trainee_phone,
              (COALESCE(cr.is_deleted, false) = false AND cr.class_status IS DISTINCT FROM 'Cancelled'
                AND (cr.end_date IS NULL OR ${SG_TODAY} <= cr.end_date + 30)
                AND ${enrollableDaStatusSql("LOWER(COALESCE(da.application_status, ''))")}) AS live
         FROM da_identity_request r
         JOIN da_application da ON da.id = r.da_application_id
         JOIN course_run cr ON cr.id = r.course_run_uuid
        WHERE r.token = $1 AND r.course_run_uuid = $2`,
      [token, runUuid],
    )).rows[0];
    if (!row) return null;
    return {
      id: row.id, open: !!row.live,
      prefill: { traineeName: row.trainee_name || '', email: row.trainee_email || '', contactNumber: String(row.trainee_phone || '').replace(/\D/g, '') },
    };
  } catch (e: any) {
    console.error('[da-id-form] link lookup failed:', e?.message);
    return null;
  }
}

/** The form link of a token, for the QR image. Null when the token is not a live one. */
export async function daIdFormLinkForToken(token: string): Promise<string | null> {
  if (!DA_ID_FORM_TOKEN_RE.test(token)) return null;
  await ensureOrderIntakeSchema();
  const row = (await pool.query(`SELECT course_run_uuid FROM da_identity_request WHERE token = $1`, [token])).rows[0];
  const site = siteUrl();
  return row && site ? daIdFormLink(site, row.course_run_uuid, token) : null;
}

/**
 * The learner submitted the form: write the NRIC / ID and date of birth to the application and
 * run the normal automation for it (SSG enrolment → grant → class → Google event → invoice).
 * The application's own values are kept where it has them; only blanks are filled.
 */
export async function onDaIdentityFormSubmitted(
  requestId: string,
  details: { nric: string; dateOfBirth?: string | null; contactNumber?: string | null },
  enrolmentDetailRequestId?: string | null,
): Promise<void> {
  try {
    const req = (await pool.query(
      `UPDATE da_identity_request
          SET submitted_at = COALESCE(submitted_at, NOW()), enrolment_detail_request_id = COALESCE($2, enrolment_detail_request_id),
              last_error = NULL, updated_at = NOW()
        WHERE id = $1 RETURNING da_application_id`, [requestId, enrolmentDetailRequestId || null])).rows[0];
    if (!req) return;
    const daId: string = req.da_application_id;
    const updated = await pool.query(
      `UPDATE da_application
          SET trainee_id = COALESCE(NULLIF(TRIM(trainee_id), ''), $2),
              date_of_birth = COALESCE(date_of_birth, $3::date),
              trainee_phone = COALESCE(NULLIF(TRIM(trainee_phone), ''), $4),
              auto_enrol_status = 'pending', auto_enrol_error = NULL, updated_at = NOW()
        WHERE id = $1 AND auto_enrol_status = 'pending_identity'
        RETURNING id`,
      [daId, details.nric, details.dateOfBirth || null, String(details.contactNumber || '').replace(/\D/g, '') || null],
    );
    if (!updated.rows.length) return; // staff completed the details meanwhile: their run handles it
    const { processDirectApplication } = await import('./autoEnrolDirectApplications');
    const result = await processDirectApplication(daId, undefined, { onlyUnenrolled: true });
    // The application's own enrolment covers this learner: take the form out of the staff queue
    // (E-Attendance → Enrolment Requests), so nobody enrols the learner a second time.
    if (result?.enrolmentId && enrolmentDetailRequestId) {
      await pool.query(
        `UPDATE enrolment_detail_request
            SET status = 'enrolled', enrolment_ref = COALESCE(enrolment_ref, $2), last_error = NULL, processed_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status <> 'enrolled'`, [enrolmentDetailRequestId, result.enrolmentId]);
    }
    if (!result?.success) console.warn(`[da-id-form] application ${result?.applicationId || daId} did not finish: ${result?.error || result?.failedStep}`);
  } catch (e: any) {
    console.error('[da-id-form] could not continue the application:', e?.message);
  }
}

/** For the admin escalation: what the learner was sent, per application id. */
export async function daIdFormStatusByApplication(): Promise<Map<string, { sentCount: number; lastSentAt: string | null }>> {
  const out = new Map<string, { sentCount: number; lastSentAt: string | null }>();
  try {
    await ensureOrderIntakeSchema();
    const { rows } = await pool.query(`SELECT application_id, sent_count, last_sent_at FROM da_identity_request WHERE submitted_at IS NULL`);
    for (const r of rows) if (r.application_id) out.set(r.application_id, { sentCount: Number(r.sent_count || 0), lastSentAt: r.last_sent_at ? new Date(r.last_sent_at).toISOString() : null });
  } catch (e: any) {
    console.warn('[da-id-form] status lookup failed:', e?.message);
  }
  return out;
}
