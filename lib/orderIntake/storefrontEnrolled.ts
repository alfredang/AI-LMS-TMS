import pool from '../db';
import { mmsCalendarConfig } from '../calendar/mmsCalendarConfig';
import { calendarHasLearnersSql } from '../calendar/myCalendarRule';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { notStoppedSql } from '../sop/workflowStop';
import { companyOrderOnAdminCalendarSql } from './companyOrderCalendarRule';

/**
 * Tell the storefront (ai-mms) that a website order is enrolled, so it sets the order's status to
 * Enrolled (user rule, 2026-12-17: "when you got a successful enrollment from ai-lms-tms and add to
 * the TMS admin calendar, then send the trigger back to update the order status to enrolled").
 *
 * An order item is reported once: its order_intake row is Enrolled (every learner enrolled on
 * TPGateway) and its class is on the TMS Admin Calendar with learners (calendarHasLearnersSql).
 * POST <storefront>/courses/api_tms_order_enrolled with the registration feed key; the storefront
 * changes the status only once every funded item of the order is reported, and never touches a
 * completed or cancelled order. Not reported yet: the storefront order keeps Pending / Processing.
 * Never throws into the order flow; a failed call is tried again after the next order step.
 */

export interface StorefrontEnrolledRow { id: string; order_number: string; order_item_id: string; course_run_id: string | null }
export interface StorefrontEnrolledOrder { orderNumber: string; orderItemIds: number[]; courseRunId: string; intakeIds: string[] }

/** The rows of one storefront order, in one entry of the call. Pure. */
export function storefrontEnrolledPayload(rows: StorefrontEnrolledRow[]): StorefrontEnrolledOrder[] {
  const byOrder = new Map<string, StorefrontEnrolledOrder>();
  for (const r of rows) {
    const number = String(r.order_number || '').trim();
    const itemId = Number(r.order_item_id);
    if (!number || !Number.isSafeInteger(itemId) || itemId <= 0) continue;
    const entry = byOrder.get(number) || { orderNumber: number, orderItemIds: [], courseRunId: '', intakeIds: [] };
    entry.orderItemIds.push(itemId);
    entry.intakeIds.push(r.id);
    if (!entry.courseRunId && r.course_run_id) entry.courseRunId = String(r.course_run_id);
    byOrder.set(number, entry);
  }
  return Array.from(byOrder.values());
}

/** The storefront has the report (whatever it did with the order); anything else is tried again. Pure. */
export function storefrontHasReport(result: string | undefined): boolean {
  return ['enrolled', 'already_enrolled', 'waiting', 'unchanged'].includes(String(result || ''));
}

export interface StorefrontEnrolledReport { sent: number; steps: string[] }

export async function reportEnrolledOrdersToStorefront(options: { intakeIds?: string[] } = {}): Promise<StorefrontEnrolledReport> {
  const out: StorefrontEnrolledReport = { sent: 0, steps: [] };
  const config = await mmsCalendarConfig().catch(() => null);
  if (!config) return out;
  await ensureOrderIntakeSchema();
  const rows = (await pool.query<StorefrontEnrolledRow>(
    `SELECT oi.id::text AS id, oi.order_number, oi.order_item_id::text AS order_item_id, cr.course_run_id::text AS course_run_id
       FROM order_intake oi JOIN course_run cr ON cr.id = oi.course_run_uuid
      WHERE oi.source = 'ai-mms' AND oi.state = 'enrolled' AND oi.cancelled_at IS NULL AND NOT oi.historical_calendar_only
        AND ${await notStoppedSql(`'order:' || oi.id::text`)}
        AND oi.storefront_enrolled_at IS NULL AND NULLIF(TRIM(oi.order_number), '') IS NOT NULL
        -- A company order needs the whole group's roster placement and a visible Admin Calendar run.
        AND (CASE WHEN oi.form_kind = 'company'
               THEN oi.calendar_result IS NOT NULL AND ${companyOrderOnAdminCalendarSql()}
               ELSE ${calendarHasLearnersSql('cr')} END)
        ${options.intakeIds?.length ? 'AND oi.id = ANY($1::uuid[])' : ''}
      ORDER BY oi.created_at LIMIT 200`,
    options.intakeIds?.length ? [options.intakeIds] : [],
  )).rows;
  const orders = storefrontEnrolledPayload(rows);
  for (let i = 0; i < orders.length; i += 50) {
    const batch = orders.slice(i, i + 50);
    let answer: any = null;
    try {
      const res = await fetch(new URL('courses/api_tms_order_enrolled', config.baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': config.apiKey },
        body: JSON.stringify({ dryRun: false, orders: batch.map(({ intakeIds, ...o }) => o) }),
        signal: AbortSignal.timeout(20000),
      });
      answer = res.ok ? await res.json() : null;
      if (!answer) out.steps.push(`Storefront order status: HTTP ${res.status}, tried again after the next step`);
    } catch (e: any) {
      out.steps.push(`Storefront order status: not reached (${e?.message || 'error'}), tried again after the next step`);
    }
    if (!answer?.success || !Array.isArray(answer.results)) continue;
    for (const order of batch) {
      const r = answer.results.find((x: any) => x?.orderNumber === order.orderNumber);
      const text = r ? `${r.result}${r.detail ? `: ${r.detail}` : ''}` : 'no answer for this order';
      out.steps.push(`Storefront order ${order.orderNumber}: ${text}`);
      if (!storefrontHasReport(r?.result)) continue;
      await pool.query(
        `UPDATE order_intake SET storefront_enrolled_at = NOW(), storefront_enrolled_result = $2 WHERE id = ANY($1::uuid[])`,
        [order.intakeIds, text.slice(0, 500)]);
      out.sent++;
    }
  }
  return out;
}
