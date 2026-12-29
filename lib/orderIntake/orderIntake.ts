import { randomBytes } from 'node:crypto';
import pool from '../db';
import { ensureOrderIntakeSchema } from './orderIntakeSchema';
import { withOrderIntakeLock } from './orderIntakeLock';
import { loadOrderIntakeSettings, type OrderIntakeSettings } from './orderIntakeSettings';
import { resolveOrderClass } from './orderIntakeClass';
import { reopenForRegistration } from '../class/reopenForRegistration';
import { alertOrdersInReview } from './orderReviewAlert';
import { sendEnrolmentResultEmail, sendFormRequestEmail, sendSfecApplyGuideEmail, sendStaffFormEmail, siteUrl, type OrderEmailContext, type OrderEmailResult } from './orderIntakeEmail';
import { sfecClaimFormLink, sfecClaimQrUrl } from '../finance/sfecClaimFormRule';
import {
  COMPANY_TPG_UNCERTAIN_ERROR, companyLearnerOutcome, enrolmentResultDecision, enrolmentResultItemsHtml, grantSummary, GRANT_READ_GAP_MS, grantReadAgain, personalLearnerOutcome,
  type EnrolmentResultDecision, type LearnerGrant, type OrderLearnerResult,
} from './orderEnrolmentResultRule';
import {
  checkoutChoiceRows, companyInvoiceReviewReason, historicalOrdersOwedEnrolmentSql, courseDatesLabel, enhancedSfecChoiceLabel, formKindFor, htmlFactTable, orderDirectEnrol, normaliseIncomingOrder, orderFormLink, orderFormQrUrl, settleClassNow, orderHandledHere, orderLearnerPrefill, OPEN_ORDER_STATES, RESULT_NOT_REPORTED_REASON, STOREFRONT_ORDER_SOURCE,
  type IncomingOrder, type OrderIntakeState, type OrderLearnerPrefill, type Sponsorship,
} from './orderIntakeRule';
import { ensureEnrolmentDetailRequestTable, getEnrolmentRunContext, REQUEST_COLUMNS } from '../learner/enrolmentDetailRequest';
import { formProformaFor, proformaLink, readProformaPdf } from '../proforma/proformaStore';
import { enrolDetailRequestOnTpg } from '../learner/enrolDetailRequestOnTpg';
import { sendOrderSfcProformas } from './orderSfcProforma';
import { enrolLearner } from '../learner/selfEnrolment';
import { triggerClassCalendarSync } from '../calendar/triggerClassCalendarSync';
import { inviteTrainerForClassSoon } from '../trainers/trainerInvitationTrigger';
import { ensureClassCalendarEvent, storeClassMeetIfMissing, syncExistingCalendarCourseInfo } from '../calendar/ensureClassCalendarEvent';
import { loadBasicLmsClass } from '../calendar/basicCalendarRuntime';
import { pendingFundedCalendar } from '../calendar/mmsCalendarResolution';
import { fetchAndSyncRunSessions } from '../ssg/syncRunSessions';
import { withDaLock } from '../daAutomationLock';
import { mmsCalendarConfig } from '../calendar/mmsCalendarConfig';
import { readMmsFeed, type FeedRequest } from '../calendar/mmsRegistrationFeed';
import { orderTracker, type OrderTracker } from './orderTrackerRule';
import { companyOrderOnAdminCalendarSql, TAG_COMPANY_ORDER_CLASS_PLACES_SQL } from './companyOrderCalendarRule';
import { billOrderAfterEnrolment, billOrderAgainSoon, ordersToBillSql } from './orderInvoice';
import { enrolmentFormName, formRequestKey, ibfPersonalRows } from '../forms/ibfFormRule';
import { formDataFileName, formDataWorkbook, formSummaryHtml, XLSX_MIME, type FormSubmissionSummary } from './formDataWorkbookRule';
import { refreshGrantsForEnrolments } from '../services/billingSync';
import { reportEnrolledOrdersToStorefront } from './storefrontEnrolled';
import { STOPPED_REASON, isStopped, notStoppedSql } from '../sop/workflowStop';
import type { CompanyOrderLink } from '../autoEnrolCompanyApplications';

/**
 * Storefront order → class → SWDA enrolment: the service (rule: ./orderIntakeRule.ts).
 *
 * Two doors bring an order in: the storefront posts it at order time
 * (POST /api/external/mms-order), or the registration feed is read (the same feed the calendar
 * intake reads, with its own cursor). Each order is one order_intake row; processOrderIntake
 * moves it one step at a time and can be run again at any point.
 *
 * Nothing is emailed, enrolled or created while the flow is off (Training Provider → Order
 * Enrolment Emails), and a dry run reports what each order would do.
 */
const SOURCE = 'ai-mms';
const sgtToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

export interface IntakeRow {
  id: string;
  order_item_id: string;
  order_number: string | null;
  course_code: string;
  course_title: string | null;
  start_date: string | null;
  end_date: string | null;
  date_label: string | null;
  external_run_id: string | null;
  sponsorship: Sponsorship;
  buyer_name: string | null;
  buyer_email: string | null;
  buyer_phone: string | null;
  quantity: number;
  company: any;
  /** Will the company use the Enhanced SFEC: the payment option Enhanced SFEC at checkout (or a mixed cart's tick); null when not given. */
  enhanced_sfec: boolean | null;
  /** The Funding Options choice at checkout: 'wsq' (WSQ/CASL) or 'ibf' (IBF-STS); null when not given. */
  funding_option: string | null;
  /** The payment option at checkout (storefront payment code, e.g. sfec, invoicing, bankpayment); null when not given. */
  payment_method: string | null;
  course_run_uuid: string | null;
  calendar_result: { status: 'verified' | 'provisional' | 'retry'; eventIds: string[]; runUuid?: string; reason?: string } | null;
  historical_calendar_only: boolean;
  enrolment_result_key: string | null;
  token: string;
  state: OrderIntakeState;
  last_error: string | null;
  run_request: { jobId?: number | null; requestedAt?: string } | null;
  form_kind: string | null;
  form_email_to: string | null;
  form_email_sent_at: string | null;
  form_submitted_at: string | null;
  enrolled_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

export const INTAKE_COLUMNS = `id, order_item_id::text AS order_item_id, order_number, course_code, course_title,
  start_date::text AS start_date, end_date::text AS end_date, date_label, external_run_id, sponsorship, buyer_name,
  buyer_email, buyer_phone, quantity, company, enhanced_sfec, funding_option, payment_method, course_run_uuid, calendar_result, historical_calendar_only, enrolment_result_key, token, state, last_error, run_request, form_kind,
  form_email_to, form_email_sent_at, form_submitted_at, enrolled_at, cancelled_at, created_at, updated_at`;

export async function loadIntake(where: { id?: string; token?: string }): Promise<IntakeRow | null> {
  await ensureOrderIntakeSchema();
  const [column, value] = where.id ? ['id', where.id] : ['token', where.token];
  if (!value) return null;
  return (await pool.query<IntakeRow>(`SELECT ${INTAKE_COLUMNS} FROM order_intake WHERE ${column} = $1`, [value])).rows[0] ?? null;
}

async function setState(id: string, state: OrderIntakeState, error: string | null, extra: Record<string, unknown> = {}) {
  const sets = ['state = $2', 'last_error = $3', 'updated_at = NOW()'];
  const values: unknown[] = [id, state, error];
  for (const [column, value] of Object.entries(extra)) {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  }
  await pool.query(`UPDATE order_intake SET ${sets.join(', ')} WHERE id = $1`, values);
}

// ── Receiving ─────────────────────────────────────────────────────────────────────────────

export interface ReceiveResult { received: number; created: number; changed: number; ids: string[] }

/**
 * Save orders. An order seen before keeps its token and progress; a cancellation closes it,
 * and a move to another course or date after its class was chosen goes to a person.
 */
export async function receiveOrders(orders: IncomingOrder[], rawByItem?: Map<number, unknown>, historicalCalendarOnly = false): Promise<ReceiveResult> {
  await ensureOrderIntakeSchema();
  const result: ReceiveResult = { received: orders.length, created: 0, changed: 0, ids: [] };
  for (const order of orders) {
    const prior = (await pool.query<IntakeRow>(
      `SELECT ${INTAKE_COLUMNS} FROM order_intake WHERE source = $1 AND order_item_id = $2`, [SOURCE, order.orderItemId],
    )).rows[0];
    const payload = JSON.stringify(rawByItem?.get(order.orderItemId) ?? null);
    if (!prior) {
      const state: OrderIntakeState = !orderHandledHere(order.courseCode) ? 'skipped' : order.cancelled ? 'cancelled' : 'received';
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO order_intake (source, order_item_id, order_number, course_code, course_title, start_date, end_date, date_label,
           external_run_id, sponsorship, buyer_name, buyer_email, buyer_phone, quantity, company, token, state, cancelled_at, source_payload, historical_calendar_only, enhanced_sfec,
           funding_option, payment_method)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17,
                 CASE WHEN $18 THEN NOW() END, $19::jsonb, $20, $21, $22, $23)
         ON CONFLICT (source, order_item_id) DO NOTHING RETURNING id`,
        [SOURCE, order.orderItemId, order.orderNumber || null, order.courseCode, order.courseTitle || null, order.startDate, order.endDate,
          order.dateLabel, order.externalRunId, order.sponsorship, order.buyerName || null, order.buyerEmail, order.buyerPhone,
          order.quantity, JSON.stringify(order.company), randomBytes(24).toString('base64url'), state, order.cancelled, payload, historicalCalendarOnly,
          order.enhancedSfec, order.fundingOption, order.paymentMethod],
      );
      if (inserted.rows[0]) { result.created++; result.ids.push(inserted.rows[0].id); }
      continue;
    }
    result.ids.push(prior.id);
    if (order.cancelled) {
      if (!prior.cancelled_at) {
        const done = prior.state === 'enrolled' || prior.state === 'form_submitted';
        await setState(prior.id, done ? 'review' : 'cancelled',
          done ? 'The order was cancelled on the storefront after its enrolment form came in. Cancel the TPGateway enrolment if the learner is not attending.' : null,
          { cancelled_at: new Date() });
        result.changed++;
      }
      continue;
    }
    const moved = prior.course_code !== order.courseCode || (order.startDate && prior.start_date !== order.startDate);
    const sponsorship = order.sponsorship === 'unknown' ? prior.sponsorship : order.sponsorship;
    await pool.query(
      `UPDATE order_intake
          SET order_number = COALESCE($2, order_number), course_code = $3, course_title = COALESCE($4, course_title),
              start_date = COALESCE($5::date, start_date), end_date = COALESCE($6::date, end_date),
              date_label = COALESCE($7, date_label), external_run_id = COALESCE($8, external_run_id), sponsorship = $9,
              buyer_name = COALESCE($10, buyer_name), buyer_email = COALESCE($11, buyer_email),
              buyer_phone = COALESCE($12, buyer_phone), quantity = $13, company = COALESCE($14::jsonb, company),
              source_payload = COALESCE($15::jsonb, source_payload),
              calendar_result = CASE WHEN $16 THEN NULL ELSE calendar_result END,
              enhanced_sfec = COALESCE($17, enhanced_sfec), funding_option = COALESCE($18, funding_option),
              payment_method = COALESCE($19, payment_method), updated_at = NOW()
        WHERE id = $1`,
      [prior.id, order.orderNumber || null, order.courseCode, order.courseTitle || null, order.startDate, order.endDate, order.dateLabel,
        order.externalRunId, sponsorship, order.buyerName || null, order.buyerEmail, order.buyerPhone, order.quantity,
        order.company ? JSON.stringify(order.company) : null, payload === 'null' ? null : payload,
        moved || !!order.buyerEmail && order.buyerEmail !== prior.buyer_email, order.enhancedSfec,
        order.fundingOption, order.paymentMethod],
    );
    if (moved) {
      result.changed++;
      if (prior.course_run_uuid && prior.form_email_sent_at) {
        await setState(prior.id, 'review',
          `The order moved from ${prior.course_code} ${prior.start_date} to ${order.courseCode} ${order.startDate} after its form was emailed. Move the learner to the new class.`);
      } else if (OPEN_ORDER_STATES.includes(prior.state) || prior.state === 'review') {
        await setState(prior.id, 'received', null, { course_run_uuid: null, run_request: null });
      }
    }
  }
  return result;
}

/**
 * Read the storefront's registration feed for orders changed since the last read. The first
 * read only marks the starting point: orders placed before the flow was turned on are never
 * emailed. Returns null when no feed is configured for this tenant.
 */
export async function pullStorefrontOrders(options: { dryRun: boolean }): Promise<
  { status: 'not_configured' | 'started' | 'read' | 'error'; orders: IncomingOrder[]; raw: Map<number, unknown>; detail?: string;
    checkpoint?: { previous: string; next: string } }
> {
  const empty = { orders: [] as IncomingOrder[], raw: new Map<number, unknown>() };
  let config;
  try { config = await mmsCalendarConfig(); } catch (e: any) { return { status: 'error', ...empty, detail: e?.message || 'feed config unreadable' }; }
  if (!config) return { status: 'not_configured', ...empty };
  await ensureOrderIntakeSchema();
  const saved = (await pool.query(`SELECT feed_cursor FROM order_intake_setting WHERE id = 1`)).rows[0]?.feed_cursor;
  if (!saved) {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    if (!options.dryRun) {
      await pool.query(`UPDATE order_intake_setting SET feed_cursor = $1::jsonb, updated_at = NOW() WHERE id = 1 AND feed_cursor IS NULL`,
        [JSON.stringify({ scan: 'changes', after: { modifiedAt: now, itemId: 0 } })]);
    }
    return { status: 'started', ...empty, detail: `Reading orders placed after ${now} UTC` };
  }
  const out = { orders: [] as IncomingOrder[], raw: new Map<number, unknown>() };
  let scan = saved;
  const today = sgtToday();
  try {
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const request: FeedRequest = { schemaVersion: 1, mode: 'feed', purpose: 'calendar', target: config.target, limit: 100, ...scan };
      const page = await readMmsFeed(config.baseUrl, config.apiKey, request);
      for (const receipt of page.receipts) {
        const order = normaliseIncomingOrder(receipt);
        // A class that has already started is past this flow: staff handle a late order by hand.
        if (!order || (order.startDate && order.startDate < today)) continue;
        out.orders.push(order);
        out.raw.set(order.orderItemId, receipt);
      }
      scan = page.hasMore
        ? { scan: page.scan, after: page.next, through: page.through, throughItemId: page.throughItemId }
        : { scan: 'changes', after: { modifiedAt: page.through, itemId: 0 } };
      if (!page.hasMore) break;
    }
  } catch (e: any) {
    return { status: 'error', ...out, detail: e?.message || 'feed unavailable' };
  }
  return { status: 'read', ...out, checkpoint: { previous: JSON.stringify(saved), next: JSON.stringify(scan) } };
}

// ── Processing ────────────────────────────────────────────────────────────────────────────

export interface IntakeStepReport {
  id: string;
  orderNumber: string | null;
  courseCode: string;
  startDate: string | null;
  sponsorship: Sponsorship;
  state: OrderIntakeState;
  steps: string[];
  error?: string;
}

async function emailContext(row: IntakeRow): Promise<OrderEmailContext & { runUuid: string | null; ibf: boolean }> {
  const run = row.course_run_uuid ? await getEnrolmentRunContext(row.course_run_uuid) : null;
  return {
    orderNumber: row.order_number || '',
    courseTitle: run?.title || row.course_title || row.course_code,
    courseCode: row.course_code,
    startDate: run?.start_date || row.start_date,
    endDate: run?.end_date || row.end_date,
    courseRunId: run?.course_run_id || '',
    runUuid: run?.id || null,
    ibf: run?.ibf ?? false,
  };
}

/**
 * The class place the enrolment step made for an order's enrolled learner is the order's own: tagged
 * with the storefront-order source, which calendarHasLearnersSql counts, so the class is on the Admin
 * Calendar and the storefront is told Enrolled at once, not when the 3-hourly SSG sync stores the
 * enrolment (order 100043051, 2026-12-20: the place kept the form's source and the order's Enrolled
 * status waited). Only a place with TPGateway's enrolment ID on its request. Idempotent; never throws.
 */
export const TAG_ORDER_CLASS_PLACES_SQL = `UPDATE enrollment e
    SET raw_data = COALESCE(e.raw_data, '{}'::jsonb) || jsonb_build_object('source', $2::text, 'first_source', e.raw_data->>'source')
   FROM enrolment_detail_request r
  WHERE r.order_intake_id = $1 AND r.enrollment_uuid = e.id AND r.status = 'enrolled'
    AND NULLIF(TRIM(COALESCE(r.enrolment_ref, '')), '') IS NOT NULL
    AND e.raw_data->>'source' = 'enrolment-request'`;

async function tagOrderClassPlaces(row: IntakeRow): Promise<void> {
  await pool.query(TAG_ORDER_CLASS_PLACES_SQL, [row.id, STOREFRONT_ORDER_SOURCE])
    .catch((e) => console.warn(`[order-intake] ${row.order_number || row.id}: class place not tagged:`, e instanceof Error ? e.message : e));
}

/** Move one order one or more steps forward. Safe to call again at any point. */
async function syncOrderCalendar(row: IntakeRow, report: IntakeStepReport, dryRun: boolean) {
  // A company order's booking contact is not a learner: its learners join from the company form
  // (bulkProcessCompanyApplications), so only a personal order puts the buyer on the class.
  const company = row.form_kind === 'company';
  const alreadyVerified = row.calendar_result?.status === 'verified' && row.calendar_result.runUuid === row.course_run_uuid;
  if (!company) {
    if (!dryRun) await tagOrderClassPlaces(row);
    if (!row.start_date || !row.buyer_email || alreadyVerified) return;
  }
  if (dryRun) { report.steps.push(company ? 'Would verify the class\'s Google Calendar event (the company\'s learners are on the class from the form)' : 'Would add the booking contact to the class and verify the Google Calendar guest list'); return; }
  const title = row.course_title || row.course_code;
  const email = (row.buyer_email || '').trim().toLowerCase();
  const runUuid = row.course_run_uuid || undefined;
  let result: NonNullable<IntakeRow['calendar_result']> = { status: 'retry', eventIds: row.calendar_result?.eventIds || [], runUuid };
  try {
    let native = null;
    let adminReady = false;
    if (runUuid) {
      const run = await getEnrolmentRunContext(runUuid);
      if (run && company) {
        await pool.query(TAG_COMPANY_ORDER_CLASS_PLACES_SQL, [row.id, runUuid, STOREFRONT_ORDER_SOURCE]);
        const readiness = await pool.query<{ ready: boolean }>(
          `SELECT ${companyOrderOnAdminCalendarSql()} AS ready
             FROM order_intake oi JOIN course_run cr ON cr.id = oi.course_run_uuid
            WHERE oi.id = $1 AND cr.id = $2`, [row.id, runUuid]);
        adminReady = readiness.rows[0]?.ready === true;
        if (adminReady && alreadyVerified) return;
        if (!adminReady) result.reason = 'Confirmed company learner placement on the Admin Calendar is pending';
      } else if (run) {
        const joined = await enrolLearner({ fullName: row.buyer_name || email, email, run, source: STOREFRONT_ORDER_SOURCE });
        adminReady = joined.outcome === 'enrolled' || joined.outcome === 'already_enrolled';
        report.steps.push(`Learner on the class: ${joined.outcome}`);
        // The class now has a learner: invite its next approved trainer when it has none (user rule, 2026-12-17).
        if (adminReady) inviteTrainerForClassSoon(runUuid, `website order ${row.order_number || row.id}`);
        if (!adminReady) throw new Error('The learner needs staff review before joining this class');
      }
      await fetchAndSyncRunSessions(runUuid).catch(() => undefined);
      native = await loadBasicLmsClass(runUuid).catch(() => null);
    }
    if (company && !native) throw new Error('The class is not in the TMS yet');
    const applied = await ensureClassCalendarEvent(native ? { ...native, attendees: company ? [] : [email] } : pendingFundedCalendar({
      courseCode: row.course_code, title, startDate: row.start_date!, endDate: row.end_date, email,
    }));
    result.eventIds = applied.eventIds?.length ? applied.eventIds : result.eventIds;
    if (applied.errors || applied.reviews || !applied.eventIds?.length) {
      result.reason = applied.reasons?.join(', ') || applied.reason || 'Google guest verification pending';
    } else {
      result.status = native && adminReady ? 'verified' : company ? 'retry' : 'provisional';
      result.reason ||= applied.warnings?.join(', ') || undefined;
      if (!native && adminReady && runUuid && applied.meetLink) await storeClassMeetIfMissing(runUuid, applied.meetLink);
      if (native) {
        const enriched = await syncExistingCalendarCourseInfo({ courseRunId: native.lmsRunId }).catch(() => null);
        if (!enriched || enriched.errors || enriched.details.some(detail => result.eventIds.includes(detail.eventId)
          && detail.meetStatus && /pending|failed|conflict|unverified/.test(detail.meetStatus))
          || applied.warnings?.some(warning => warning.startsWith('series_meet_'))) {
          result.status = 'retry';
          result.reason ||= 'Google Meet verification pending';
        }
      }
    }
  } catch {
    result = { ...result, status: 'retry', reason: 'Class or Google Calendar requires reconciliation' };
  }
  await pool.query('UPDATE order_intake SET calendar_result=$2::jsonb WHERE id=$1 AND cancelled_at IS NULL', [row.id, JSON.stringify(result)]);
  report.steps.push(`Calendar: ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
}

export async function processOrderIntake(id: string, options: { dryRun: boolean; settings?: OrderIntakeSettings; calendarOnly?: boolean }): Promise<IntakeStepReport> {
  if (options.dryRun) return processOrderIntakeLocked(id, options);
  const result = await withDaLock(pool, `storefront-order:${id}`, () => processOrderIntakeLocked(id, options));
  if (result) {
    // Enrolled and on the Admin Calendar class: the storefront sets the order status to Enrolled (storefrontEnrolled.ts).
    if (result.state === 'enrolled' && !options.calendarOnly) {
      const told = await reportEnrolledOrdersToStorefront({ intakeIds: [id] }).catch(() => null);
      if (told) result.steps.push(...told.steps);
    }
    return result;
  }
  const row = await loadIntake({ id });
  return { id, orderNumber: row?.order_number ?? null, courseCode: row?.course_code || '', startDate: row?.start_date ?? null,
    sponsorship: row?.sponsorship || 'unknown', state: row?.state || 'review', steps: ['Another intake worker is processing this order'] };
}

/**
 * The existing SSG import may confirm a company enrolment after the form worker
 * has finished. Resume those submitted orders through the usual company pipeline.
 */
export async function resumeCompanyOrdersAfterSsgSync(): Promise<number> {
  const settings = await loadOrderIntakeSettings();
  if (!settings.enabled) return 0;
  const confirmed = `ca.enrolment_id ILIKE 'ENR-%' AND ca.enrolment_status ILIKE 'confirmed%'
    AND ca.auto_enrol_status IS DISTINCT FROM 'awaiting_verification'`;
  const { rows } = await pool.query<{ application_ids: string[] }>(
    `SELECT array_agg(ca.id::text) FILTER (WHERE ${confirmed}) AS application_ids
       FROM order_intake oi
       JOIN company_application ca ON ca.order_intake_id = oi.id AND ca.ca_cancelled_at IS NULL
       JOIN course_run cr ON cr.id = oi.course_run_uuid
      WHERE oi.form_kind = 'company' AND oi.form_submitted_at IS NOT NULL
        AND oi.cancelled_at IS NULL AND oi.historical_calendar_only IS NOT TRUE
        AND cr.is_deleted IS NOT TRUE AND cr.class_status::text IS DISTINCT FROM 'Cancelled'
        AND COALESCE(cr.end_date, cr.start_date, oi.end_date, oi.start_date) >= $1::date
        AND (oi.state = 'form_submitted' OR
             (oi.state = 'review' AND oi.last_error LIKE 'TPGateway did not enrol %' AND oi.last_error ~* $2))
        AND ${await notStoppedSql(`'order:' || oi.id::text`)}
      GROUP BY oi.id
     HAVING COUNT(*) FILTER (WHERE ${confirmed}) > 0
        AND BOOL_AND(COALESCE((${confirmed}) OR
          (ca.auto_enrol_status = 'failed' AND COALESCE(ca.auto_enrol_error, '') !~* $2), FALSE))
      ORDER BY (oi.state = 'form_submitted') DESC, oi.updated_at
      LIMIT 20`,
    [sgtToday(), COMPANY_TPG_UNCERTAIN_ERROR]);
  if (!rows.length) return 0;
  const { bulkProcessCompanyApplications } = await import('../autoEnrolCompanyApplications');
  await bulkProcessCompanyApplications(rows.flatMap(row => row.application_ids), { resumeConfirmed: true });
  return rows.length;
}

async function processOrderIntakeLocked(id: string, options: { dryRun: boolean; settings?: OrderIntakeSettings; calendarOnly?: boolean }): Promise<IntakeStepReport> {
  const dryRun = options.dryRun;
  const settings = options.settings ?? await loadOrderIntakeSettings();
  let row = await loadIntake({ id });
  if (!row) return { id, orderNumber: null, courseCode: '', startDate: null, sponsorship: 'unknown', state: 'review', steps: [], error: 'Order not found' };
  // A backfilled order whose learner is not enrolled yet runs the normal flow (form, enrolment, invoices),
  // also when it is reached directly (a submitted form, a staff Retry): user rule, 2026-12-23.
  let promoted = false;
  if (row.historical_calendar_only && !options.calendarOnly && (await promoteHistoricalOrders({ dryRun, ids: [row.id] })).length) {
    promoted = true;
    row = { ...row, historical_calendar_only: false };
  }
  const calendarOnly = options.calendarOnly || row.historical_calendar_only;
  const report: IntakeStepReport = {
    id: row.id, orderNumber: row.order_number, courseCode: row.course_code, startDate: row.start_date,
    sponsorship: row.sponsorship, state: row.state, steps: promoted
      ? [dryRun ? 'Backfilled order with no enrolment: would join the enrolment flow' : 'Backfilled order with no enrolment: joined the enrolment flow'] : [],
  };
  const stop = async (state: OrderIntakeState, error: string | null, extra: Record<string, unknown> = {}) => {
    report.state = state;
    if (error) report.error = error;
    if (!dryRun) await setState(row!.id, state, error, extra);
    return report;
  };
  // A QuickBooks invoice step that cannot go on: Needs attention, and staff are told now.
  const stopForBilling = async (reason: string, extra: Record<string, unknown>) => {
    await stop('review', reason, extra);
    if (!dryRun) {
      const alert = await alertOrdersInReview({ dryRun: false }).catch(() => null);
      if (alert) report.steps.push(`Needs attention alert: ${alert.email}`);
    }
    return report;
  };

  if (!orderHandledHere(row.course_code)) return stop('skipped', null);
  if (row.cancelled_at || ['cancelled', 'skipped'].includes(row.state)) return report;
  if (await isStopped(`order:${row.id}`)) { report.steps.push(STOPPED_REASON); return report; }
  if (!settings.enabled && !dryRun) { report.steps.push('The flow is off: nothing done'); return report; }

  // 1. The class.
  if (!row.course_run_uuid) {
    const newRegistration = !calendarOnly && !promoted && ['received', 'class_pending'].includes(row.state);
    const resolved = await resolveOrderClass(
      { courseCode: row.course_code, startDate: row.start_date, endDate: row.end_date, externalRunId: row.external_run_id },
      { dryRun, newRegistration, autoCreateRun: !calendarOnly && settings.autoCreateRun, pendingRequest: row.run_request },
    );
    if (resolved.status === 'review') { if (calendarOnly) await syncOrderCalendar(row, report, dryRun); return stop('review', resolved.reason); }
    if (resolved.status === 'waiting') {
      if (calendarOnly) await syncOrderCalendar(row, report, dryRun);
      report.steps.push(resolved.detail);
      // The reason stays on the order (Training Provider → Order Enrolment Emails); it is not an error of this run.
      report.state = 'class_pending';
      if (!dryRun) await setState(row.id, 'class_pending', resolved.detail);
      return report;
    }
    if (resolved.status === 'would_import') { report.steps.push(`Would import course run ${resolved.ssgRunId} from TPGateway`); return report; }
    if (resolved.status === 'would_request_run') { report.steps.push(`Would create the course run on TPGateway (${resolved.detail})`); return report; }
    if (resolved.status === 'run_requested') {
      if (calendarOnly) await syncOrderCalendar(row, report, dryRun);
      report.steps.push(`Course run requested on TPGateway (${resolved.detail})`);
      return stop('class_pending', null, { run_request: JSON.stringify({ jobId: resolved.jobId, requestedAt: new Date().toISOString() }) });
    }
    report.steps.push(resolved.how === 'imported'
      ? `Course run ${resolved.courseRunId} imported from TPGateway` : `Class found: course run ${resolved.courseRunId}`);
    row = { ...row, course_run_uuid: resolved.courseRunUuid };
    if (!dryRun && newRegistration) {
      const calendar = await reopenForRegistration(resolved.courseRunUuid, { orderId: row.id });
      if (calendar) report.steps.push(`Class reopened as Pending. Google Calendar ${calendar.status}${calendar.reason ? ' — ' + calendar.reason : ''}`);
    } else if (!dryRun) {
      await pool.query(`UPDATE order_intake SET course_run_uuid = $2, updated_at = NOW() WHERE id = $1`, [row.id, resolved.courseRunUuid]);
    }
  }
  // Reopening the class restores its event immediately. Placing the learner
  // and inviting the trainer still wait for enrolment and the result email.
  if (calendarOnly) { await syncOrderCalendar(row, report, dryRun); return report; }
  if (row.state === 'enrolled') {
    // A company order's learners whose class set-up did not finish (safe to repeat): only with the result
    // reported. The class first, then the Enhanced SFEC guide (user rule, 2026-12-19).
    if (row.form_kind === 'company' && await companyResultReported(row)) {
      await setUpCompanyLearners(row, report, dryRun);
      await syncOrderCalendar(row, report, dryRun);
      await sendCompanySfecGuide(row, await emailContext(row), report, dryRun);
    } else {
      await syncOrderCalendar(row, report, dryRun);
      // A skipped form's proforma email that could not go before the enrolment is tried again here.
      report.steps.push(...await sendOrderSfcProformas(row.id, await emailContext(row), { dryRun }));
    }
    // Everyone is enrolled: only the QuickBooks invoices and their emails may still be owed.
    const billingReason = await billEnrolledLearners(row, settings, dryRun, report);
    if (billingReason) return stopForBilling(billingReason, {});
    return report;
  }
  const ctx = await emailContext(row);
  if (!ctx.runUuid) return stop('review', 'The class of this order is no longer in the TMS.');

  // 2. The learner joins the class only after the TPGateway enrolment and its result email to Finance
  //    and Operations (step 4), so a refused enrolment leaves nothing on the Admin Calendar or the Google event.
  const formKind = formKindFor(row.sponsorship);

  // 3. The form. A self-sponsored order that came with every detail the Personal Form asks for skips it:
  //    the learner's request is saved from the order and step 4 enrols it (user rule, 2026-12-19).
  if (!row.form_email_sent_at && formKind !== 'company' && !row.form_submitted_at) {
    const skipped = await skipFormWhenComplete(row, ctx, report, dryRun);
    if (skipped === 'dry_run') return report;
    if (skipped === 'saved') row = { ...row, form_kind: 'personal', form_submitted_at: new Date().toISOString(), state: 'form_submitted' };
  }
  if (!row.form_email_sent_at && !row.form_submitted_at) {
    if (!row.buyer_email) return stop('review', 'The order has no email address to send the enrolment form to.');
    const base = siteUrl();
    if (!base) return stop('review', 'The site address (NEXT_PUBLIC_BASE_URL) is not set, so the form link cannot be built.');
    if (formKind === 'company' && !settings.driveParentFolderId) {
      return stop('review', 'Set the supporting documents folder (Training Provider → Order Enrolment Emails) before the company form is sent.');
    }
    // Its own address per form: /enrol, /ibf-enrol, /company-enrol or /ibf-company-enrol (formRoute).
    const link = orderFormLink(base, row.token, formKind === 'company' ? 'company' : 'personal', ctx.runUuid, ctx.ibf)!;
    const name = formKind === 'company' ? (row.company?.contactName || row.buyer_name || '') : (row.buyer_name || '');
    const kind = formKind === 'company' ? 'company' : 'personal';
    // An IBF class gets the IBF Personal / IBF Company Form email; the form pages ask for IBF themselves.
    const mail = await sendFormRequestEmail(formRequestKey(kind, ctx.ibf),
      ctx, { name, email: row.buyer_email }, link, { dryRun }, orderFormQrUrl(base, row.token, kind));
    report.steps.push(`${enrolmentFormName(kind, ctx.ibf)} email ${mail.status} → ${mail.to.join(', ')}${mail.cc.length ? ` (cc ${mail.cc.join(', ')})` : ''}`);
    if (mail.status === 'failed') return stop('review', `The form email could not be sent: ${mail.detail}`);
    if (dryRun) return report;
    return stop('form_sent', null, { form_kind: formKind, form_email_to: row.buyer_email, form_email_sent_at: new Date() });
  }

  // 4. After the form: is everyone enrolled?
  if (row.form_kind === 'company') {
    const learners = await orderLearnerResults(row);
    if (!learners.length) { report.steps.push('Waiting for the company form'); return report; }
    const decision = enrolmentResultDecision(learners);
    report.steps.push(`${decision.enrolled} of ${learners.length} learner(s) enrolled on TPGateway${decision.failed ? `, ${decision.failed} failed` : ''}`);
    // First the result to Finance and Operations, then the learners onto the class (with the trainer
    // subflow), then the Enhanced SFEC guide; the invoice follows in the company pipeline
    // (user rule, 2026-12-19: COMPANY_ORDER_STEPS).
    const reported = await reportEnrolmentResult(row, ctx, 'Company-sponsored', learners, decision, dryRun, report);
    if (settleClassNow({ calendarOnly, enrolledLearners: decision.enrolled, resultReported: reported })) {
      // The company's enrolled learners join the class now (TMS enrolment, Google guest, trainer invitation):
      // processCompanyApplication left it to this step for a website order.
      await setUpCompanyLearners(row, report, dryRun);
      await syncOrderCalendar(row, report, dryRun);
      if (!dryRun) triggerClassCalendarSync(ctx.runUuid);
    } else if (decision.enrolled > 0) report.steps.push(CLASS_WAITS_FOR_RESULT);
    if (reported && decision.enrolled > 0) await sendCompanySfecGuide(row, ctx, report, dryRun);
    if (resultEmailOwed(decision, reported, dryRun)) return stopForBilling(RESULT_NOT_REPORTED_REASON, {});
    if (decision.enrolled === learners.length) return stop('enrolled', null, { enrolled_at: new Date() });
    if (decision.reviewReason) return stop('review', decision.reviewReason);
    if (row.state !== 'form_submitted') return stop('form_submitted', null);
    return report;
  }
  const requests = (await pool.query(
    `SELECT ${REQUEST_COLUMNS} FROM enrolment_detail_request WHERE order_intake_id = $1 ORDER BY submitted_at`, [row.id],
  )).rows;
  if (!requests.length) { report.steps.push('Waiting for the SWDA form'); return report; }
  // A skipped form with SkillsFuture Credit = Yes: the Proforma Invoice Subflow emails the proforma for the
  // claim. It never holds the enrolment or the class, whatever it or the claim does (user rule, 2026-12-20).
  report.steps.push(...await sendOrderSfcProformas(row.id, ctx, { dryRun }));
  for (const request of requests) {
    // A form the submit-time enrolment never reached (a restart in between) is enrolled here.
    if (request.status !== 'submitted' || request.sponsorship_type !== 'Individual' || !settings.autoEnrol) continue;
    if (dryRun) { report.steps.push(`Would enrol ${request.trainee_name} on TPGateway`); continue; }
    const outcome = await enrolDetailRequestOnTpg(request, null, { deferClassSettle: true });
    request.status = outcome.success ? 'enrolled' : 'failed';
    // The enrolment ID TPGateway just gave: without it this pass counts nobody as enrolled, and the result
    // email, the class and the trainer invitation wait for the next order (order 100043051, 2026-12-20).
    request.enrolment_ref = outcome.request?.enrolmentRef ?? request.enrolment_ref;
    request.last_error = outcome.success ? null : (outcome.request?.lastError ?? outcome.message);
    report.steps.push(`${request.trainee_name}: ${outcome.message}`);
  }
  // Enrolled = TPGateway's enrolment ID is on record (personalLearnerOutcome).
  const enrolled = requests.filter((r) => personalLearnerOutcome(r) === 'enrolled').length;
  report.steps.push(`${enrolled} of ${Math.max(row.quantity, requests.length)} learner(s) enrolled on TPGateway with an enrolment ID`);
  const learners = requests.map(personalResultOf);
  const decision = enrolmentResultDecision(learners);
  // First the result to Finance and Operations, then the class (Admin Calendar, Google event, trainer invitation).
  const reported = await reportEnrolmentResult(row, ctx, 'Self-sponsored', learners, decision, dryRun, report);
  if (settleClassNow({ calendarOnly, enrolledLearners: enrolled, resultReported: reported })) {
    await syncOrderCalendar(row, report, dryRun);
    if (!dryRun) triggerClassCalendarSync(ctx.runUuid);
  } else if (enrolled > 0) report.steps.push(CLASS_WAITS_FOR_RESULT);
  if (resultEmailOwed(decision, reported, dryRun)) return stopForBilling(RESULT_NOT_REPORTED_REASON, {});
  // 5. The enrolled learners' QuickBooks invoices and invoice emails, as a Direct Application's.
  const billingReason = enrolled > 0 ? await billEnrolledLearners(row, settings, dryRun, report) : null;
  if (enrolled >= row.quantity && enrolled === requests.length) {
    if (billingReason) return stopForBilling(billingReason, { enrolled_at: row.enrolled_at || new Date() });
    return stop('enrolled', null, { enrolled_at: new Date() });
  }
  if (decision.reviewReason) return stop('review', decision.reviewReason);
  if (billingReason) return stopForBilling(billingReason, {});
  if (row.state !== 'form_submitted') return stop('form_submitted', null);
  return report;
}

/**
 * The QuickBooks invoices of the order's enrolled self-sponsored learners (lib/orderIntake/orderInvoice.ts).
 * Only while the Order invoices switch is on and only for real: a dry run says what would follow.
 * Returns the Needs-attention reason, if billing cannot go on.
 */
async function billEnrolledLearners(row: IntakeRow, settings: OrderIntakeSettings, dryRun: boolean, report: IntakeStepReport): Promise<string | null> {
  if (!settings.orderInvoiceEnabled || row.form_kind === 'company') return null;
  if (dryRun) { report.steps.push('QuickBooks invoices: made for the enrolled learners when the flow runs for real'); return null; }
  const billing = await billOrderAfterEnrolment(row, { dryRun: false, settings });
  report.steps.push(...billing.steps);
  // An invoice that waits (SSG's grant is usually a few minutes behind the enrolment) is tried again by
  // the TMS itself: the learner ends with the net-fee invoice, trainer on the class or not (user rule, 2026-12-20).
  if (billing.waiting) billOrderAgainSoon(row.id);
  return billing.reviewReason;
}

/**
 * A company form's staff email has just given Finance and Operations the order's enrolment result
 * (lib/orderIntake/companySubmission.ts): record it, so the order flow does not email the same result.
 * Only a finished result (nobody waiting) is recorded; a later change is still emailed.
 */
export async function markOrderResultReported(intakeId: string): Promise<boolean> {
  const row = await loadIntake({ id: intakeId });
  if (!row) return false;
  const decision = enrolmentResultDecision(await orderLearnerResults(row));
  if (!decision.done) return false;
  await markEnrolmentResultReported(row, decision.key);
  return true;
}

async function markEnrolmentResultReported(row: IntakeRow, key: string): Promise<void> {
  await pool.query(`UPDATE order_intake SET enrolment_result_key = $2, updated_at = NOW() WHERE id = $1`, [row.id, key]);
  row.enrolment_result_key = key;
}

const personalResultOf = (r: any): OrderLearnerResult => ({
  name: r.trainee_name || '', nric: r.nric || '', outcome: personalLearnerOutcome(r),
  enrolmentId: r.enrolment_ref || null, error: r.status === 'failed' ? (r.last_error || 'TPGateway did not accept the enrolment') : null,
});

/**
 * The company learners of a website order onto its class, once the enrolment result has reached Finance
 * and Operations (setUpCompanyOrderClass in lib/autoEnrolCompanyApplications.ts; idempotent). Never throws.
 */
async function setUpCompanyLearners(row: IntakeRow, report: IntakeStepReport, dryRun: boolean): Promise<void> {
  try {
    const { setUpCompanyOrderClass } = await import('../autoEnrolCompanyApplications');
    const out = await setUpCompanyOrderClass(row.id, { dryRun });
    report.steps.push(...out.steps);
  } catch (e: any) {
    report.steps.push(`Company learners on the class: failed (${e?.message || e}); retried on the next run`);
  }
}

/** A company order whose current enrolment result (every learner's outcome) has been emailed to Finance and Operations. */
async function companyResultReported(row: IntakeRow): Promise<boolean> {
  const decision = enrolmentResultDecision(await orderLearnerResults(row));
  return decision.done && decision.enrolled > 0 && !!row.enrolment_result_key && decision.key === row.enrolment_result_key;
}

/**
 * For processCompanyApplication: the website order a company learner came from, so its class set-up
 * waits for the order's enrolment result email (companyClassSetupTiming). Null: no such order.
 */
export async function companyOrderLink(orderIntakeId: string): Promise<CompanyOrderLink | null> {
  const row = await loadIntake({ id: orderIntakeId });
  if (!row) return null;
  const settings = await loadOrderIntakeSettings();
  const live = !row.cancelled_at && !['cancelled', 'skipped'].includes(row.state)
    && !row.historical_calendar_only && orderHandledHere(row.course_code);
  const companyForm = row.form_kind === 'company';
  const classReady = live && companyForm ? await companyResultReported(row) : false;
  return { live, companyForm, flowEnabled: settings.enabled, classReady };
}

/** The order's company form (the latest submission): its Enhanced SFEC answer and claim. */
async function companySubmissionOf(row: IntakeRow): Promise<{
  id: string; plans_sfec: boolean | null; sfec_guide_sent_at: string | null; sfec_claim_id: string | null;
  company_name: string; contact_name: string | null; contact_email: string | null;
} | null> {
  return (await pool.query(
    `SELECT id::text, plans_sfec, sfec_guide_sent_at, sfec_claim_id, company_name, contact_name, contact_email
       FROM order_intake_company_submission WHERE order_intake_id = $1 ORDER BY submitted_at DESC LIMIT 1`, [row.id])).rows[0] ?? null;
}

/** Will the company claim the Enhanced SFEC: its form's switch, else the order's payment option at checkout. */
function companyPlansSfec(row: IntakeRow, sub: { plans_sfec: boolean | null } | null): boolean {
  return (sub?.plans_sfec ?? row.enhanced_sfec) === true;
}

/**
 * The Enhanced SFEC how-to-claim email (template ca_sfec_apply_guide), once per company form, after the
 * enrolment result has reached Finance and Operations (user rule, 2026-12-19): only when the company will
 * use the SFEC (Enhanced SFEC payment option at checkout, or the form's switch) and has not sent its claim yet. Its last step carries
 * the QR code and link of the Enhanced SFEC Claim form. Never throws.
 */
async function sendCompanySfecGuide(row: IntakeRow, ctx: OrderEmailContext, report: IntakeStepReport, dryRun: boolean): Promise<void> {
  try {
    const sub = await companySubmissionOf(row);
    if (!sub || !companyPlansSfec(row, sub) || sub.sfec_guide_sent_at || sub.sfec_claim_id) return;
    const names = (await pool.query<{ name: string }>(
      `SELECT trainee_full_name AS name FROM public.company_application
        WHERE order_intake_id = $1 AND ca_cancelled_at IS NULL AND NULLIF(TRIM(COALESCE(enrolment_id, '')), '') IS NOT NULL
        ORDER BY created_at`, [row.id])).rows.map((r) => r.name).filter(Boolean);
    const site = siteUrl();
    const form = site ? { link: sfecClaimFormLink(site, row.token), qrUrl: sfecClaimQrUrl(site, row.token) } : null;
    const guide = await sendSfecApplyGuideEmail(ctx,
      { contactName: sub.contact_name || '', contactEmail: sub.contact_email || '', employerName: sub.company_name, learnerNames: names, form },
      { dryRun });
    report.steps.push(`Enhanced SFEC how-to-claim email ${guide.status} → ${guide.to.join(', ') || 'nobody'}${guide.cc.length ? ` (cc ${guide.cc.join(', ')})` : ''}`);
    if (!dryRun && guide.status === 'sent') {
      await pool.query(`UPDATE order_intake_company_submission SET sfec_guide_sent_at = NOW() WHERE id = $1`, [sub.id]);
    }
  } catch (e: any) {
    report.steps.push(`Enhanced SFEC how-to-claim email failed: ${e?.message || e}`);
  }
}

/** Every learner of an order and where their TPGateway enrolment stands. */
export async function orderLearnerResults(row: IntakeRow): Promise<OrderLearnerResult[]> {
  if (row.form_kind === 'company') {
    const apps = (await pool.query(
      `SELECT trainee_full_name, trainee_nric, enrolment_id, auto_enrol_status, auto_enrol_error
         FROM public.company_application WHERE order_intake_id = $1 AND ca_cancelled_at IS NULL ORDER BY created_at`, [row.id])).rows;
    return apps.map((a: any) => ({
      name: a.trainee_full_name || '', nric: a.trainee_nric || '', outcome: companyLearnerOutcome(a),
      enrolmentId: String(a.enrolment_id || '').trim() || null, error: a.auto_enrol_status === 'failed' ? (a.auto_enrol_error || 'TPGateway did not accept the enrolment') : null,
    }));
  }
  const requests = (await pool.query(
    `SELECT ${REQUEST_COLUMNS} FROM enrolment_detail_request WHERE order_intake_id = $1 ORDER BY submitted_at`, [row.id])).rows;
  return requests.map(personalResultOf);
}

/**
 * The order's enrolment result To the Finance team, Cc the Operations team, once per result
 * (order_intake.enrolment_result_key). A refused learner sets the order to Needs attention (the caller)
 * and sends the Needs attention escalation now, without waiting for the next order.
 */
async function reportEnrolmentResult(row: IntakeRow, ctx: OrderEmailContext, sponsorship: 'Self-sponsored' | 'Company-sponsored',
  learners: OrderLearnerResult[], decision: EnrolmentResultDecision, dryRun: boolean, report: IntakeStepReport): Promise<boolean> {
  if (!decision.done) return false;
  let preview = false;
  if (decision.key !== row.enrolment_result_key) {
    // The email carries each enrolled learner's enrolment ID and SSG grant (user rule, 2026-12-17).
    const withGrants = await withLearnerGrants(learners, { refresh: !dryRun });
    // A company order: every learner, with the enrolment ID and grant, as an Excel file (user rule, 2026-12-19).
    const dataFile = sponsorship === 'Company-sponsored' ? await companyResultDataFile(row, ctx, withGrants).catch(() => null) : null;
    const mail = await sendEnrolmentResultEmail(ctx, { sponsorship, summary: decision.summary, itemsHtml: enrolmentResultItemsHtml(withGrants), dataFile }, { dryRun });
    report.steps.push(`Enrolment result email ${mail.status} → ${mail.to.join(', ') || 'nobody'}${mail.cc.length ? ` (cc ${mail.cc.join(', ')})` : ''}`);
    if (mail.status === 'sent' && !dryRun) await markEnrolmentResultReported(row, decision.key);
    preview = dryRun && mail.to.length > 0;
  }
  if (!dryRun && decision.reviewReason && row.state !== 'review') {
    // Set the state first, so the alert lists this order.
    await setState(row.id, 'review', decision.reviewReason, {});
    const alert = await alertOrdersInReview({ dryRun: false }).catch(() => null);
    if (alert) report.steps.push(`Needs attention alert: ${alert.email}`);
  }
  // Reported: this very result has reached Finance and Operations (a preview: it would).
  return preview || decision.key === row.enrolment_result_key;
}

/**
 * The SSG grants of each enrolled learner, for the result email. With `refresh` TPGateway is asked
 * first (SSG issues a grant after the enrolment, so the TMS may not hold it yet); a failed read
 * leaves what the TMS holds. Never throws: the email goes with "Not issued by SSG yet" at worst.
 */
export async function withLearnerGrants(learners: OrderLearnerResult[], options: { refresh: boolean }): Promise<OrderLearnerResult[]> {
  const ids = Array.from(new Set(learners.filter((l) => l.outcome === 'enrolled' && l.enrolmentId).map((l) => String(l.enrolmentId).trim())));
  if (!ids.length) return learners;
  try {
    const byEnrolment = new Map<string, LearnerGrant[]>();
    for (let attempt = 0; ; attempt++) {
      if (options.refresh) {
        // Only the enrolments still without a grant are asked again; a failed read is logged, never silent.
        const missing = ids.filter((id) => !byEnrolment.has(id.toLowerCase()));
        const read = await refreshGrantsForEnrolments(missing).catch((e: any) => { console.warn('[order-intake] grant read failed (non-fatal):', e?.message); return []; });
        for (const r of read) if (!r.success) console.warn(`[order-intake] grant read for ${r.enrolmentId} failed (try ${attempt + 1}): ${r.error}`);
      }
      const rows = (await pool.query(
        `SELECT enrollment_id, grant_id, status, COALESCE(NULLIF(TRIM(funding_scheme_description), ''), funding_scheme_code) AS scheme,
                (CASE WHEN COALESCE(approved_grant_amount, 0) > 0 THEN approved_grant_amount ELSE COALESCE(estimated_grant_amount, 0) END)::float8 AS amount
           FROM ssg_grants WHERE LOWER(TRIM(enrollment_id)) = ANY($1::text[]) ORDER BY grant_id`, [ids.map((id) => id.toLowerCase())])).rows;
      byEnrolment.clear();
      for (const r of rows) {
        const key = String(r.enrollment_id || '').trim().toLowerCase();
        byEnrolment.set(key, [...(byEnrolment.get(key) || []), { grantId: r.grant_id, scheme: r.scheme, amount: r.amount, status: r.status }]);
      }
      // SSG applies the grant a few seconds after the enrolment: ask again before saying "Not issued by SSG yet".
      const without = ids.filter((id) => !byEnrolment.has(id.toLowerCase())).length;
      if (!options.refresh || !grantReadAgain(attempt, without)) break;
      await new Promise((resolve) => setTimeout(resolve, GRANT_READ_GAP_MS));
    }
    return learners.map((l) => l.outcome === 'enrolled' && l.enrolmentId
      ? { ...l, grant: grantSummary(byEnrolment.get(String(l.enrolmentId).trim().toLowerCase()) || []) } : l);
  } catch (e: any) {
    console.warn('[order-intake] grant lookup failed (non-fatal):', e?.message);
    return learners;
  }
}

/**
 * The enrolment data of a company order as the Excel file of the staff form email (formDataWorkbookRule):
 * the company, then each learner with their TPGateway result, enrolment ID and SSG grant.
 */
async function companyResultDataFile(row: IntakeRow, ctx: OrderEmailContext, learners: OrderLearnerResult[]) {
  const apps = (await pool.query(
    `SELECT trainee_full_name, trainee_nric, trainee_identity_type, trainee_id_type, date_of_birth, trainee_email, trainee_phone,
            trainee_highest_qualification, ssg_funding_before, enrolment_id, employer_org_name, employer_uen,
            employer_contact_name, employer_contact_designation, employer_contact_phone, employer_contact_email
       FROM public.company_application WHERE order_intake_id = $1 AND ca_cancelled_at IS NULL ORDER BY created_at`, [row.id])).rows;
  if (!apps.length) return null;
  const first = apps[0];
  const summary: FormSubmissionSummary = {
    form: 'Enrolment result', sponsorship: 'Company-sponsored', courseTitle: ctx.courseTitle, courseCode: ctx.courseCode,
    courseDates: courseDatesLabel(ctx.startDate, ctx.endDate), courseRunId: ctx.courseRunId, orderNumber: ctx.orderNumber,
    company: [
      ['Company', first.employer_org_name || ''], ['UEN', first.employer_uen || ''], ['Contact person', first.employer_contact_name || ''],
      ['Designation', first.employer_contact_designation || ''], ['Contact number', first.employer_contact_phone || ''],
      ['Contact email', first.employer_contact_email || ''], ...checkoutChoiceRows(row), ['Enhanced SFEC', enhancedSfecChoiceLabel(row)],
    ],
    learners: apps.map((a: any) => {
      const r = learners.find((l) => l.nric && l.nric === a.trainee_nric);
      const state = r?.outcome === 'enrolled' ? 'enrolled' as const : r?.outcome === 'failed' ? 'refused' as const : 'waiting' as const;
      return {
        fullName: a.trainee_full_name, nric: a.trainee_nric, identityType: a.trainee_identity_type, idType: a.trainee_id_type,
        dateOfBirth: a.date_of_birth, email: a.trainee_email, mobile: a.trainee_phone, qualification: a.trainee_highest_qualification,
        fundedBefore: a.ssg_funding_before, state, enrolmentId: r?.enrolmentId ?? (String(a.enrolment_id || '').trim() || null),
        grant: r?.grant ?? null, note: state === 'refused' ? (r?.error || 'TPGateway did not accept the enrolment') : state === 'waiting' ? 'Not enrolled yet' : 'Enrolled on TPGateway',
      };
    }),
  };
  const filename = formDataFileName(ctx.courseRunId, first.employer_org_name || 'company').replace(/^Enrolment_Form_/, 'Enrolment_Result_');
  return { filename, contentType: XLSX_MIME, content: formDataWorkbook(summary) };
}

const CLASS_WAITS_FOR_RESULT = 'Class not settled yet: the learner joins the class once the enrolment result has reached Finance and Operations';

/** A real run with an enrolled learner whose result email did not go: the order needs attention. */
function resultEmailOwed(decision: EnrolmentResultDecision, reported: boolean, dryRun: boolean): boolean {
  return !dryRun && decision.done && decision.enrolled > 0 && !reported && !decision.reviewReason;
}

export interface OrderIntakeRunReport {
  enabled: boolean;
  dryRun: boolean;
  /** True when another real run held the lock for the whole wait: nothing was done. */
  busy?: boolean;
  feed: string;
  received: number;
  created: number;
  processed: number;
  orders: IntakeStepReport[];
  /**
   * The posted orders (`orders` in the request) that are now saved in the TMS, by storefront
   * order item ID. The storefront checks every item it posted is here and escalates when one is
   * not (user rule, 2026-12-17). Absent on a preview.
   */
  savedItemIds?: number[];
  /** Backfilled orders whose learner was not enrolled, moved into the normal flow by this run (would be, on a preview). */
  promotedHistorical?: number;
  /** The Needs attention alert of this run: how many orders are waiting and whether the email went. */
  reviewAlert?: { open: number; sendNow: number; email: string; to: string | null; cc: string[] };
}

interface OrderIntakeOptions {
  dryRun?: boolean;
  orders?: unknown[];
  pull?: boolean;
  intakeId?: string;
  calendarOnly?: boolean;
}

/**
 * Backfilled orders (calendar-only) whose class has not started and whose learner is not enrolled for
 * it join the normal flow: the learner is enrolled from the order's details or gets the SWDA / company
 * form, then the invoices follow (historicalOrdersOwedEnrolmentSql; user rule, 2026-12-23). A preview
 * changes nothing and returns the orders it would move. Never throws: a failed check moves none.
 */
export async function promoteHistoricalOrders(opts: { dryRun: boolean; ids?: string[] }): Promise<string[]> {
  try {
    await ensureOrderIntakeSchema();
    const params = [sgtToday(), opts.ids?.length ? opts.ids : null];
    if (opts.dryRun) return (await pool.query<{ id: string }>(historicalOrdersOwedEnrolmentSql, params)).rows.map((r) => r.id);
    const moved = await pool.query<{ id: string }>(
      `UPDATE order_intake SET historical_calendar_only = false, updated_at = NOW()
        WHERE id IN (${historicalOrdersOwedEnrolmentSql}) RETURNING id`, params);
    return moved.rows.map((r) => r.id);
  } catch (e: any) {
    console.error('[order-intake] backfilled order check failed:', e?.message);
    return [];
  }
}

/**
 * One pass: take in pushed and fed orders, then move every open order forward. A real run holds
 * the flow's lock (orderIntakeLock.ts), so the storefront's order-time call and the Scheduler
 * never work on the same order at once; a preview saves nothing and needs no lock.
 */
export async function runOrderIntake(options: OrderIntakeOptions = {}): Promise<OrderIntakeRunReport> {
  if (options.dryRun !== false) return runOrderIntakeUnlocked(options);
  const done = await withOrderIntakeLock(pool, () => runOrderIntakeUnlocked(options));
  if (done) return done;
  const settings = await loadOrderIntakeSettings();
  return {
    enabled: settings.enabled, dryRun: false, busy: true,
    feed: 'Another run of the order enrolment flow is still in progress: nothing done, call again',
    received: (options.orders || []).length, created: 0, processed: 0, orders: [],
  };
}

/** The storefront order item IDs of the posted orders. */
function postedItemIds(orders?: unknown[]): number[] {
  return Array.from(new Set((orders || []).map((o) => normaliseIncomingOrder(o)?.orderItemId).filter((id): id is number => !!id)));
}

/** Which of these storefront order items the TMS holds (the storefront's receipt check). */
export async function savedOrderItemIds(itemIds: number[]): Promise<number[]> {
  if (!itemIds.length) return [];
  await ensureOrderIntakeSchema();
  const rows = (await pool.query<{ order_item_id: string }>(
    `SELECT order_item_id FROM order_intake WHERE source = $1 AND order_item_id = ANY($2::bigint[])`, [SOURCE, itemIds])).rows;
  return rows.map((r) => Number(r.order_item_id)).sort((a, b) => a - b);
}

/** The receipt check's lookup: the TMS state of each storefront order item it holds. */
export async function orderItemReceipts(itemIds: number[]): Promise<Array<{ orderItemId: number; orderNumber: string | null;
  courseCode: string; startDate: string | null; state: string; lastError: string | null; receivedAt: string; tracker: OrderTracker }>> {
  if (!itemIds.length) return [];
  await ensureOrderIntakeSchema();
  const rows = (await pool.query(
    `SELECT oi.order_item_id, oi.order_number, oi.course_code, oi.start_date::text AS start_date, oi.state, oi.last_error, oi.created_at,
            oi.sponsorship, oi.form_kind, oi.course_run_uuid, oi.form_email_sent_at, oi.form_submitted_at, oi.enrolled_at,
            oi.cancelled_at, oi.calendar_result, cr.course_run_id::text AS course_run_id,
            CASE WHEN oi.form_kind = 'company' AND cr.id IS NOT NULL THEN ${companyOrderOnAdminCalendarSql()} ELSE FALSE END AS company_class_visible,
            -- Self-sponsored: every enrolled learner of the order has its QuickBooks invoices (NULL: none enrolled yet).
            (SELECT bool_and(r.invoiced_at IS NOT NULL) FROM enrolment_detail_request r
              WHERE r.order_intake_id = oi.id AND r.status = 'enrolled') AS self_invoiced
       FROM order_intake oi
       LEFT JOIN course_run cr ON cr.id = oi.course_run_uuid
      WHERE oi.source = $1 AND oi.order_item_id = ANY($2::bigint[]) ORDER BY oi.order_item_id`, [SOURCE, itemIds])).rows;
  // The invoice step shows only while self-sponsored billing is switched on (Order Enrolment Emails).
  const billing = (await loadOrderIntakeSettings().catch(() => null))?.orderInvoiceEnabled === true;
  return rows.map((r: any) => ({ orderItemId: Number(r.order_item_id), orderNumber: r.order_number, courseCode: r.course_code,
    startDate: r.start_date, state: r.state, lastError: r.last_error, receivedAt: new Date(r.created_at).toISOString(),
    // The steps for the storefront's admin order page (lib/orderIntake/orderTrackerRule.ts).
    tracker: orderTracker({
      state: r.state, sponsorship: r.sponsorship || 'unknown', formKind: r.form_kind, hasClass: !!r.course_run_uuid,
      courseRunId: r.course_run_id || null, formEmailedAt: r.form_email_sent_at, formSubmittedAt: r.form_submitted_at,
      enrolledAt: r.enrolled_at,
      calendarStatus: r.form_kind === 'company' && (!r.company_class_visible || r.calendar_result?.runUuid !== r.course_run_uuid)
        ? 'retry' : r.calendar_result?.status ?? null,
      lastError: r.last_error, cancelledAt: r.cancelled_at,
      invoiced: billing && r.form_kind !== 'company' && r.sponsorship !== 'company' ? (r.self_invoiced ?? false) : null,
    }) }));
}

async function runOrderIntakeUnlocked(options: OrderIntakeOptions): Promise<OrderIntakeRunReport> {
  const dryRun = options.dryRun !== false;
  const settings = await loadOrderIntakeSettings();
  const report: OrderIntakeRunReport = { enabled: settings.enabled, dryRun, feed: 'not read', received: 0, created: 0, processed: 0, orders: [] };

  // Off (tenant opt-in): a real run saves nothing, emails nobody and enrols nobody.
  if (!settings.enabled && !dryRun) {
    report.feed = 'The order enrolment flow is off (Training Provider → Order Enrolment Emails): nothing saved or sent';
    report.received = (options.orders || []).length;
    report.savedItemIds = await savedOrderItemIds(postedItemIds(options.orders));
    return report;
  }

  const incoming: IncomingOrder[] = [];
  const raw = new Map<number, unknown>();
  let checkpoint: Awaited<ReturnType<typeof pullStorefrontOrders>>['checkpoint'];
  for (const item of options.orders || []) {
    const order = normaliseIncomingOrder(item);
    if (order) { incoming.push(order); raw.set(order.orderItemId, item); }
  }
  if (!options.calendarOnly && options.pull !== false && !options.intakeId) {
    const fed = await pullStorefrontOrders({ dryRun });
    checkpoint = fed.checkpoint;
    report.feed = fed.detail ? `${fed.status}: ${fed.detail}` : fed.status;
    // An order the storefront just posted is also in the feed: the posted copy is kept once.
    const posted = new Set(incoming.map((o) => o.orderItemId));
    for (const order of fed.orders) {
      if (posted.has(order.orderItemId)) continue;
      incoming.push(order); raw.set(order.orderItemId, fed.raw.get(order.orderItemId));
    }
  }
  report.received = incoming.length;

  let ids: string[] = [];
  if (dryRun) {
    // A preview saves nothing: orders not yet stored are described from what was received.
    for (const order of incoming) {
      const known = (await pool.query<{ id: string }>(
        `SELECT id FROM order_intake WHERE source = $1 AND order_item_id = $2`, [SOURCE, order.orderItemId])).rows[0];
      if (known) ids.push(known.id);
      else report.orders.push({
        id: `new:${order.orderItemId}`, orderNumber: order.orderNumber, courseCode: order.courseCode, startDate: order.startDate,
        sponsorship: order.sponsorship, state: orderHandledHere(order.courseCode) ? 'received' : 'skipped',
        steps: [orderHandledHere(order.courseCode)
          ? options.calendarOnly ? 'New order: would be saved and added to both calendars'
            : `New order: would be saved, then sent the ${formKindFor(order.sponsorship) === 'company' ? 'company' : 'SWDA'} form`
          : 'Not a funded course: the storefront handles it'],
      });
    }
  } else if (incoming.length) {
    const saved = await receiveOrders(incoming, raw, options.calendarOnly === true);
    report.created = saved.created;
    ids = saved.ids;
  }
  if (!dryRun) report.savedItemIds = await savedOrderItemIds(postedItemIds(options.orders));
  if (!dryRun && checkpoint) {
    // Only advance after all receipts have been saved. Another successful pull may have advanced it already.
    await pool.query(`UPDATE order_intake_setting SET feed_cursor=$1::jsonb,updated_at=NOW()
      WHERE id=1 AND feed_cursor=$2::jsonb`, [checkpoint.next, checkpoint.previous]);
  }
  // Backfilled orders still owed an enrolment join the normal flow before the sweep picks the open orders.
  if (!options.calendarOnly) {
    const promoted = await promoteHistoricalOrders({ dryRun, ids: options.intakeId ? [options.intakeId] : undefined });
    report.promotedHistorical = promoted.length;
    // A preview cannot change the flag, so it previews those orders as the normal flow would run them.
    if (dryRun && !options.intakeId) ids = Array.from(new Set([...ids, ...promoted]));
  }
  if (options.intakeId) ids = [options.intakeId];
  else if (!options.calendarOnly) {
    const open = await pool.query<{ id: string }>(
      `SELECT id FROM order_intake oi WHERE cancelled_at IS NULL AND (
        (NOT historical_calendar_only AND state = ANY($1::text[]))
        -- Enrolled self-sponsored orders whose QuickBooks invoices or invoice emails are not finished.
        OR ($3::boolean AND ${ordersToBillSql('$4')})
        OR (historical_calendar_only AND start_date >= $2::date AND calendar_result->>'status' IS DISTINCT FROM 'verified')
        OR (NOT historical_calendar_only AND state IN ('review','enrolled') AND start_date >= $2::date
          AND (calendar_result->>'status' IS DISTINCT FROM 'verified')
          AND (state='enrolled' OR calendar_result->>'status'='retry'
            OR (course_run_uuid IS NULL AND calendar_result->>'status'='provisional'))))
        AND ${await notStoppedSql(`'order:' || oi.id::text`)}
        ORDER BY historical_calendar_only, (state IN ('received','class_pending')) DESC, updated_at LIMIT 100`,
      [OPEN_ORDER_STATES, sgtToday(), settings.orderInvoiceEnabled, settings.orderInvoiceFrom]);
    ids = Array.from(new Set([...ids, ...open.rows.map((r) => r.id)]));
  }
  for (const id of ids) {
    const step = await processOrderIntake(id, { dryRun, settings, calendarOnly: options.calendarOnly }).catch((e: any): IntakeStepReport => ({
      id, orderNumber: null, courseCode: '', startDate: null, sponsorship: 'unknown', state: 'review', steps: [], error: e?.message || String(e),
    }));
    report.orders.push(step);
    report.processed++;
  }
  // Enrolled orders the storefront has not been told about yet (a failed call, or enrolled by staff).
  if (!dryRun && !options.calendarOnly) {
    const told = await reportEnrolledOrdersToStorefront().catch(() => null);
    if (told?.steps.length) report.feed += ` · ${told.steps.length} storefront status update(s)`;
  }
  // Orders that stopped at Needs attention: staff are told by email, each order at most once a day.
  if (!options.calendarOnly) {
    report.reviewAlert = await alertOrdersInReview({ dryRun })
      .then((r) => ({ open: r.open, sendNow: r.sendNow, email: r.email, to: r.to, cc: r.cc }))
      .catch((e: any) => ({ open: 0, sendNow: 0, email: `failed: ${e?.message || e}`, to: null, cc: [] as string[] }));
  }
  return report;
}

// ── A company invoice QuickBooks could not make ───────────────────────────────────────────

/**
 * After a company invoice sweep: each failed group whose learners came from a website order puts
 * that order at Needs attention (E5) and alerts staff now (companyInvoiceReviewReason). Never throws.
 */
export async function escalateCompanyInvoiceFailures(applicationIds: string[],
  errors: Array<{ error?: string | null; employerUen?: string | null; employerOrgName?: string | null; courseRunId?: string | null; isNotEnrolled?: boolean }>): Promise<number> {
  let stopped = 0;
  try {
    if (!applicationIds.length || !errors.length) return 0;
    if (!(await pool.query(`SELECT to_regclass('public.order_intake') IS NOT NULL AS ok`)).rows[0]?.ok) return 0;
    for (const err of errors) {
      const reason = companyInvoiceReviewReason(err);
      if (!reason) continue;
      const orders = (await pool.query<{ id: string }>(
        `SELECT DISTINCT oi.id::text AS id
           FROM public.company_application ca JOIN public.order_intake oi ON oi.id = ca.order_intake_id
          WHERE ca.id = ANY($1::uuid[]) AND ca.ca_cancelled_at IS NULL
            AND upper(trim(COALESCE(ca.employer_uen, ''))) = upper(trim($2))
            AND trim(COALESCE(ca.course_run_id::text, '')) = trim($3)
            AND oi.state NOT IN ('cancelled', 'skipped')`,
        [applicationIds, String(err.employerUen || ''), String(err.courseRunId || '')])).rows;
      for (const o of orders) { await setState(o.id, 'review', reason); stopped++; }
    }
    if (stopped) await alertOrdersInReview({ dryRun: false }).catch(() => null);
  } catch (e: any) {
    console.warn('[order-intake] company invoice escalation failed (non-fatal):', e?.message);
  }
  return stopped;
}

// ── The learner's SWDA form came back ─────────────────────────────────────────────────────

/**
 * Called by the public SWDA form when it was opened from an order's email. Ties the form to
 * the order, enrols a self-sponsored learner on TPGateway (when the flow and auto-enrol are on)
 * and emails the form data to staff. Runs after the learner has their answer: it never throws.
 */
export async function onOrderSwdaFormSubmitted(intakeId: string, requestId: string): Promise<{ enrolled: boolean; email: OrderEmailResult | null }> {
  try {
    await ensureOrderIntakeSchema();
    await pool.query(`UPDATE enrolment_detail_request SET order_intake_id = $2 WHERE id = $1`, [requestId, intakeId]);
    await pool.query(
      // A submitted form puts a backfilled (calendar-only) order into the flow: enrolment, result, invoices (2026-12-23).
      `UPDATE order_intake SET state = 'form_submitted', form_submitted_at = COALESCE(form_submitted_at, NOW()), last_error = NULL,
              historical_calendar_only = false, updated_at = NOW()
        WHERE id = $1 AND state IN ('received', 'class_pending', 'form_sent', 'form_submitted', 'review')`, [intakeId]);
    const row = await loadIntake({ id: intakeId });
    let request = (await pool.query(`SELECT ${REQUEST_COLUMNS} FROM enrolment_detail_request WHERE id = $1`, [requestId])).rows[0];
    if (!row || !request) return { enrolled: false, email: null };
    const settings = await loadOrderIntakeSettings();
    const self = request.sponsorship_type === 'Individual';

    let result: string;
    let refused = false;
    if (request.status === 'enrolled') result = `Already enrolled on TPGateway (${request.enrolment_ref || 'ref on file'}).`;
    else if (await isStopped(`order:${intakeId}`)) result = 'Not enrolled: staff stopped this order on the Execution tab. Press Resume there and the learner is enrolled.';
    else if (!settings.enabled) result = 'Not enrolled: the order enrolment flow is off. Enrol from E-Attendance → Enrolment Requests.';
    else if (!self) result = 'Not enrolled automatically: the learner chose Company sponsored. Verify the employment documents, then enrol from E-Attendance → Enrolment Requests.';
    else if (!settings.autoEnrol) result = 'Not enrolled automatically (auto-enrol is off). Enrol from E-Attendance → Enrolment Requests.';
    else {
      const outcome = await enrolDetailRequestOnTpg(request, null, { deferClassSettle: true });
      request = { ...request, status: outcome.success ? 'enrolled' : 'failed', enrolment_ref: outcome.request?.enrolmentRef ?? request.enrolment_ref };
      result = outcome.success ? `Enrolled on TPGateway: ${outcome.message}` : `TPGateway did not accept the enrolment: ${outcome.message}`;
      refused = !outcome.success;
      // The class (Admin Calendar, Google event, trainer invitation) is settled by processOrderIntake
      // below, after the email that follows has given Finance and Operations the result.
    }

    // The email below is the one that gives Finance and Operations the result: it names the SSG grant too.
    let grant: string | null = null;
    if (request.status === 'enrolled' && request.enrolment_ref) {
      const [withGrant] = await withLearnerGrants([personalResultOf(request)], { refresh: true });
      grant = withGrant?.grant || 'Not issued by SSG yet';
      result += ` SSG grant: ${grant}.`;
    }
    const ctx = await emailContext(row);
    // SkillsFuture Credit: the learner's proforma (the QuickBooks Estimate's PDF) goes with the form data.
    const proforma = self && request.uses_sfc && request.nric
      ? await formProformaFor(request.course_run_uuid, request.nric).catch(() => null) : null;
    const proformaPdf = proforma ? await readProformaPdf(proforma.id).catch(() => null) : null;
    // The body opens with a summary (company, learners, enrolled, pending) and the form data goes as an
    // Excel file too (lib/orderIntake/formDataWorkbookRule.ts, user rule 2026-12-19).
    const formName = enrolmentFormName('personal', ctx.ibf || !!request.ibf_info);
    const enrolled = request.status === 'enrolled';
    const summary: FormSubmissionSummary = {
      form: formName, sponsorship: self ? 'Self-sponsored' : 'Company-sponsored',
      courseTitle: ctx.courseTitle, courseCode: ctx.courseCode, courseDates: courseDatesLabel(ctx.startDate, ctx.endDate),
      courseRunId: ctx.courseRunId, orderNumber: ctx.orderNumber,
      company: [
        ['Company', request.employer_name], ['Company UEN', request.employer_uen], ['Company contact', request.employer_contact_name],
        ['Company contact email', request.employer_contact_email], ['Company contact number', request.employer_contact_number],
        ...checkoutChoiceRows(row),
      ],
      learners: [{
        fullName: request.trainee_name, nric: request.nric, dateOfBirth: request.date_of_birth, nationality: request.nationality,
        email: request.email, mobile: request.contact_number,
        state: enrolled ? 'enrolled' : refused ? 'refused' : 'waiting',
        enrolmentId: enrolled ? request.enrolment_ref : null, grant, note: result,
        extra: [
          ...(self ? [
            ['SkillsFuture Credit', request.uses_sfc === true ? 'Yes, will claim' : request.uses_sfc === false ? 'No' : 'Not asked'],
            ['SkillsFuture Credit claim ID', request.uses_sfc ? (request.sfc_claim_id || 'Not given') : ''],
            ['SkillsFuture Credit amount', request.uses_sfc && Number(request.sfc_amount) > 0 ? Number(request.sfc_amount).toFixed(2) : ''],
            ['Proforma invoice', proforma ? proforma.proforma_no : ''],
            ['Proforma net fee', proforma ? Number(proforma.net_fee || 0).toFixed(2) : ''],
          ] as Array<[string, unknown]> : []),
          ...ibfPersonalRows(request.ibf_info),
        ],
      }],
    };
    const dataFileName = formDataFileName(ctx.courseRunId, request.trainee_name || request.email || 'learner');
    const email = await sendStaffFormEmail(ctx, {
      dataFile: { filename: dataFileName, contentType: XLSX_MIME, content: formDataWorkbook(summary) },
      attachments: proformaPdf
        ? [{ filename: `Proforma_${proformaPdf.number.replace(/[^A-Za-z0-9-]/g, '_')}.pdf`, contentType: 'application/pdf', content: proformaPdf.pdf }]
        : [],
      sponsorship: self ? 'Self-sponsored' : 'Company-sponsored',
      enrolmentResult: result,
      formDataHtml: formSummaryHtml(summary, dataFileName) + htmlFactTable([
        ['Form', formName],
        ['Full name (as in NRIC)', request.trainee_name], ['NRIC / FIN', request.nric], ['Date of birth', request.date_of_birth],
        ['Nationality', request.nationality], ['Contact number', request.contact_number], ['Email', request.email],
        ['Sponsorship', self ? 'Self-sponsored' : 'Company-sponsored'],
        ...(self ? [
          ['SkillsFuture Credit', request.uses_sfc === true ? 'Yes, will claim' : request.uses_sfc === false ? 'No' : 'Not asked'],
          ['SkillsFuture Credit claim ID', request.uses_sfc ? (request.sfc_claim_id || 'Not given') : null],
          ['Claim checked with SSG', request.uses_sfc && request.sfc_claim_id
            ? (request.sfc_claim_verified ? `Yes: ${request.sfc_claim_status || 'found'}` : 'No: SSG could not be reached, Finance to check') : null],
          ['SkillsFuture Credit amount', request.uses_sfc && Number(request.sfc_amount) > 0 ? `S$${Number(request.sfc_amount).toFixed(2)}` : null],
          ['Proforma invoice (QuickBooks Estimate)', proforma
            ? `${proforma.proforma_no}, net fee S$${Number(proforma.net_fee || 0).toFixed(2)}: ${proformaLink(proforma.id)}` : null],
        ] as Array<[string, unknown]> : []),
        ['Company', request.employer_name], ['Company UEN', request.employer_uen], ['Company contact', request.employer_contact_name],
        ['Company contact email', request.employer_contact_email], ['Company contact number', request.employer_contact_number],
        ...ibfPersonalRows(request.ibf_info),
      ]),
    }, { dryRun: false });
    // That email already gave Finance the result: the order flow does not send it a second time.
    const learners = await orderLearnerResults(row).catch(() => []);
    const decision = enrolmentResultDecision(learners);
    if (email.status === 'sent' && decision.done) await markEnrolmentResultReported(row, decision.key);
    await processOrderIntake(intakeId, { dryRun: false, settings }).catch(() => undefined);
    return { enrolled: request.status === 'enrolled', email };
  } catch (e: any) {
    console.error('[order-intake] SWDA form follow-up failed:', e?.message);
    return { enrolled: false, email: null };
  }
}

// ── The order's link on the public SWDA form ──────────────────────────────────────────────

export interface OrderFormAccess {
  id: string;
  /** The class is live (not deleted, not Cancelled, not ended over 30 days ago): the order's link opens the form before the 14-day QR window. */
  open: boolean;
  /** Name, email and phone from the order; NRIC/FIN, date of birth and nationality when the storefront checkout collected them. */
  prefill: { traineeName: string; email: string; contactNumber: string } & OrderLearnerPrefill;
}

/** The order behind `?order=<token>` on /enrol/<class>, when the token belongs to that class. */
/**
 * The open website order of this class for a learner who filled in the plain SWDA Personal Form (no
 * order link): the order whose buyer email is the form's, self or unknown sponsorship, not enrolled or
 * cancelled. Its flow then enrols and bills the learner like an order-link submission (user rule, 2026-12-23).
 * Only one such order: two are left for staff. Never throws.
 */
export async function openOrderForLearnerEmail(runUuid: string, email: string): Promise<string | null> {
  if (!email || !email.includes('@')) return null;
  try {
    await ensureOrderIntakeSchema();
    const rows = (await pool.query<{ id: string }>(
      `SELECT id FROM order_intake
        WHERE course_run_uuid = $1 AND lower(buyer_email) = lower($2) AND cancelled_at IS NULL
          AND state NOT IN ('cancelled', 'skipped', 'enrolled') AND COALESCE(sponsorship, 'unknown') <> 'company'
          AND COALESCE(form_kind, '') <> 'company'
        LIMIT 2`, [runUuid, email.trim()])).rows;
    return rows.length === 1 ? rows[0].id : null;
  } catch (e: any) {
    console.error('[order-intake] order lookup by email failed:', e?.message);
    return null;
  }
}

export async function orderForSwdaForm(token: string, runUuid: string): Promise<OrderFormAccess | null> {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
  try {
    const row = await loadIntake({ token });
    if (!row || row.course_run_uuid !== runUuid || row.state === 'cancelled' || row.state === 'skipped') return null;
    const live = (await pool.query<{ live: boolean }>(
      `SELECT (COALESCE(is_deleted, false) = false AND class_status IS DISTINCT FROM 'Cancelled'
               AND (end_date IS NULL OR (NOW() AT TIME ZONE 'Asia/Singapore')::date <= end_date + 30)) AS live
         FROM course_run WHERE id = $1`, [runUuid])).rows[0];
    const payload = (await pool.query<{ source_payload: unknown }>(
      `SELECT source_payload FROM order_intake WHERE id = $1`, [row.id])).rows[0]?.source_payload;
    return {
      id: row.id, open: !!live?.live,
      prefill: {
        traineeName: row.buyer_name || '', email: row.buyer_email || '', contactNumber: (row.buyer_phone || '').replace(/\D/g, ''),
        ...orderLearnerPrefill(payload),
      },
    };
  } catch (e: any) {
    console.error('[order-intake] order link lookup failed:', e?.message);
    return null;
  }
}

/**
 * Skips the SWDA / IBF Personal Form for an order whose own details are complete (orderDirectEnrol):
 * saves the learner's enrolment request from the order, exactly as a submitted form would be saved, and
 * marks the order Form received, so step 4 of the flow enrols the learner on TPGateway, emails the result
 * to Finance and Operations, settles the class and bills. 'form': the form is still needed.
 * A learner who said Yes to SkillsFuture Credit at checkout, with the amount, is saved with both: step 4
 * first emails their proforma for the claim (sendOrderSfcProformas), then enrols them at once.
 */
async function skipFormWhenComplete(
  row: IntakeRow, ctx: { runUuid: string | null; ibf: boolean }, report: IntakeStepReport, dryRun: boolean,
): Promise<'saved' | 'dry_run' | 'form'> {
  if (!ctx.runUuid) return 'form';
  const payload = (await pool.query<{ source_payload: unknown }>(
    `SELECT source_payload FROM order_intake WHERE id = $1`, [row.id])).rows[0]?.source_payload;
  const plan = orderDirectEnrol(
    { sponsorship: row.sponsorship, quantity: row.quantity, buyerName: row.buyer_name, buyerEmail: row.buyer_email, buyerPhone: row.buyer_phone },
    payload, { ibf: ctx.ibf });
  const form = enrolmentFormName('personal', ctx.ibf);
  if (!plan.direct) { report.steps.push(`${form} needed: ${plan.reason}`); return 'form'; }
  const d = plan.details;
  const sfcAmount = d.usesSfc && Number(d.sfcAmount) > 0 ? Number(d.sfcAmount) : null;
  const sfcNote = sfcAmount ? `; SkillsFuture Credit S$${sfcAmount.toFixed(2)}: the proforma invoice is emailed for the claim, and the enrolment does not wait for it` : '';
  if (dryRun) { report.steps.push(`Would skip the ${form}: the website sent every detail; the learner is enrolled directly${sfcNote}`); return 'dry_run'; }
  await ensureEnrolmentDetailRequestTable();
  const saved = await pool.query<{ id: string }>(
    `INSERT INTO enrolment_detail_request
       (course_run_uuid, trainee_name, nric, contact_number, email, date_of_birth, sponsorship_type, nationality, uses_sfc, ibf_info, order_intake_id, sfc_amount)
     VALUES ($1, $2, $3, $4, $5, $6::date, 'Individual', $7, $10, $8::jsonb, $9, $11)
     ON CONFLICT (course_run_uuid, nric) DO UPDATE SET
       trainee_name = EXCLUDED.trainee_name, contact_number = EXCLUDED.contact_number, email = EXCLUDED.email,
       date_of_birth = EXCLUDED.date_of_birth, nationality = EXCLUDED.nationality,
       -- A claim already on record (the learner's own form) keeps its SkillsFuture Credit answer and amount.
       uses_sfc = CASE WHEN NULLIF(TRIM(COALESCE(enrolment_detail_request.sfc_claim_id, '')), '') IS NULL THEN EXCLUDED.uses_sfc ELSE enrolment_detail_request.uses_sfc END,
       sfc_amount = CASE WHEN NULLIF(TRIM(COALESCE(enrolment_detail_request.sfc_claim_id, '')), '') IS NULL THEN EXCLUDED.sfc_amount ELSE enrolment_detail_request.sfc_amount END,
       ibf_info = COALESCE(EXCLUDED.ibf_info, enrolment_detail_request.ibf_info),
       order_intake_id = EXCLUDED.order_intake_id,
       status = CASE WHEN enrolment_detail_request.status = 'enrolled' THEN 'enrolled' ELSE 'submitted' END,
       last_error = NULL, updated_at = NOW()
     RETURNING id::text`,
    [ctx.runUuid, d.traineeName, d.nric, d.contactNumber, d.email, d.dateOfBirth, d.nationality,
      plan.ibfInfo ? JSON.stringify(plan.ibfInfo) : null, row.id, !!sfcAmount, sfcAmount]);
  if (!saved.rows[0]) return 'form';
  await pool.query(
    `UPDATE order_intake SET state = 'form_submitted', form_kind = 'personal', form_submitted_at = COALESCE(form_submitted_at, NOW()),
            last_error = NULL, updated_at = NOW() WHERE id = $1`, [row.id]);
  report.steps.push(`${form} skipped: the website sent every detail; ${d.traineeName} goes straight to TPGateway enrolment${sfcNote}`);
  return 'saved';
}

/** The learner of a one-seat order was already on the class's SWDA enrolments: the order is done. */
export async function onOrderLearnerAlreadyEnrolled(intakeId: string): Promise<void> {
  await pool.query(
    `UPDATE order_intake
        SET state = CASE WHEN quantity <= 1 THEN 'enrolled' ELSE 'form_submitted' END,
            form_submitted_at = COALESCE(form_submitted_at, NOW()),
            enrolled_at = CASE WHEN quantity <= 1 THEN COALESCE(enrolled_at, NOW()) ELSE enrolled_at END,
            last_error = NULL, updated_at = NOW()
      WHERE id = $1 AND state IN ('received', 'class_pending', 'form_sent', 'form_submitted', 'review')`, [intakeId],
  ).catch((e) => console.error('[order-intake] could not close the order:', e?.message));
}
