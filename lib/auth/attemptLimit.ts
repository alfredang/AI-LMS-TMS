import { createHash } from 'crypto';
import pool from '../db';
import { ensureAndroidSchema } from '../android/schema';
import type { AttemptLimit } from './attemptLimitRule';

/**
 * Attempt counters, kept in the table the mobile sign-in already uses
 * (android_otp_limit, created on first use). When the database cannot count, the
 * process counts in memory, so a counter problem never blocks a sign-in and never
 * removes the limit.
 */

interface MemoryCount { attempts: number; until: number }
const memory = new Map<string, MemoryCount>();
const MEMORY_MAX = 20000;

function hashed(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function memoryCount(key: string, minutes: number, add: boolean): number {
  const now = Date.now();
  const held = memory.get(key);
  if (!held || held.until <= now) {
    if (!add) return 0;
    if (memory.size >= MEMORY_MAX) memory.clear();
    memory.set(key, { attempts: 1, until: now + minutes * 60000 });
    return 1;
  }
  if (add) held.attempts += 1;
  return held.attempts;
}

/** Count one attempt; true when this one is over the limit. */
export async function countAttempt(key: string, limit: AttemptLimit): Promise<boolean> {
  const k = hashed(key);
  try {
    await ensureAndroidSchema();
    const r = await pool.query(
      `INSERT INTO android_otp_limit AS l (key, attempts, window_start) VALUES ($1, 1, now())
       ON CONFLICT (key) DO UPDATE SET
         attempts = CASE WHEN l.window_start < now() - make_interval(mins => $2) THEN 1 ELSE l.attempts + 1 END,
         window_start = CASE WHEN l.window_start < now() - make_interval(mins => $2) THEN now() ELSE l.window_start END
       RETURNING attempts`,
      [k, limit.minutes]
    );
    return Number(r.rows[0].attempts) > limit.max;
  } catch (e) {
    console.error('attemptLimit: counting in memory:', (e as Error)?.message);
    return memoryCount(k, limit.minutes, true) > limit.max;
  }
}

/** Is the limit already used up? Counts nothing. */
export async function attemptsUsedUp(key: string, limit: AttemptLimit): Promise<boolean> {
  const k = hashed(key);
  try {
    await ensureAndroidSchema();
    const r = await pool.query(
      `SELECT attempts FROM android_otp_limit
        WHERE key = $1 AND window_start >= now() - make_interval(mins => $2)`,
      [k, limit.minutes]
    );
    return Number(r.rows[0]?.attempts ?? 0) >= limit.max;
  } catch (e) {
    console.error('attemptLimit: reading from memory:', (e as Error)?.message);
    return memoryCount(k, limit.minutes, false) >= limit.max;
  }
}
