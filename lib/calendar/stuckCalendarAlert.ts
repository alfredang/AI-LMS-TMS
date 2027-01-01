/**
 * Emails staff the classes whose Admin Calendar change could not be written to Google Calendar. Called by the
 * calendar worker every 10 minutes (googleCalendarWriter.ts), not by a Scheduler job: it reads the queue only
 * and writes nothing to Google.
 * Wording, To and Cc: Training Provider → Templates → Order Enrolment Emails → Google Calendar Not Updated;
 * while its To is empty, the Escalation Recipients of the Direct Application job in Scheduler. The
 * Operations team is always added. Rule: ./stuckCalendarRule.ts.
 */
import pool from '../db';
import { loadTrainingProviderEmailConfig, sendGmail } from '../trainerInvitationSender';
import { daStaffEmailRecipients } from '../directApplicationEscalation';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { orderReviewRecipients } from '../staffTeams/staffTeamRule';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { loadOrderEmailTemplates } from '../orderIntake/orderIntakeSettings';
import { renderOrderEmail } from '../orderIntake/orderIntakeRule';
import {
  CALENDAR_MAX_ATTEMPTS, stuckCalendarItemsHtml, stuckCalendarKey, stuckCalendarSummary, stuckUpdatesToSend,
  type StuckCalendarUpdate,
} from './stuckCalendarRule';

const SG_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;

/** Classes still to come, or running, whose change failed every try. */
export async function loadStuckCalendarUpdates(): Promise<StuckCalendarUpdate[]> {
  const { rows } = await pool.query(`SELECT q.class_key, q.last_result, cr.course_run_id, c.title,
      to_char(COALESCE(cr.start_date, q.booking_start), 'YYYY-MM-DD') AS start_date
    FROM admin_calendar_status_queue q
    LEFT JOIN course_run cr ON cr.id::text = q.class_key LEFT JOIN course c ON c.id = cr.course_id
    WHERE q.attempts >= ${CALENDAR_MAX_ATTEMPTS}
      AND COALESCE(cr.end_date, cr.start_date, q.booking_start) >= ${SG_TODAY}
    ORDER BY COALESCE(cr.start_date, q.booking_start) LIMIT 100`);
  return rows.map(r => ({ key: r.class_key, courseRunId: r.course_run_id, courseTitle: r.title, startDate: r.start_date, reason: r.last_result }));
}

export async function alertStuckCalendarUpdates(options: { dryRun?: boolean } = {}) {
  const open = await loadStuckCalendarUpdates();
  if (!open.length) return { open: 0, sent: 0, email: 'nothing to report' };
  await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
    issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (issue_key, sent_on))`);
  const sentToday = (await pool.query<{ issue_key: string }>(
    `SELECT issue_key FROM da_escalation_log WHERE sent_on = ${SG_TODAY} AND issue_key LIKE 'calendar_update:%'`)).rows.map(r => r.issue_key);
  const items = stuckUpdatesToSend(open, sentToday, !!options.dryRun);
  if (!items.length) return { open: open.length, sent: 0, email: 'already sent today for every class' };

  const template = (await loadOrderEmailTemplates()).calendar_update_failed;
  const recipients = orderReviewRecipients(await daStaffEmailRecipients(template), await loadStaffTeams().catch(() => ({})));
  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  const mail = renderOrderEmail(template, {
    SUMMARY: stuckCalendarSummary(items.length), OPEN_COUNT: String(items.length), ITEMS: stuckCalendarItemsHtml(items),
    CALENDAR_LINK: `${site}/?view=viewCalendar`, SITE_LINK: site, COMPANY_NAME: company?.name || company?.companyShortname || '',
  });
  if (options.dryRun) return { open: open.length, sent: 0, email: 'dry run', recipients, ...mail };
  if (!recipients.length) return { open: open.length, sent: 0, email: 'skipped: no recipients set' };
  const tp = await loadTrainingProviderEmailConfig().catch(() => null);
  if (!tp) return { open: open.length, sent: 0, email: 'skipped: Gmail not configured' };
  await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
  await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on) SELECT k, ${SG_TODAY} FROM unnest($1::text[]) k
    ON CONFLICT DO NOTHING`, [items.map(i => stuckCalendarKey(i.key))]);
  console.log(`📧 [calendar-status] ${items.length} class(es) not updated → ${recipients.join(', ')}`);
  return { open: open.length, sent: items.length, email: 'sent', recipients };
}
