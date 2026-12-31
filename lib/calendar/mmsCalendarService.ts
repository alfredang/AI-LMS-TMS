import { randomUUID } from 'node:crypto';
import { lmsHandlesStorefrontOrder } from './oneWayCalendarRule';
import pool from '../db';
import { ensureMmsCalendarSchema, loadBasicLmsClass } from './basicCalendarRuntime';
import { ensureClassCalendarEvent, syncExistingCalendarCourseInfo } from './ensureClassCalendarEvent';
import { getCalendarClient, getCalendarReadClient } from './calendarClient';
import { basicHash, type BasicCalendarClass } from './basicClassCalendar';
import { mmsBookingClass, currentMmsBooking } from './mmsCalendarResolution';
import { calendarCourseTitle } from './ssgCalendarSchedule';
import { readMmsFeed, mmsCalendarStartsOnOrAfter, type FeedCursor, type FeedRequest, type FeedPage, type MmsCalendarReceipt } from './mmsRegistrationFeed';
import { mmsCalendarConfig } from './mmsCalendarConfig';
import { classMemberSql } from '../enrolment/classMembership';
import { ensureClassMembershipTables } from '../enrolment/classMembershipTables';
import { deliverMmsCalendarEmailOutput } from './mmsCalendarEmailOutput';
import { resolveCourseIdByCode } from '../courseCode';
import { alertMmsCalendar } from './mmsCalendarAlerts';
const singaporeDay=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Singapore'});

export interface MmsCalendarReport {
  id: string; status: 'ok' | 'skipped' | 'review' | 'error'; reason?: string; dryRun: boolean;
  read: number; processed: number; created: number; adopted: number; updated: number; unchanged: number;
  attendeesAdded: number; reviews: number; errors: number; enrichment?: unknown;
  auxiliaryOutput?: unknown; reviewDetails?: { itemId: number; reason: string }[];
  alert?: unknown;
  catchUp?: { status: 'in_progress' | 'complete' | 'review'; read?: number; reason?: string };
  suppressed?: number;
  /** Non-WSQ orders left to the storefront's own calendar (oneWayCalendarRule.ts). */
  notHandledHere?: number;
}
export interface MmsCalendarResolutionContext { classes:Map<string,Promise<BasicCalendarClass | null>>;ssgUnavailable?:boolean }
export async function resolveMmsCalendarClass(receipt: MmsCalendarReceipt, scope: string, venue: string, context?:MmsCalendarResolutionContext): Promise<BasicCalendarClass> {
  receipt=currentMmsBooking(receipt);
  const booking=mmsBookingClass(receipt,scope,venue);
  const warn=(reason:string)=>{booking.warnings=[...new Set([...(booking.warnings || []),reason])];return booking;};
  try {
    if (!receipt.courseCode.startsWith('TGS-')) {
      if (booking.mmsClassId) {
        const linked=(await pool.query("SELECT to_regclass('public.mms_sync_source') AS present")).rows[0]?.present;
        const matches=linked?(await pool.query(`SELECT DISTINCT tms_run_uuid FROM mms_sync_source
          WHERE course_code=$1 AND target_result->>'class_id'=$2 AND tms_run_uuid IS NOT NULL`,[booking.courseCode,booking.mmsClassId])).rows:[];
        if (matches.length===1) booking.lmsRunId=matches[0].tms_run_uuid;
        else if(matches.length>1)warn('multiple_lms_class_matches');
      }
      return booking;
    }
    if(context?.ssgUnavailable)return warn('ssg_sessions_unavailable');
    const courseId=await resolveCourseIdByCode(receipt.courseCode);
    if (!courseId) return warn('lms_course_mapping_for_human_review');
    const candidates=(await pool.query(`SELECT cr.id,c.title,cr.course_run_id FROM course_run cr JOIN course c ON c.id=cr.course_id
      WHERE cr.is_deleted IS NOT TRUE AND COALESCE(cr.class_status::text,'')<>'Cancelled'
        AND c.id=$1 AND cr.start_date::date=$2::date ORDER BY cr.created_at,cr.id`,[courseId,receipt.startDate])).rows
      .filter(row=>calendarCourseTitle(row.title)===calendarCourseTitle(receipt.courseTitle));
    if (!candidates.length) return warn('lms_class_mapping_for_human_review');
    if (candidates.length>1)warn('multiple_lms_class_matches');
    const chosen=candidates.find(row=>row.course_run_id===receipt.externalRunId) || candidates[0];
    if(receipt.externalRunId && chosen.course_run_id!==receipt.externalRunId)warn('booking_run_label_for_human_review');
    let load=context?.classes.get(chosen.id);
    if(!load){load=loadBasicLmsClass(chosen.id);context?.classes.set(chosen.id,load);}
    const native=await load;
    if (!native || native.courseCode!==receipt.courseCode || calendarCourseTitle(native.title)!==calendarCourseTitle(receipt.courseTitle)
      || native.sessions[0]?.date!==receipt.startDate) return warn('lms_identity_for_human_review');
    if(native.sessions.some(s=>s.mode!==booking.sessions[0].mode))warn('delivery_mode_for_human_review');
    return {...native,key:booking.key,classStartDate:booking.classStartDate,registrationFirst:true,
      attendees:booking.attendees,bookingDetails:booking.bookingDetails,warnings:booking.warnings};
  } catch(error) {
    // No SSG schedule/mapping is permission to discard a received booking.
    if(context && error instanceof Error && error.message==='ssg_sessions_unavailable')context.ssgUnavailable=true;
    return warn(error instanceof Error && /^(ssg_|session_schedule)/.test(error.message)?error.message:'class_enrichment_unavailable');
  }
}

async function persistPage(scope: string, page: FeedPage, cursorScope = scope) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    for (const receipt of page.receipts) {
      await db.query(`INSERT INTO mms_calendar_receipt(scope,item_id,order_id,source_modified_at,source_hash,receipt)
        VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(scope,item_id) DO UPDATE SET
          source_modified_at=EXCLUDED.source_modified_at,source_hash=EXCLUDED.source_hash,receipt=EXCLUDED.receipt,state='pending',updated_at=now()
        WHERE EXCLUDED.source_modified_at>=mms_calendar_receipt.source_modified_at AND EXCLUDED.source_hash<>mms_calendar_receipt.source_hash`,
      [scope, receipt.orderItemId, receipt.orderId, receipt.modifiedAt, basicHash(receipt), JSON.stringify(receipt)]);
    }
    const next = page.hasMore ? { scan: page.scan, after: page.next, through: page.through, throughItemId: page.throughItemId }
      : page.scan === 'upcoming' ? { completedDay: singaporeDay() }
        : { scan: 'changes', after: { modifiedAt: page.through, itemId: 0 }, completedAt: new Date().toISOString() };
    await db.query(`INSERT INTO mms_calendar_cursor(scope,scan) VALUES($1,$2::jsonb)
      ON CONFLICT(scope) DO UPDATE SET scan=EXCLUDED.scan,updated_at=now()`, [cursorScope, JSON.stringify(next)]);
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

/** Record a staff cancellation before the corresponding Google events are removed. */
export async function markManualMmsCalendarCancellation(eventIds: string[]) {
  const config = await mmsCalendarConfig();
  if (!config) return { success: false, reason: 'mms_calendar_disabled' };
  const calendar = await getCalendarReadClient();
  if (!calendar || calendar.calendarId !== config.calendarId) return { success: false, reason: 'calendar_scope_not_verified' };
  await ensureMmsCalendarSchema();
  const scope = basicHash([config.baseUrl, config.target, calendar.calendarId]);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const lock = await db.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [`mms-calendar:${scope}`]);
    if (!lock.rows[0]?.locked) {
      await db.query('ROLLBACK');
      return { success: false, reason: 'mms_calendar_already_running' };
    }
    const rows = await db.query<{ event_id: string; class_key: string; session_key: string; manual_cancelled_at: Date }>(
      `UPDATE calendar_class_event
       SET manual_cancelled_at = COALESCE(manual_cancelled_at, now())
       WHERE calendar_id=$1 AND owned AND event_id=ANY($2::text[])
       RETURNING event_id,class_key,session_key,manual_cancelled_at`,
      [calendar.calendarId, eventIds]);
    if (rows.rowCount !== eventIds.length) {
      await db.query('ROLLBACK');
      return { success: false, reason: 'manual_cancellation_mapping_not_verified' };
    }
    const registrations = await db.query(
      `WITH held AS (
         SELECT class_key, array_agg(session_key ORDER BY session_key) AS session_keys
         FROM calendar_class_event
         WHERE calendar_id=$1 AND class_key=ANY($2::text[]) AND manual_cancelled_at IS NOT NULL
         GROUP BY class_key
       )
       UPDATE mms_calendar_receipt AS r
       SET result=jsonb_set(r.result, '{manualCalendarCancellation}', to_jsonb(held.session_keys)),
           state=CASE WHEN r.state IN ('applied','review') THEN 'cancelled' ELSE r.state END,
           updated_at=now()
       FROM held
       WHERE r.scope=$3 AND r.result#>>'{class,key}'=held.class_key
       RETURNING r.receipt->>'registrationNumber' AS registration_number, r.state,
                 r.result->'manualCalendarCancellation' AS sessions`,
      [calendar.calendarId, rows.rows.map(row => row.class_key), scope]);
    await db.query('COMMIT');
    return { success: true, events: rows.rows.map(({ event_id, session_key, manual_cancelled_at }) =>
      ({ event_id, session_key, manual_cancelled_at })), registrations: registrations.rows };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

/** Confirm historical Calendar effects without creating events, managing guests or advancing intake. */
export async function confirmExistingMmsCalendarApplications(options: {
  placedBefore: string; after: FeedCursor; through?: string; throughItemId?: number; applyItemIds?: number[];
}) {
  const config = await mmsCalendarConfig();
  if (!config?.legacyWritersRetired) return { success: false, reason: 'mms_calendar_cutover_required' };
  const { venueOverrides, physicalVenue } = config;
  const calendar = await getCalendarReadClient();
  if (!calendar || calendar.calendarId !== config.calendarId) return { success: false, reason: 'calendar_scope_not_verified' };
  const scope = basicHash([config.baseUrl, config.target, calendar.calendarId]);
  const today = singaporeDay();
  const page = await readMmsFeed(config.baseUrl, config.apiKey, { schemaVersion: 1, mode: 'feed', purpose: 'calendar',
    target: config.target, scan: 'upcoming', classStartFrom: today, includePlacementDates: true, limit: 20, after: options.after,
    through: options.through, throughItemId: options.throughItemId });
  const db = await pool.connect();
  const lockKey = `mms-calendar:${scope}`;
  let locked = false;
  try {
    locked = (await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [lockKey])).rows[0]?.locked;
    if (!locked) return { success: false, reason: 'mms_calendar_already_running' };
    const context: MmsCalendarResolutionContext = { classes: new Map() };
    const results: { itemId: number; registrationNumber: string; modifiedAt: string; placedAt?: string; outcome: string }[] = [];
    for (const receipt of page.receipts) {
      if (options.applyItemIds && !options.applyItemIds.includes(receipt.orderItemId)) continue;
      const placedAt = page.placedAtByItem?.[receipt.orderItemId];
      const item = { itemId: receipt.orderItemId, registrationNumber: receipt.registrationNumber, modifiedAt: receipt.modifiedAt, placedAt };
      let outcome: string;
      try {
        outcome = await confirm(receipt, placedAt);
      } catch {
        outcome = 'verification_unavailable';
      }
      results.push({ ...item, outcome });
    }
    return { success: true, results, hasMore: page.hasMore, next: page.next, through: page.through, throughItemId: page.throughItemId };

    async function confirm(receipt: MmsCalendarReceipt, placedAt?: string) {
      const booking = currentMmsBooking(receipt);
      if (receipt.sourceStatus !== 'Received') return 'cancelled';
      if (!mmsCalendarStartsOnOrAfter(booking, today)) return 'class_already_started';
      // An earlier change also establishes an older booking if a legacy placement date is missing.
      if (placedAt && placedAt >= options.placedBefore) return 'placed_after_cutover';
      if (!placedAt && receipt.modifiedAt >= options.placedBefore) return 'placement_before_cutover_unverified';
      const sourceHash = basicHash(receipt);
      const prior = (await db.query(`SELECT state,source_hash,result FROM mms_calendar_receipt
        WHERE scope=$1 AND item_id=$2`, [scope, receipt.orderItemId])).rows[0];
      if (prior?.state === 'cancelled' || prior?.result?.manualCalendarCancellation?.length) return 'cancelled';
      if (prior?.source_hash && prior.source_hash !== sourceHash) return 'source_changed_since_intake';
      const resolved = await resolveMmsCalendarClass(receipt, scope, venueOverrides?.[receipt.courseCode] || physicalVenue, context);
      const starts = resolved.sessions.map(session => Date.parse(`${session.date}T${session.allDay ? '00:00' : session.startTime}:00+08:00`));
      const isUpcoming = () => starts.length > 0 && starts.every(start => Number.isFinite(start) && start > Date.now());
      if (!isUpcoming()) return 'class_already_started';
      if (prior?.state === 'applied') return 'already_applied';
      const previous = prior?.result?.class as BasicCalendarClass | undefined;
      if (previous && previous.key !== resolved.key) return 'class_changed_since_intake';
      if (resolved.attendees?.length !== 1) return 'guest_unverified';
      const result = await ensureClassCalendarEvent(resolved, { dryRun: true, notify: false });
      const warnings: string[] = 'warnings' in result && Array.isArray(result.warnings) ? result.warnings : [];
      if (result.suppressedSessionKeys?.length) return 'cancelled';
      if (result.status !== 'ok' || result.errors || result.reviews) return 'calendar_match_unverified';
      if (result.created || result.eventIds?.length !== resolved.sessions.length) return 'class_event_missing';
      if (result.attendeesAdded) return 'guest_missing';
      if (warnings.some(warning => /duplicate|identity|series_start/.test(warning))
        || resolved.sessions[0]?.date === today && (result.updated || warnings.includes('event_schedule_for_human_review'))) return 'calendar_match_unverified';
      if (!isUpcoming()) return 'class_already_started';
      if (!options.applyItemIds) return 'verified';
      const outcome = { ...result, class: resolved, lmsRunId: resolved.lmsRunId, managedEmails: prior?.result?.managedEmails || [],
        appliedFromExistingCalendar: true };
      const saved = await db.query(`INSERT INTO mms_calendar_receipt AS old
        (scope,item_id,order_id,source_modified_at,source_hash,receipt,state,result)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,'applied',$7::jsonb)
        ON CONFLICT(scope,item_id) DO UPDATE SET state='applied',result=EXCLUDED.result,updated_at=now()
        WHERE old.source_hash=EXCLUDED.source_hash AND old.state IN ('pending','review','error')
          AND NOT (COALESCE(old.result,'{}'::jsonb) ? 'manualCalendarCancellation')
        RETURNING state`, [scope, receipt.orderItemId, receipt.orderId, receipt.modifiedAt, sourceHash, JSON.stringify(receipt), JSON.stringify(outcome)]);
      return saved.rows[0]?.state === 'applied' ? 'marked_applied' : 'receipt_changed';
    }
  } finally {
    if (locked) await db.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => {});
    db.release();
  }
}

/** This entry point is scheduler/manual shared. No Gmail, order creation or formal enrolment. */
export async function runMmsRegistrationCalendar(options: { dryRun?: boolean } = {}): Promise<MmsCalendarReport> {
  const dryRun = options.dryRun !== false; // Every caller must explicitly request execution.
  const report: MmsCalendarReport = { id: randomUUID(), status: 'ok', dryRun, read: 0, processed: 0, created: 0, adopted: 0,
    updated: 0, unchanged: 0, attendeesAdded: 0, reviews: 0, errors: 0 };
  const config = await mmsCalendarConfig();
  if (!config) return { ...report, status: 'skipped', reason: 'mms_calendar_disabled' };
  if (!dryRun && !config.legacyWritersRetired) return { ...report, status: 'skipped', reason: 'legacy_writer_cutover_required' };
  const calendar = await (dryRun ? getCalendarReadClient() : getCalendarClient('mms-intake'));
  if (!calendar || calendar.calendarId !== config.calendarId) return { ...report, status: 'skipped', reason: 'calendar_scope_not_verified' };
  const scope = basicHash([config.baseUrl, config.target, calendar.calendarId]);
  // Migrations are applied by deployment. Preview never creates schema or changes cursors.
  if (!dryRun) await ensureMmsCalendarSchema();
  const lock = await pool.connect();
  let locked = false;
  try {
    locked = (await lock.query('SELECT pg_try_advisory_lock(hashtext($1)) locked', [`mms-calendar:${scope}`])).rows[0]?.locked;
    if (!locked) return { ...report, status: 'skipped', reason: 'mms_calendar_already_running' };
    if (!dryRun) await pool.query('INSERT INTO mms_calendar_run(id) VALUES($1)', [report.id]);
    const saved = (await pool.query('SELECT scan FROM mms_calendar_cursor WHERE scope=$1', [scope])).rows[0]?.scan;
    let scan = saved || { scan: 'changes', after: { modifiedAt: config.since, itemId: 0 } };
    const preview: MmsCalendarReceipt[] = [];
    for (let pageNumber=0; pageNumber<10; pageNumber++) {
      const request: FeedRequest = { schemaVersion: 1, mode: 'feed', purpose: 'calendar', target: config.target, limit: 100, ...scan };
      const page = await readMmsFeed(config.baseUrl, config.apiKey, request);
      report.read += page.receipts.length;
      if (!dryRun) await persistPage(scope, page); else preview.push(...page.receipts);
      scan = { scan: page.scan, after: page.next, through: page.through, throughItemId: page.throughItemId };
      if (!page.hasMore) break;
    }
    // The upcoming feed filters before paging. Keep its cursor separate from the old full sweep.
    if (!dryRun) {
      const upcomingScope = scope + ':upcoming';
      const sweep = (await pool.query('SELECT scan FROM mms_calendar_cursor WHERE scope=$1', [upcomingScope])).rows[0]?.scan;
      const today = singaporeDay();
      if (sweep?.completedDay === today) {
        report.catchUp = { status: 'complete', read: 0 };
      } else {
        let page: FeedPage | undefined;
        try {
          page = await readMmsFeed(config.baseUrl, config.apiKey, { schemaVersion: 1, mode: 'feed', purpose: 'calendar',
            target: config.target, scan: 'upcoming', classStartFrom: today, limit: 100,
            after: sweep?.after || { modifiedAt: '1970-01-01 00:00:00', itemId: 0 },
            through: sweep?.through, throughItemId: sweep?.throughItemId });
        } catch {
          // A missing or rebuilding MMS index must not block new/changed registrations.
          report.catchUp = { status: 'review', reason: 'upcoming_mms_feed_unavailable' };
          report.reviews++;
        }
        if (page) {
          const asOf = singaporeDay();
          await persistPage(scope, { ...page, receipts: page.receipts.filter(receipt =>
            mmsCalendarStartsOnOrAfter(currentMmsBooking(receipt), asOf)) }, upcomingScope);
          report.read += page.receipts.length;
          report.catchUp = { status: page.hasMore ? 'in_progress' : 'complete', read: page.receipts.length };
        }
      }
    }
    const queued = dryRun ? preview.slice(0,100).map(receipt=>({ receipt, source_hash: basicHash(receipt), result: null }))
      : (await pool.query(`SELECT receipt,source_hash,result FROM mms_calendar_receipt WHERE scope=$1 AND state IN ('pending','error','review')
        ORDER BY CASE WHEN state='pending' THEN 0 ELSE 1 END,
          CASE WHEN COALESCE(receipt->>'endDate',receipt->>'startDate','') >= $2 THEN 0 ELSE 1 END,
          CASE WHEN state='pending' THEN source_modified_at END DESC,updated_at,item_id LIMIT 100`, [scope,singaporeDay()])).rows;
    const resolutionContext:MmsCalendarResolutionContext={classes:new Map()};
    for (const item of queued) {
      const receipt = item.receipt as MmsCalendarReceipt;
      try {
        const previous = item.result as { class?: BasicCalendarClass; managedEmails?: string[] } | null;
        let resolved: BasicCalendarClass;
        if (receipt.sourceStatus === 'Cancelled') {
          if (!previous?.class) throw new Error('cancelled_registration_without_owned_effect');
          const address = previous.class.attendees?.[0] || '';
          if (!previous.managedEmails?.includes(address)) throw new Error('independent_guest_requires_review');
          const independent = (await pool.query(`SELECT 1 FROM mms_calendar_receipt WHERE scope=$1 AND item_id<>$2
            AND receipt->>'sourceStatus'='Received' AND lower(receipt#>>'{person,email}')=$3
            AND receipt->>'courseCode'=$4 AND receipt->>'startDate'=$5 LIMIT 1`, [scope,receipt.orderItemId,address,receipt.courseCode,receipt.startDate])).rowCount;
          if (independent) throw new Error('another_registration_retains_participation');
          if (previous.class.lmsRunId) {
            await ensureClassMembershipTables();
            const native = (await pool.query(`SELECT 1 FROM enrollment e JOIN app_user u ON u.id=e.user_id
              WHERE e.course_run_id=$1 AND lower(u.email)=$2 AND ${classMemberSql('e')} LIMIT 1`, [previous.class.lmsRunId,address])).rowCount;
            if (native) throw new Error('native_membership_retains_participation');
          }
          resolved = { ...previous.class, attendees: [], removeAttendees: [address] };
        } else if (!lmsHandlesStorefrontOrder(receipt.courseCode)) {
          // A non-WSQ order is put on the storefront's own calendar, not this one (user rule,
          // 2026-12-14; oneWayCalendarRule.ts). No event, no guest; the receipt is closed.
          report.processed++; report.unchanged++;
          report.notHandledHere = (report.notHandledHere || 0) + 1;
          if (!dryRun) await pool.query(`UPDATE mms_calendar_receipt SET state='cancelled',result=COALESCE(result,'{}'::jsonb)||$1::jsonb,updated_at=now()
            WHERE scope=$2 AND item_id=$3 AND source_hash=$4`, [JSON.stringify({ notHandledHere:'non_wsq_order_belongs_to_storefront_calendar' }),scope,receipt.orderItemId,item.source_hash]);
          continue;
        } else {
          resolved = await resolveMmsCalendarClass(receipt, scope, config.venueOverrides?.[receipt.courseCode] || config.physicalVenue,resolutionContext);
          if (previous?.class && previous.class.key !== resolved.key) {
            const sameClass=previous.class.courseCode===resolved.courseCode && calendarCourseTitle(previous.class.title)===calendarCourseTitle(resolved.title)
              && (previous.class.classStartDate || previous.class.sessions[0]?.date)===resolved.classStartDate;
            resolved.warnings=[...(resolved.warnings || []),sameClass?'class_key_upgraded':'registration_moved_old_event_for_human_review'];
          }
        }
        const result = await ensureClassCalendarEvent(resolved, { dryRun, notify: config.notify });
        const resultData = result as typeof result & { addedEmails?: string[];warnings?:string[] };
        const managedEmails = [...new Set([...(previous?.managedEmails || []), ...(resultData.addedEmails || [])])];
        report.processed++; report.created += result.created; report.adopted += result.adopted;
        report.updated += result.updated || 0; report.unchanged += result.unchanged || 0; report.attendeesAdded += result.attendeesAdded || 0;
        const suppressedSessions = result.suppressedSessionKeys || [];
        if (suppressedSessions.length) report.suppressed = (report.suppressed || 0) + suppressedSessions.length;
        report.errors += result.errors; report.reviews += (result.reviews || 0) + (result.status === 'skipped' ? 1 : 0);
        const warnings=[...new Set([...(resolved.warnings || []),...(resultData.warnings || [])])];
        report.reviews+=warnings.length;
        for(const reason of warnings)if((report.reviewDetails ||= []).length<100)report.reviewDetails.push({itemId:receipt.orderItemId,reason});
        if ((result.errors || result.reviews || result.status==='skipped') && (report.reviewDetails ||= []).length<100) {
          report.reviewDetails.push({itemId:receipt.orderItemId,reason:result.reason || result.reasons?.[0] || 'calendar_requires_review'});
        }
        const outcome = { ...result, warnings, class: resolved, lmsRunId: resolved.lmsRunId, managedEmails,
          ...(suppressedSessions.length ? { manualCalendarCancellation: suppressedSessions } : {}) };
        if (!dryRun) {
          const fullySuppressed = suppressedSessions.length === resolved.sessions.length;
          const state = result.errors ? 'error' : result.status === 'skipped' || result.reviews ? 'review'
            : receipt.sourceStatus === 'Cancelled' || fullySuppressed ? 'cancelled' : 'applied';
          await pool.query(`UPDATE mms_calendar_receipt SET state=$1,result=$2::jsonb,updated_at=now()
            WHERE scope=$3 AND item_id=$4 AND source_hash=$5`, [state,JSON.stringify(outcome),scope,receipt.orderItemId,item.source_hash]);
          if (state==='applied' && resolved.attendees?.[0]) await pool.query(`INSERT INTO mms_calendar_email_output(scope,email,source_item_id)
            VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [scope,resolved.attendees[0],receipt.orderItemId]);
        }
      } catch (error) {
        report.reviews++;
        const reason = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'registration_requires_review';
        if ((report.reviewDetails ||= []).length<100) report.reviewDetails.push({ itemId:receipt.orderItemId,reason });
        if (!dryRun) await pool.query(`UPDATE mms_calendar_receipt SET state='review',result=COALESCE(result,'{}'::jsonb)||$1::jsonb,updated_at=now()
          WHERE scope=$2 AND item_id=$3 AND source_hash=$4`, [JSON.stringify({ review:reason }),scope,receipt.orderItemId,item.source_hash]);
      }
    }
    // Existing enrichment remains independent of basic-event success, and runs in THIS invocation.
    try {
      const enrichment = await syncExistingCalendarCourseInfo({ dryRun });
      report.enrichment = enrichment;
      report.reviews += (enrichment.errors || 0)+(enrichment.conflicts || 0);
    } catch { report.enrichment={status:'review',reason:'enrichment_for_human_review'};report.reviews++; }
    if (!dryRun) {
      try { report.auxiliaryOutput = await deliverMmsCalendarEmailOutput(scope,config.mailerSpreadsheetId,config.mailerSheetName); }
      catch { report.reviews++; report.auxiliaryOutput={status:'pending',reason:'sheet_delivery_requires_reconciliation'}; }
    }
    if (report.errors) report.status = 'error'; else if (report.reviews) report.status = 'review';
  } catch {
    report.status = 'error'; report.errors++; report.reason = 'mms_calendar_run_failed';
  } finally {
    if (!dryRun && locked) {
      try { report.alert=await alertMmsCalendar(scope,report,config.alertRecipients); }
      catch { report.alert={status:'uncertain'}; }
    }
    if (!dryRun && locked) await pool.query('UPDATE mms_calendar_run SET completed_at=now(),status=$2,report=$3::jsonb WHERE id=$1', [report.id,report.status,JSON.stringify(report)]).catch(()=>{});
    if (locked) await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [`mms-calendar:${scope}`]).catch(()=>{});
    lock.release();
  }
  return report;
}

export async function mmsCalendarStatus() {
  const present=(await pool.query("SELECT to_regclass('public.mms_calendar_run') AS present")).rows[0]?.present;
  if (!present) return {configured:false,runs:[],reviews:[]};
  const runs=(await pool.query('SELECT id,started_at,completed_at,status,report FROM mms_calendar_run ORDER BY started_at DESC LIMIT 10')).rows;
  const reviews=(await pool.query(`SELECT item_id,receipt->>'registrationNumber' AS registration_number,receipt->>'courseCode' AS course_code,
    state,COALESCE(result->>'review',result->>'reason',result#>>'{reasons,0}',result#>>'{warnings,0}') AS reason,result->'warnings' AS warnings FROM mms_calendar_receipt
    WHERE state IN ('review','error') OR jsonb_array_length(COALESCE(result->'warnings','[]'::jsonb))>0 ORDER BY updated_at DESC LIMIT 100`)).rows;
  const queue=(await pool.query('SELECT state,count(*)::int count,min(updated_at) oldest FROM mms_calendar_receipt GROUP BY state')).rows;
  const auxiliary=(await pool.query('SELECT state,count(*)::int count FROM mms_calendar_email_output GROUP BY state')).rows;
  return {configured:true,runs,reviews,queue,auxiliary};
}
