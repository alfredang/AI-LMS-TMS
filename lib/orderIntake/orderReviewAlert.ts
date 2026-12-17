/**
 * Website orders that stopped at Needs attention (state 'review'): tell staff by email.
 * Wording, To and Cc: Training Provider → Templates → Order Enrolment Emails → Needs Attention Alert;
 * while its To is empty, the Escalation Recipients of the Direct Application job in Scheduler. Never code.
 * The Operations team (Company Setting → Teams) is always added: a stopped order, a failed TPGateway
 * enrolment among them, is escalated to Operations (orderReviewRecipients, user rule 2026-12-17).
 * Rule and wording helpers: ./orderIntakeRule.ts.
 */
import pool from '../db';
import { loadTrainingProviderEmailConfig, sendGmail } from '../trainerInvitationSender';
import { daStaffEmailRecipients } from '../directApplicationEscalation';
import { loadStaffTeams } from '../staffTeams/staffTeams';
import { orderReviewRecipients } from '../staffTeams/staffTeamRule';
import { getTrainingPartnerIdentifiers } from '../trainingPartnerIdentifiers';
import { loadOrderEmailTemplates } from './orderIntakeSettings';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import {
  orderReviewAlertKey, orderReviewItemsHtml, orderReviewItemsToSend, orderReviewSummary, renderOrderEmail,
  type OrderReviewItem,
} from './orderIntakeRule';

const SG_TODAY = `(NOW() AT TIME ZONE 'Asia/Singapore')::date`;

export interface OrderReviewAlertSummary {
  /** Orders waiting at Needs attention now. */
  open: number;
  /** Orders this email carries: those not emailed today. */
  sendNow: number;
  items: OrderReviewItem[];
  to: string | null;
  cc: string[];
  email: string;
  subject?: string;
}

export async function loadOrdersInReview(): Promise<OrderReviewItem[]> {
  await ensureOrderIntakeSchema();
  const { rows } = await pool.query(
    `SELECT id, order_number, buyer_name, buyer_email, course_code, course_title,
            to_char(start_date, 'DD Mon YYYY') AS start_date, sponsorship, last_error, updated_at
       FROM order_intake
      WHERE state = 'review' AND cancelled_at IS NULL AND NOT historical_calendar_only
      ORDER BY updated_at
      LIMIT 200`);
  return rows.map((r) => ({
    id: String(r.id), orderNumber: r.order_number, buyerName: r.buyer_name, buyerEmail: r.buyer_email,
    courseCode: r.course_code || '', courseTitle: r.course_title, startDate: r.start_date,
    sponsorship: r.sponsorship || 'unknown', reason: r.last_error,
    stoppedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  }));
}

/**
 * Email staff the orders waiting at Needs attention. Called after every real run of the order flow;
 * dryRun lists and sends nothing; previewTo sends the full list to that address only.
 */
export async function alertOrdersInReview(options: { dryRun?: boolean; previewTo?: string } = {}): Promise<OrderReviewAlertSummary> {
  const open = await loadOrdersInReview();
  const template = (await loadOrderEmailTemplates()).order_review_alert;
  const recipients = options.previewTo
    ? [options.previewTo.trim().toLowerCase()]
    : orderReviewRecipients(await daStaffEmailRecipients(template), await loadStaffTeams().catch(() => ({})));
  const summary: OrderReviewAlertSummary = {
    open: open.length, sendNow: 0, items: [], to: recipients[0] ?? null, cc: recipients.slice(1), email: 'nothing to report',
  };
  if (!open.length) return summary;

  const sentToday = await pool.query<{ issue_key: string }>(
    `SELECT issue_key FROM da_escalation_log WHERE sent_on = ${SG_TODAY} AND issue_key LIKE 'order_review:%'`)
    .then((r) => r.rows.map((x) => x.issue_key)).catch(() => [] as string[]);
  const items = orderReviewItemsToSend(open, sentToday, !!options.previewTo || !!options.dryRun);
  summary.items = items;
  summary.sendNow = items.length;
  if (!items.length) { summary.email = 'already sent today for every open order'; return summary; }

  const site = (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  const company = await getTrainingPartnerIdentifiers().catch(() => null);
  const mail = renderOrderEmail(template, {
    SUMMARY: orderReviewSummary(items.length),
    OPEN_COUNT: String(items.length),
    ITEMS: orderReviewItemsHtml(items),
    ORDERS_LINK: `${site}/?view=orderEnrolmentEmails`,
    SITE_LINK: site,
    COMPANY_NAME: company?.name || company?.companyShortname || '',
  });
  summary.subject = mail.subject;
  if (options.dryRun) { summary.email = 'dry run'; return summary; }
  if (!recipients.length) {
    summary.email = 'skipped: no recipients set (Needs Attention Alert template, Scheduler Escalation Recipients, or the Operations team in Company Setting → Teams)';
    return summary;
  }
  const tp = await loadTrainingProviderEmailConfig().catch(() => null);
  if (!tp) { summary.email = 'skipped: Gmail not configured'; return summary; }
  await sendGmail(tp, recipients[0], mail.subject, mail.html, recipients.slice(1));
  if (!options.previewTo) {
    await pool.query(`CREATE TABLE IF NOT EXISTS da_escalation_log (
      issue_key TEXT NOT NULL, sent_on DATE NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issue_key, sent_on))`);
    await pool.query(`INSERT INTO da_escalation_log (issue_key, sent_on) SELECT k, ${SG_TODAY} FROM unnest($1::text[]) k
      ON CONFLICT DO NOTHING`, [items.map((i) => orderReviewAlertKey(i.id))]);
  }
  summary.email = 'sent';
  console.log(`📧 [order-review-alert] ${items.length} order(s) → ${recipients.join(', ')}`);
  return summary;
}
