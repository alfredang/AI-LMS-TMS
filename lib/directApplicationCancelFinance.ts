/**
 * Tell the Finance team which QuickBooks invoices a cancelled Direct Application had and what
 * became of each. Wording, To and Cc: Training Provider → Templates → Order Enrolment Emails →
 * Direct Application flow → Cancelled: Invoices to Finance; while its To list is empty, the Finance
 * team of Company Setting → Teams. Never code. Rule: ./directApplicationCancelFinanceRule.ts.
 */
import pool from './db';
import { loadTrainingProviderEmailConfig, sendGmail } from './trainerInvitationSender';
import { loadOrderEmailTemplates } from './orderIntake/orderIntakeSettings';
import { renderOrderEmail, splitAddresses } from './orderIntake/orderIntakeRule';
import { getTrainingPartnerIdentifiers } from './trainingPartnerIdentifiers';
import { staffTeamEmails } from './staffTeams/staffTeams';
import { EMAIL_TEAM_TO_FALLBACK } from './staffTeams/staffTeamRule';
import {
  daCancelFinanceItemsHtml, daCancelFinanceKey, daCancelFinanceSummary, type DaCancelledInvoice,
} from './directApplicationCancelFinanceRule';

export interface DaCancelFinanceResult { email: string; to: string | null; cc: string[]; subject?: string }

const fmt = (d: unknown) => (d ? new Date(d as string).toLocaleDateString('en-GB', { timeZone: 'Asia/Singapore', day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** Never throws: a failed alert must not undo or block a cancellation. */
export async function alertFinanceOfDaCancellation(
  applicationId: string, items: DaCancelledInvoice[], options: { dryRun?: boolean; previewTo?: string } = {},
): Promise<DaCancelFinanceResult> {
  const result: DaCancelFinanceResult = { email: 'nothing to report', to: null, cc: [] };
  try {
    if (!items.length) return result;
    const template = (await loadOrderEmailTemplates()).da_cancellation_finance;
    // To: the template's list; while it is empty, the Finance team of Company Setting → Teams.
    const own = splitAddresses(template.to).valid;
    const to = options.previewTo ? [options.previewTo.trim().toLowerCase()] : own.length ? own : await staffTeamEmails(EMAIL_TEAM_TO_FALLBACK.da_cancellation_finance);
    const cc = options.previewTo ? [] : splitAddresses(template.cc).valid.filter((a) => !to.includes(a));
    result.to = to[0] ?? null;
    result.cc = [...to.slice(1), ...cc];

    const da = (await pool.query(
      `SELECT trainee_name, course_title, course_run_id::text AS course_run_id, course_start_date, course_end_date
         FROM da_application WHERE application_id = $1 LIMIT 1`, [applicationId])).rows[0] || {};
    const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
    const company = await getTrainingPartnerIdentifiers().catch(() => null);
    const dates = [fmt(da.course_start_date), fmt(da.course_end_date)].filter(Boolean);
    const mail = renderOrderEmail(template, {
      SUMMARY: daCancelFinanceSummary(items),
      APPLICATION_ID: applicationId,
      LEARNER_NAME: da.trainee_name || '(name not recorded)',
      COURSE_TITLE: da.course_title || '',
      COURSE_RUN_ID: da.course_run_id || '',
      COURSE_DATES: dates.length === 2 && dates[0] !== dates[1] ? `${dates[0]} to ${dates[1]}` : (dates[0] || 'dates not recorded'),
      ITEMS: daCancelFinanceItemsHtml(items),
      SITE_LINK: site,
      COMPANY_NAME: company?.name || company?.companyShortname || '',
    });
    result.subject = mail.subject;
    if (options.dryRun) { result.email = 'dry run'; return result; }

    const key = daCancelFinanceKey(applicationId, items);
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
    if (!options.previewTo) {
      const already = await pool.query(`SELECT 1 FROM da_escalation_log WHERE issue_key = $1 LIMIT 1`, [key]);
      if (already.rowCount) { result.email = 'already sent for this outcome'; return result; }
    }
    if (!to.length) {
      result.email = 'skipped: no To address in the template and no member in the Finance team (Company Setting → Teams)';
      console.warn(`⚠️ [da-cancel-finance] ${applicationId}: ${result.email}`);
      return result;
    }
    const tp = await loadTrainingProviderEmailConfig().catch(() => null);
    if (!tp) { result.email = 'skipped: Gmail not configured'; return result; }
    // Every To address is a recipient; sendGmail takes one To, so the others ride in Cc.
    await sendGmail(tp, to[0], mail.subject, mail.html, result.cc);
    if (!options.previewTo) {
      await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on)
        VALUES ($1, (NOW() AT TIME ZONE 'Asia/Singapore')::date) ON CONFLICT DO NOTHING`, [key]);
    }
    result.email = 'sent';
    console.log(`📧 [da-cancel-finance] ${applicationId}: ${daCancelFinanceSummary(items)} → ${[to[0], ...result.cc].join(', ')}`);
    return result;
  } catch (error) {
    result.email = `failed: ${error instanceof Error ? error.message : String(error)}`;
    console.warn(`⚠️ [da-cancel-finance] ${applicationId}: ${result.email}`);
    return result;
  }
}
