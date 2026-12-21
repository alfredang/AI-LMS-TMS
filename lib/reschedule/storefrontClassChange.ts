import pool from '../db';
import { isStopped } from '../sop/workflowStop';
import {
  STOREFRONT_CLASS_CHANGE_SCHEMA_SQL,
  type ClassChangeKind,
  type ClassChangeRecord,
  type ClassChangeStatus,
} from './storefrontClassChangeRule';

/**
 * Store of the website reschedule and withdrawal requests (rule: storefrontClassChangeRule.ts).
 * Table `storefront_class_change`, twin of database/migrations/storefront_class_change.sql,
 * created on first use.
 */

let ready: Promise<void> | null = null;
export function ensureStorefrontClassChangeTable(): Promise<void> {
  if (!ready) {
    ready = pool.query(STOREFRONT_CLASS_CHANGE_SCHEMA_SQL).then(() => undefined).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

/**
 * Save one form submission with its current status. The same submission sent again (the
 * storefront repeats a reschedule that had no answer) updates its row and counts the attempt;
 * a row already completed keeps that status.
 */
export async function saveClassChange(
  rec: ClassChangeRecord, status: ClassChangeStatus, note: string | null,
): Promise<{ id: string; created: boolean }> {
  await ensureStorefrontClassChangeTable();
  const r = await pool.query(
    `INSERT INTO storefront_class_change
       (kind, source_site, source_id, learner_name, learner_email, learner_phone, nric_masked,
        course_code, course_title, current_run_id, target_run_id, order_ref, net_amount_paid,
        sfc_claimed, refund_amount, reason, status, result_note, submitted_at, original_date, requested_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     ON CONFLICT (kind, source_site, source_id) DO UPDATE SET
       learner_name = COALESCE(EXCLUDED.learner_name, storefront_class_change.learner_name),
       learner_email = COALESCE(EXCLUDED.learner_email, storefront_class_change.learner_email),
       learner_phone = COALESCE(EXCLUDED.learner_phone, storefront_class_change.learner_phone),
       nric_masked = COALESCE(EXCLUDED.nric_masked, storefront_class_change.nric_masked),
       course_code = COALESCE(EXCLUDED.course_code, storefront_class_change.course_code),
       course_title = COALESCE(EXCLUDED.course_title, storefront_class_change.course_title),
       current_run_id = COALESCE(EXCLUDED.current_run_id, storefront_class_change.current_run_id),
       target_run_id = COALESCE(EXCLUDED.target_run_id, storefront_class_change.target_run_id),
       order_ref = COALESCE(EXCLUDED.order_ref, storefront_class_change.order_ref),
       net_amount_paid = COALESCE(EXCLUDED.net_amount_paid, storefront_class_change.net_amount_paid),
       sfc_claimed = COALESCE(EXCLUDED.sfc_claimed, storefront_class_change.sfc_claimed),
       refund_amount = COALESCE(EXCLUDED.refund_amount, storefront_class_change.refund_amount),
       reason = COALESCE(EXCLUDED.reason, storefront_class_change.reason),
       original_date = COALESCE(EXCLUDED.original_date, storefront_class_change.original_date),
       requested_date = COALESCE(EXCLUDED.requested_date, storefront_class_change.requested_date),
       status = CASE WHEN storefront_class_change.status = 'completed' THEN 'completed' ELSE EXCLUDED.status END,
       result_note = CASE WHEN storefront_class_change.status = 'completed' AND EXCLUDED.status <> 'completed'
                          THEN storefront_class_change.result_note
                          ELSE COALESCE(EXCLUDED.result_note, storefront_class_change.result_note) END,
       attempts = storefront_class_change.attempts + CASE WHEN EXCLUDED.status = 'received' THEN 1 ELSE 0 END,
       updated_at = NOW()
     RETURNING id::text AS id, (xmax = 0) AS created`,
    [rec.kind, rec.sourceSite, rec.sourceId, rec.learnerName, rec.learnerEmail, rec.learnerPhone, rec.nricMasked,
      rec.courseCode, rec.courseTitle, rec.currentRunId, rec.targetRunId, rec.orderRef, rec.netAmountPaid,
      rec.sfcClaimed, rec.refundAmount, rec.reason, status, note ? note.slice(0, 2000) : null, rec.submittedAt, rec.originalDate, rec.requestedDate],
  );
  return { id: r.rows[0].id, created: !!r.rows[0].created };
}

/** As saveClassChange, for a caller whose own work must not fail because the record could not be kept. */
export async function saveClassChangeSafely(rec: ClassChangeRecord | null, status: ClassChangeStatus, note: string | null): Promise<void> {
  if (!rec) return;
  try {
    await saveClassChange(rec, status, note);
  } catch (e) {
    console.error('[storefront-class-change] could not record the request', e instanceof Error ? e.message : e);
  }
}

/** Staff stopped this request on the Execution tab: it is recorded, and nothing is changed until Resume. */
export async function classChangeStopped(rec: ClassChangeRecord | null): Promise<boolean> {
  if (!rec) return false;
  const id = (await pool.query(`SELECT id::text AS id FROM storefront_class_change WHERE kind = $1 AND source_site = $2 AND source_id = $3`,
    [rec.kind, rec.sourceSite, rec.sourceId]).catch(() => ({ rows: [] as any[] }))).rows[0]?.id;
  return !!id && isStopped(`change:${id}`);
}

export interface ClassChangeRow {
  id: string;
  kind: ClassChangeKind;
  sourceSite: string;
  sourceId: string;
  learnerName: string | null;
  learnerEmail: string | null;
  learnerPhone: string | null;
  nricMasked: string | null;
  courseCode: string | null;
  courseTitle: string | null;
  currentRunId: string | null;
  currentStart: string | null;
  targetRunId: string | null;
  targetStart: string | null;
  orderRef: string | null;
  netAmountPaid: string | null;
  sfcClaimed: string | null;
  refundAmount: string | null;
  reason: string | null;
  originalDate: string | null;
  requestedDate: string | null;
  status: ClassChangeStatus;
  resultNote: string | null;
  attempts: number;
  submittedAt: string | null;
  receivedAt: string;
  updatedAt: string;
}

/** The latest requests, newest first, with each class's title and start date from the TMS. */
export async function listClassChanges(opts: { kind?: ClassChangeKind | null; limit?: number } = {}): Promise<ClassChangeRow[]> {
  await ensureStorefrontClassChangeTable();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 200), 1), 500);
  const runJoin = (alias: string, col: string) => `LEFT JOIN LATERAL (
      SELECT cr.start_date, c.title FROM course_run cr JOIN course c ON c.id = cr.course_id
       WHERE cr.course_run_id = s.${col} ORDER BY COALESCE(cr.is_deleted, false) LIMIT 1) ${alias} ON TRUE`;
  const rows = (await pool.query(
    `SELECT s.id::text AS id, s.kind, s.source_site, s.source_id, s.learner_name, s.learner_email, s.learner_phone,
            s.nric_masked, s.course_code, COALESCE(s.course_title, cur.title) AS course_title,
            s.current_run_id, to_char(cur.start_date::date, 'YYYY-MM-DD') AS current_start,
            s.target_run_id, to_char(tgt.start_date::date, 'YYYY-MM-DD') AS target_start,
            s.order_ref, s.net_amount_paid, s.sfc_claimed, s.refund_amount, s.reason, s.original_date, s.requested_date,
            s.status, s.result_note, s.attempts, s.submitted_at, s.received_at, s.updated_at
       FROM storefront_class_change s
       ${runJoin('cur', 'current_run_id')}
       ${runJoin('tgt', 'target_run_id')}
      WHERE ($1::text IS NULL OR s.kind = $1)
      ORDER BY s.received_at DESC
      LIMIT $2`,
    [opts.kind || null, limit],
  )).rows;
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, sourceSite: r.source_site, sourceId: r.source_id,
    learnerName: r.learner_name, learnerEmail: r.learner_email, learnerPhone: r.learner_phone,
    nricMasked: r.nric_masked, courseCode: r.course_code, courseTitle: r.course_title,
    currentRunId: r.current_run_id, currentStart: r.current_start,
    targetRunId: r.target_run_id, targetStart: r.target_start,
    orderRef: r.order_ref, netAmountPaid: r.net_amount_paid, sfcClaimed: r.sfc_claimed,
    refundAmount: r.refund_amount, reason: r.reason, originalDate: r.original_date, requestedDate: r.requested_date, status: r.status, resultNote: r.result_note,
    attempts: Number(r.attempts) || 1, submittedAt: iso(r.submitted_at),
    receivedAt: iso(r.received_at) as string, updatedAt: iso(r.updated_at) as string,
  }));
}
