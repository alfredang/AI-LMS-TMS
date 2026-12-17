import { createHash } from 'crypto';
import type { Pool } from 'pg';

/**
 * One real run of the order enrolment flow at a time. The storefront calls the flow each time
 * an order is placed or cancelled, and staff can run it (Retry); two runs side by side would each
 * see the same new order and email its form twice. A second caller waits for the first (up to
 * `waitMs`), then runs and finds the order already moved on. Returns null when the lock is
 * still held after the wait: nothing was done, and the caller says so.
 *
 * A session lock must be taken and released on one pinned connection.
 */
export const ORDER_INTAKE_LOCK_WAIT_MS = 30_000;

export async function withOrderIntakeLock<T>(db: Pool, work: () => Promise<T>, waitMs = ORDER_INTAKE_LOCK_WAIT_MS): Promise<T | null> {
  const client = await db.connect();
  const lock = createHash('sha256').update('order-intake:run').digest().readInt32BE(0);
  let acquired = false;
  let destroy = false;
  try {
    const deadline = Date.now() + Math.max(0, waitMs);
    for (;;) {
      acquired = (await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [lock])).rows[0].acquired === true;
      if (acquired || Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return acquired ? await work() : null;
  } finally {
    if (acquired) {
      try { await client.query('SELECT pg_advisory_unlock($1)', [lock]); }
      catch { destroy = true; }
    }
    client.release(destroy);
  }
}
