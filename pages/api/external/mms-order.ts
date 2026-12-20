import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { runOrderIntake, INTAKE_COLUMNS, orderItemReceipts } from '../../../lib/orderIntake/orderIntake';
import { ensureOrderIntakeSchema } from '../../../lib/orderIntake/orderIntakeSchema';
import { loadOrderIntakeSettings } from '../../../lib/orderIntake/orderIntakeSettings';
import { historicalCalendarBackfill, isHistoricalCalendarScope } from '../../../lib/orderIntake/historicalCalendarBackfill';

/**
 * External API: a new storefront (ai-mms) order for a funded course → class → SWDA enrolment.
 *
 * TRIGGER (no scheduled job, user rule 2026-12-17): the storefront (ai-mms,
 * MMD_Courses_Model_LmsOrderPush) POSTs each order the moment it is placed or cancelled, with
 * all its details as registration-feed receipts in `orders`: learner (name, email, phone),
 * course (code, title), class dates, course run ID, sponsorship, company, quantity, payment.
 * The call also reads the registration feed (`pull`), so an order an earlier call missed comes
 * in with the next one, and moves every open order forward. The answer's `savedItemIds` lists
 * the posted order items the TMS now holds; the storefront emails an escalation for any that is
 * missing, after looking again with GET ?orderItemIds= when the answer was slow.
 *
 * What happens to an order (lib/orderIntake/orderIntake.ts, rule orderIntakeRule.ts):
 *   funded (TGS) course only → find the class's course run, else import or create it on
 *   TPGateway → the form is emailed first (self-sponsored, or no sponsorship given: the SWDA or
 *   IBF Personal Form; company-sponsored: the company form) → the form comes back →
 *   self: enrolled on TPGateway, the enrolment result emailed to Finance and Operations, and only
 *   then the learner joins the class (Admin Calendar → Google Calendar) and is invoiced;
 *   company: the learners are released to enrolment at once when the documents cover every
 *   learner and auto-enrol is on, else they wait until staff verify the documents (Enrol all).
 *   No scheduled job: an order that waits for its course run moves on with the next call here or
 *   Retry on the order. A waiting invoice (SSG grant, SkillsFuture Credit claim ID) is tried again by
 *   the TMS itself (billOrderAgainSoon, then every Direct Application run), or POST /api/external/order-invoices.
 *   A C-code (non-WSQ) order is left to the storefront.
 *
 * POST /api/external/mms-order
 * Headers: x-api-key: <EXTERNAL_API_KEY_FOR_CLAWDBOT>
 * Body: dryRun    default true: report what would happen; save and send nothing
 *       orders    optional: [{ orderItemId, orderNumber, courseCode, courseTitle, startDate,
 *                 endDate, courseRunId, sponsorship ('Self-Sponsored' | 'Employer-Sponsored'),
 *                 quantity, buyer: { name, email, phone }, company: { name, uen, contactName,
 *                 contactEmail, contactPhone }, cancelled }] (a registration-feed receipt is
 *                 accepted as is)
 *       order     optional: one such order
 *       pull      default true: also read the storefront's registration feed
 *       intakeId  optional: move only this saved order forward (retry)
 *       calendarOnly  optional: repair only the supplied orders or intakeId, with no email or SSG writes
 *       historicalCalendar  preview an MMS placement window bounded by item IDs; include applyItemIds
 *                           to replay only the selected calendar records
 *
 * GET /api/external/mms-order → the last 50 orders and their state (no personal details
 * beyond the buyer's name and email).
 * GET /api/external/mms-order?orderItemIds=123,124 → the storefront's receipt check: which of
 * these order items the TMS holds, with their state and `tracker`, the order's steps for the
 * storefront's admin order page (lib/orderIntake/orderTrackerRule.ts; no personal details).
 */

async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
      if (req.query.orderItemIds !== undefined) {
        const ids = String(req.query.orderItemIds).split(',').map((v) => Number(v.trim()))
          .filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
        if (!ids.length) return res.status(400).json({ success: false, error: 'orderItemIds: give order item IDs, comma separated' });
        const settings = await loadOrderIntakeSettings();
        return res.status(200).json({ success: true, enabled: settings.enabled, orders: await orderItemReceipts(ids) });
      }
      await ensureOrderIntakeSchema();
      const rows = (await pool.query(`SELECT ${INTAKE_COLUMNS} FROM order_intake ORDER BY created_at DESC LIMIT 50`)).rows;
      return res.status(200).json({ success: true, settings: await loadOrderIntakeSettings(), orders: rows.map(({ token, ...row }) => row) });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method not allowed' });
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (body.historicalCalendar !== undefined) {
      if (!isHistoricalCalendarScope(body.historicalCalendar)) {
        return res.status(400).json({ success: false, error: 'Invalid historical calendar scope' });
      }
      const result = await historicalCalendarBackfill(body.historicalCalendar);
      return res.status(result.conflict ? 409 : 200).json({ success: !result.conflict, ...result });
    }
    const input = { ...req.query, ...body } as Record<string, unknown>;
    const off = (v: unknown) => v === false || v === 'false' || v === '0';
    const orders = [...(Array.isArray(body.orders) ? body.orders : []), ...(body.order && typeof body.order === 'object' ? [body.order] : [])];
    const intakeId = typeof input.intakeId === 'string' && input.intakeId.trim() ? input.intakeId.trim() : undefined;
    const calendarOnly = body.calendarOnly === true;
    if (calendarOnly && !orders.length && !intakeId) {
      return res.status(400).json({ success: false, error: 'Supply the orders or intake ID to repair' });
    }
    const report = await runOrderIntake({
      dryRun: !off(input.dryRun),
      orders,
      pull: !off(input.pull),
      intakeId, calendarOnly,
    });
    return res.status(200).json({ success: true, ...report });
  } catch (err) {
    console.error('❌ mms-order error:', err);
    return res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Internal server error' });
  }
}

export default withServiceAuth(handler);
