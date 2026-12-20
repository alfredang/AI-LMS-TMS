/**
 * Reads a trainer's non-WSQ classes from the storefront (ai-mms), for the clash check.
 * Rule: ./storefrontTrainerClashRule.ts. Read only: GET /courses/api_trainer_classes.
 *
 * Tenant data, never code: the storefront URL and key are Company Settings → Integrations
 * (training_provider.tertiary_courses_sg_url / tertiary_courses_sg_api_key). A tenant with
 * no storefront has nothing to ask, so the check is the TMS's own classes only.
 * Kill switch: TRAINER_CLASH_STOREFRONT=false.
 *
 * When the storefront cannot be read the answer is "not known", and the caller carries on
 * with the TMS check alone (logged): an unreachable storefront must not stop every trainer
 * invitation, and the check runs again when the trainer accepts.
 */
import pool from '../db';
import { createTtlCache } from '../cache/ttlCache';
import { parseStorefrontTrainerClasses, type StorefrontTrainerClass } from './storefrontTrainerClashRule';

// One invitation pass asks about the same trainers several times (ranking, invite, alert).
const cache = createTtlCache<StorefrontTrainerClass[]>({ ttlMs: 60_000, maxEntries: 500 });

export const storefrontClashCheckEnabled = (): boolean =>
  (process.env.TRAINER_CLASH_STOREFRONT || '').trim().toLowerCase() !== 'false';

async function storefrontConnection(): Promise<{ baseUrl: string; apiKey: string } | null> {
  const r = await pool.query(
    `SELECT tertiary_courses_sg_url, tertiary_courses_sg_api_key, magento_backend_url FROM training_provider LIMIT 1`
  );
  const baseUrl = String(r.rows[0]?.tertiary_courses_sg_url || r.rows[0]?.magento_backend_url || '').trim();
  const apiKey = String(r.rows[0]?.tertiary_courses_sg_api_key || '').trim();
  return baseUrl && apiKey ? { baseUrl, apiKey } : null;
}

/**
 * The trainer's upcoming assigned classes on the storefront, for one email.
 * null = not known (no storefront, switched off, or the storefront could not be read).
 */
export async function fetchStorefrontTrainerClasses(
  email: string,
  opts: { fresh?: boolean } = {},
): Promise<StorefrontTrainerClass[] | null> {
  if (!storefrontClashCheckEnabled()) return null;
  try {
    const conn = await storefrontConnection();
    if (!conn) return null;
    const { value } = await cache.get(email, async () => {
      const url = new URL(conn.baseUrl.replace(/\/+$/, '') + '/courses/api_trainer_classes');
      url.searchParams.set('trainer_email', email);
      const res = await fetch(url, {
        headers: { 'X-API-Key': conn.apiKey, Accept: 'application/json' },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`the storefront answered HTTP ${res.status}`);
      return parseStorefrontTrainerClasses(await res.json());
    }, { fresh: opts.fresh });
    return value;
  } catch (err: any) {
    // Never log the key or the URL's query (it carries the trainer's email).
    console.warn(`[storefrontTrainerClasses] trainer classes not read, clash check uses TMS classes only: ${err?.message || err}`);
    return null;
  }
}
