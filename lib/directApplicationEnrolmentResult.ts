/**
 * A Direct Application's enrolment result to the Finance team to check (template da_enrolment_result in
 * Training Provider → Templates → Order Enrolment Emails → Direct Application flow; To the Finance team
 * while its To is empty, Cc the Operations team). Rule: ./directApplicationEnrolmentResultRule.ts.
 */
import pool from './db';
import { loadTrainingProviderEmailConfig, sendGmail } from './trainerInvitationSender';
import { loadOrderEmailTemplates } from './orderIntake/orderIntakeSettings';
import { courseDatesLabel, renderOrderEmail, splitAddresses } from './orderIntake/orderIntakeRule';
import { getTrainingPartnerIdentifiers } from './trainingPartnerIdentifiers';
import { loadStaffTeams, staffTeamEmails } from './staffTeams/staffTeams';
import { ccWithTeams, EMAIL_TEAM_TO_FALLBACK } from './staffTeams/staffTeamRule';
import {
  daEnrolmentOutcome, daEnrolmentResultHtml, daEnrolmentResultKey, daEnrolmentSummary, type DaEnrolmentFunding, type DaEnrolmentOutcome,
} from './directApplicationEnrolmentResultRule';

export interface DaEnrolmentResultEmail { email: string; to: string[]; cc: string[] }

/** Never throws: the enrolment itself is done whatever happens to this email. */
export async function reportDaEnrolmentResult(
  appId: string,
  result: { skipped?: boolean; enrolmentId?: string | null; failedStep?: string | null; error?: string | null },
  options: { dryRun?: boolean } = {},
): Promise<DaEnrolmentResultEmail> {
  const out: DaEnrolmentResultEmail = { email: 'nothing to report', to: [], cc: [] };
  try {
    const outcome: DaEnrolmentOutcome | null = daEnrolmentOutcome(result);
    if (!outcome) return out;
    const da = (await pool.query(
      `SELECT application_id, trainee_name, course_title, course_run_id::text AS course_run_id,
              course_start_date::text AS start_date, course_end_date::text AS end_date,
              skillsfuture_credit::float8 AS sfc, skillsfuture_credit_claim_id AS claim_id, grant_id
         FROM da_application WHERE id = $1 LIMIT 1`, [appId])).rows[0];
    if (!da?.application_id) return out;
    const key = daEnrolmentResultKey(da.application_id, outcome);
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
    if ((await pool.query(`SELECT 1 FROM da_escalation_log WHERE issue_key = $1 LIMIT 1`, [key])).rowCount) {
      out.email = 'already sent for this result';
      return out;
    }

    let grants: DaEnrolmentFunding['grants'] = [];
    if (outcome.kind === 'enrolled') {
      grants = (await pool.query<DaEnrolmentFunding['grants'][number]>(
        `SELECT DISTINCT ON (grant_id) grant_id AS id, funding_scheme_code AS scheme, status,
                (CASE WHEN COALESCE(approved_grant_amount, 0) > 0 THEN approved_grant_amount ELSE estimated_grant_amount END)::float8 AS amount
           FROM ssg_grants WHERE LOWER(TRIM(enrollment_id)) = LOWER(TRIM($1)) AND NULLIF(TRIM(grant_id), '') IS NOT NULL
          ORDER BY grant_id`, [outcome.enrolmentId]).catch(() => ({ rows: [] }))).rows;
      if (!grants.length && String(da.grant_id || '').trim()) grants = [{ id: String(da.grant_id).trim() }];
    }
    const template = (await loadOrderEmailTemplates()).da_enrolment_result;
    const own = splitAddresses(template.to).valid;
    out.to = own.length ? own : await staffTeamEmails(EMAIL_TEAM_TO_FALLBACK.da_enrolment_result);
    const teams = await loadStaffTeams().catch(() => ({}));
    out.cc = ccWithTeams('da_enrolment_result', splitAddresses(template.cc).valid, teams, out.to);
    const company = await getTrainingPartnerIdentifiers().catch(() => null);
    const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
    const mail = renderOrderEmail(template, {
      SUMMARY: daEnrolmentSummary(outcome),
      RESULT: daEnrolmentResultHtml(outcome, { grants, skillsFutureCredit: da.sfc, claimId: da.claim_id }),
      LEARNER_NAME: da.trainee_name || '(name not recorded)',
      APPLICATION_ID: da.application_id,
      ENROLMENT_ID: outcome.kind === 'enrolled' ? outcome.enrolmentId : 'none',
      COURSE_TITLE: da.course_title || '',
      COURSE_RUN_ID: da.course_run_id || '',
      COURSE_DATES: courseDatesLabel(da.start_date, da.end_date),
      SITE_LINK: site,
      COMPANY_NAME: company?.name || company?.companyShortname || '',
    });
    if (options.dryRun) { out.email = 'dry run'; return out; }
    if (!out.to.length) {
      out.email = 'skipped: no To address in the template and no member in the Finance team (Company Setting → Teams)';
      console.warn(`⚠️ [da-enrolment-result] ${da.application_id}: ${out.email}`);
      return out;
    }
    const tp = await loadTrainingProviderEmailConfig().catch(() => null);
    if (!tp) { out.email = 'skipped: Gmail not configured'; return out; }
    // sendGmail takes one To; the other To addresses ride in Cc.
    await sendGmail(tp, out.to[0], mail.subject, mail.html, [...out.to.slice(1), ...out.cc]);
    await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
      VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [key]);
    out.email = 'sent';
    console.log(`📧 [da-enrolment-result] ${da.application_id}: ${daEnrolmentSummary(outcome)} → ${[...out.to, ...out.cc].join(', ')}`);
    return out;
  } catch (e: any) {
    console.error('[da-enrolment-result] failed:', e?.message);
    return { ...out, email: `failed: ${e?.message || e}` };
  }
}
