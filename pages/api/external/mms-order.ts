import { withServiceAuth } from '@lib/auth/withAuth';
import type { NextApiRequest, NextApiResponse } from 'next';
import pool from '../../../lib/db';
import { runOrderIntake, INTAKE_COLUMNS, type OrderIntakeRunReport } from '../../../lib/orderIntake/orderIntake';
import { ensureOrderIntakeSchema } from '../../../lib/orderIntake/orderIntakeSchema';
import { loadOrderIntakeSettings } from '../../../lib/orderIntake/orderIntakeSettings';
import { historicalCalendarBackfill, isHistoricalCalendarScope } from '../../../lib/orderIntake/historicalCalendarBackfill';

/**
 * External API: a new storefront (ai-mms) order for a funded course → class → SWDA enrolment.
 *
 * TRIGGER: the storefront calls this when an order is placed (its backend worker POSTs the
 * order). Job `process_storefront_orders` (every 10 minutes, 7 AM to 11 PM SGT, tenant opt-in)
 * also reads the storefront's registration feed, so an order is picked up even when that call
 * is missed, and moves every open order forward (class being created on TPGateway, retries).
 *
 * What happens to an order (lib/orderIntake/orderIntake.ts, rule orderIntakeRule.ts):
 *   funded (TGS) course only → find the class, else import or create the course run on
 *   TPGateway → self-sponsored: learner joins the class (Admin Calendar → Google Calendar) and
 *   gets the SWDA form; company-sponsored: the company gets the company form → the form comes
 *   back → self: enrolled on TPGateway; company: enrolled after staff verify the documents →
 *   form data emailed to staff. A C-code (non-WSQ) order is left to the storefront.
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
 */
export async function runAutomation(): Promise<OrderIntakeRunReport | { skipped: string }> {
  const settings = await loadOrderIntakeSettings();
  if (!settings.enabled) return { skipped: 'The order enrolment flow is off (Training Provider → Order Enrolment Emails)' };
  return runOrderIntake({ dryRun: false });
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method === 'GET') {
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
