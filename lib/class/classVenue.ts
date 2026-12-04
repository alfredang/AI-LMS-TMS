// Tenant default class venue for the Class Details card (rule: ./classVenueRule.ts).

import pool from '@lib/db';
export { formatClassVenue } from './classVenueRule';

/** Default class venue per tenant, keyed by the training provider's UEN. */
const DEFAULT_CLASS_VENUE_BY_UEN: Record<string, string> = {
  // Tertiary Infotech Academy (user rule 2026-12-02)
  '201200696W': '12 Woodlands Square, #07-86, Woods Square Tower 1, Singapore 737715',
};

const clean = (v?: string | null) => (v ?? '').trim();

let cachedDefault: { value: string; at: number } | null = null;
const CACHE_MS = 10 * 60 * 1000;

/** The tenant's default class venue (UEN-keyed value, else company address). */
export async function getTenantDefaultClassVenue(): Promise<string> {
  if (cachedDefault && Date.now() - cachedDefault.at < CACHE_MS) return cachedDefault.value;
  let value = '';
  try {
    const r = await pool.query(
      `SELECT uen, company_address FROM training_provider ORDER BY created_at ASC NULLS LAST LIMIT 1`
    );
    const row = r.rows[0];
    if (row) value = DEFAULT_CLASS_VENUE_BY_UEN[clean(row.uen)] || clean(row.company_address);
  } catch (err) {
    console.error('getTenantDefaultClassVenue failed:', (err as Error).message);
  }
  cachedDefault = { value, at: Date.now() };
  return value;
}
