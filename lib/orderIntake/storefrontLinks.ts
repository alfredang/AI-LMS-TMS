import pool from '../db';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { orderFormDestination, storefrontLinkValid, type OrderFormDestination, type StorefrontLinkKind } from './storefrontLinkRule';
import { isIbfCourseType } from '../forms/ibfFormRule';
import { pendingClassFor } from './heldCompanyForm';
import type { Sponsorship } from './orderIntakeRule';

/**
 * The keys a storefront link may be signed with: the API key the storefront already uses to send
 * orders (x-api-key on /api/external/mms-order). Rule: ./storefrontLinkRule.ts.
 */
export function storefrontLinkSecrets(): string[] {
  return [process.env.EXTERNAL_API_KEY_FOR_CLAWDBOT, process.env.SCHEDULER_SECRET].filter((s): s is string => !!s && s.length >= 16);
}

export function storefrontLinkOk(kind: StorefrontLinkKind, subject: string, signature: unknown): boolean {
  return storefrontLinkValid(storefrontLinkSecrets(), kind, subject, signature);
}

export interface StorefrontOrderFacts {
  orderNumber: string | null;
  courseTitle: string | null;
  courseCode: string;
  startDate: string | null;
  endDate: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  buyerPhone: string | null;
}

interface OrderRow {
  state: string; sponsorship: string; form_kind: string | null; token: string; course_run_uuid: string | null; cancelled_at: string | null;
  order_number: string | null; course_title: string | null; course_code: string; start_date: string | null; end_date: string | null;
  buyer_name: string | null; buyer_email: string | null; buyer_phone: string | null;
  course_type: string | null;
}

async function orderByItem(orderItemId: string): Promise<OrderRow | null> {
  await ensureOrderIntakeSchema();
  return (await pool.query<OrderRow>(
    `SELECT oi.state, oi.sponsorship, oi.form_kind, oi.token, oi.course_run_uuid, oi.cancelled_at, oi.order_number, oi.course_title, oi.course_code,
            oi.start_date::text AS start_date, oi.end_date::text AS end_date, oi.buyer_name, oi.buyer_email, oi.buyer_phone,
            c.course_type::text AS course_type
       FROM order_intake oi
       LEFT JOIN course_run cr ON cr.id = oi.course_run_uuid
       LEFT JOIN course c ON c.id = cr.course_id
      WHERE oi.source = 'ai-mms' AND oi.order_item_id = $1`, [orderItemId],
  )).rows[0] ?? null;
}

/** Where the order's form link in the registration email leads now. */
export async function orderFormDestinationFor(orderItemId: string): Promise<OrderFormDestination> {
  const row = await orderByItem(orderItemId);
  const pending = row && !row.course_run_uuid ? await pendingClassFor({ ...row, sponsorship: row.sponsorship as Sponsorship }) : null;
  return orderFormDestination(row && {
    state: row.state, sponsorship: row.sponsorship, formKind: row.form_kind, token: row.token,
    courseRunUuid: row.course_run_uuid, cancelled: !!row.cancelled_at,
    ibf: pending?.ibf ?? isIbfCourseType(row.course_type), opensBeforeClass: !!pending,
  });
}

/** What the Request for Postponement / Withdrawal form shows about the order (only for a signed link). */
export async function storefrontOrderFacts(orderItemId: string): Promise<StorefrontOrderFacts | null> {
  const row = await orderByItem(orderItemId);
  if (!row) return null;
  return {
    orderNumber: row.order_number, courseTitle: row.course_title, courseCode: row.course_code, startDate: row.start_date,
    endDate: row.end_date, buyerName: row.buyer_name, buyerEmail: row.buyer_email, buyerPhone: row.buyer_phone,
  };
}
