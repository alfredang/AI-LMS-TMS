/**
 * Has the learner paid their Direct Application? (user rule, 2026-12-16)
 *
 * TPGateway reports "Confirmed" for paid and unpaid learners alike; the difference is
 * `paymentDetail.status` of the application ("Paid" / "Pending"), which the portal shows as
 * "Confirmed (Pending payment)". Every pull of TPGateway (the Fetch & Enrol Direct Applications
 * job and the manual Retrieve) stores it on the application, so the TMS knows who has paid:
 * `da_application.tpg_payment_status` and when it was last read (`tpg_payment_checked_at`).
 *
 * It is information only: enrolment never waits for payment (a Confirmed application is
 * enrolled either way), and nothing here writes to QuickBooks.
 */
import pool from './db';

export type DaPaymentState = 'paid' | 'pending' | 'unknown';

/** TPGateway's wording → paid / pending / unknown. */
export function daPaymentState(status: unknown): DaPaymentState {
  const s = String(status ?? '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (s === 'paid' || s.startsWith('paid ') || s === 'payment received' || s === 'completed') return 'paid';
  if (s.includes('pending') || s.includes('unpaid') || s.includes('not paid')) return 'pending';
  return 'unknown';
}

export const DA_PAYMENT_LABEL: Record<DaPaymentState, string> = {
  paid: 'Paid', pending: 'Pending payment', unknown: 'Not reported',
};

const g = globalThis as unknown as { __daPaymentColumns?: Promise<void> };

/** Twin of database/migrations/da_application_payment_status.sql (migrations do not run on deploy). */
export function ensureDaPaymentColumns(): Promise<void> {
  g.__daPaymentColumns ??= pool.query(`
    ALTER TABLE da_application
      ADD COLUMN IF NOT EXISTS tpg_payment_status TEXT,
      ADD COLUMN IF NOT EXISTS tpg_payment_checked_at TIMESTAMPTZ`)
    .then(() => undefined)
    .catch((err) => { g.__daPaymentColumns = undefined; throw err; });
  return g.__daPaymentColumns;
}

/** Store what TPGateway said about payment. A blank status never erases a known one. */
export async function saveDaPaymentStatus(applicationId: string, status: unknown): Promise<void> {
  const value = String(status ?? '').trim();
  if (!applicationId || !value) return;
  await ensureDaPaymentColumns();
  await pool.query(
    `UPDATE da_application SET tpg_payment_status = $2, tpg_payment_checked_at = NOW() WHERE application_id = $1`,
    [applicationId, value.slice(0, 80)],
  );
}
