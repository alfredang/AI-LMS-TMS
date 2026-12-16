import pool from '../db';
import { mmsCalendarConfig } from '../calendar/mmsCalendarConfig';
import { readMmsFeed, type FeedRequest, type MmsCalendarReceipt } from '../calendar/mmsRegistrationFeed';
import { currentMmsBooking } from '../calendar/mmsCalendarResolution';
import { runOrderIntake } from './orderIntake';
import { findTmsClass } from './orderIntakeClass';
import { normaliseIncomingOrder, orderHandledHere } from './orderIntakeRule';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';

export interface HistoricalCalendarScope {
  placedFrom: string;
  placedBefore: string;
  afterItemId: number;
  throughItemId: number;
  applyItemIds?: number[];
}

function utcTimestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value.replace(' ', 'T') + 'Z'))
    && new Date(value.replace(' ', 'T') + 'Z').toISOString().slice(0, 19).replace('T', ' ') === value;
}

export function isHistoricalCalendarScope(value: unknown): value is HistoricalCalendarScope {
  if (!value || typeof value !== 'object') return false;
  const { placedFrom, placedBefore, afterItemId, throughItemId, applyItemIds } = value as HistoricalCalendarScope;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  return utcTimestamp(placedFrom) && utcTimestamp(placedBefore) && placedFrom < placedBefore && placedBefore <= now
    && Number.isSafeInteger(afterItemId) && afterItemId >= 0 && Number.isSafeInteger(throughItemId)
    && throughItemId > afterItemId && throughItemId - afterItemId <= 1000
    && (applyItemIds === undefined || Array.isArray(applyItemIds) && applyItemIds.length > 0 && applyItemIds.length <= 20
      && new Set(applyItemIds).size === applyItemIds.length
      && applyItemIds.every(id => Number.isSafeInteger(id) && id > afterItemId && id <= throughItemId));
}

/** Read the original MMS receipt and placement date rather than changing the live intake cursor. */
export async function historicalCalendarBackfill(scope: HistoricalCalendarScope) {
  const config = await mmsCalendarConfig();
  if (!config) throw new Error('mms_feed_not_configured');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
  const request: FeedRequest = {
    schemaVersion: 1, mode: 'feed', purpose: 'calendar', target: config.target, scan: 'upcoming',
    includePlacementDates: true, classStartFrom: today, limit: 100,
    after: { modifiedAt: '1970-01-01 00:00:00', itemId: scope.afterItemId }, throughItemId: scope.throughItemId,
  };
  const eligible = new Map<number, MmsCalendarReceipt>();
  const items = [];
  for (;;) {
    const page = await readMmsFeed(config.baseUrl, config.apiKey, request);
    for (const receipt of page.receipts) {
      const booking = currentMmsBooking(receipt);
      const order = normaliseIncomingOrder(booking);
      if (!order || !orderHandledHere(order.courseCode)) continue;
      const placedAt = page.placedAtByItem?.[order.orderItemId];
      if (placedAt && (placedAt < scope.placedFrom || placedAt >= scope.placedBefore)) continue;
      const disposition = !placedAt ? 'placement_date_unverified' : order.cancelled ? 'cancelled'
        : !order.startDate || order.startDate < today ? 'class_already_started_or_unverified'
        : !order.buyerEmail ? 'booking_email_missing' : 'eligible';
      const tmsClass = disposition === 'eligible' && !scope.applyItemIds ? await findTmsClass(order) : null;
      items.push({ itemId: order.orderItemId, orderNumber: order.orderNumber, courseCode: order.courseCode,
        title: order.courseTitle, startDate: order.startDate, endDate: order.endDate, placedAt,
        storefrontRunId: order.externalRunId, tmsRunId: tmsClass?.status === 'found' ? tmsClass.courseRunId : null,
        tmsClassStatus: tmsClass?.status, disposition });
      if (disposition === 'eligible') eligible.set(order.orderItemId, booking);
    }
    if (!page.hasMore) break;
    request.after = page.next;
    request.through = page.through;
  }
  if (!scope.applyItemIds) return { dryRun: true, items };
  const receipts = scope.applyItemIds.map(id => eligible.get(id));
  if (!receipts.every((receipt): receipt is MmsCalendarReceipt => !!receipt)) {
    return { dryRun: false, conflict: true, items };
  }
  const report = await runOrderIntake({ dryRun: false, calendarOnly: true, pull: false, orders: receipts });
  await ensureOrderIntakeSchema();
  const applied = (await pool.query(`SELECT o.order_item_id::text, o.order_number, cr.course_run_id, o.state,
      o.historical_calendar_only, o.calendar_result
    FROM order_intake o LEFT JOIN course_run cr ON cr.id = o.course_run_uuid
    WHERE o.source = 'ai-mms' AND o.order_item_id = ANY($1::bigint[])
    ORDER BY o.order_item_id`, [scope.applyItemIds])).rows;
  return { dryRun: false, busy: !!report.busy, enabled: report.enabled,
    processed: report.processed, applied };
}
