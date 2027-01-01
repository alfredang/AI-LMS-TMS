import pool from '../db';
import {
  LAHLAH_POST_LEARNERS_PATH, LAHLAH_POST_SOURCE, lahlahPostBaseUrl, readBatchAnswer,
  type BatchAnswer, type LahLahPostLearner,
} from './lahlahPostRule';

/**
 * Client for the LahLah Post partner API. The site URL and an admin account's `up_` API key are set under
 * Company Settings → Integrations → LahLah Post (`training_provider.lahlahpost_api_url` /
 * `lahlahpost_api_key`); the LAHLAHPOST_API_URL / LAHLAHPOST_API_KEY env vars are the fallback.
 * Off without a key, so a tenant that has not set one sends nothing.
 */
const CONFIG_TTL_MS = 60_000;

/** baseUrl is null when the address set is not a usable https one. */
export interface LahLahPostConfig { baseUrl: string | null; apiKey: string }
let cached: { at: number; value: LahLahPostConfig } | null = null;

export async function getLahLahPostConfig(): Promise<LahLahPostConfig> {
  if (cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.value;
  let dbUrl = '';
  let dbKey = '';
  try {
    const r = await pool.query('SELECT lahlahpost_api_url, lahlahpost_api_key FROM training_provider LIMIT 1');
    dbUrl = String(r.rows[0]?.lahlahpost_api_url ?? '').trim();
    dbKey = String(r.rows[0]?.lahlahpost_api_key ?? '').trim();
  } catch { /* columns not created yet: use env */ }
  const value: LahLahPostConfig = {
    baseUrl: lahlahPostBaseUrl(dbUrl || process.env.LAHLAHPOST_API_URL),
    apiKey: dbKey || process.env.LAHLAHPOST_API_KEY?.trim() || '',
  };
  cached = { at: Date.now(), value };
  return value;
}

/** Call after the integration settings are saved so the new key applies immediately. */
export function invalidateLahLahPostConfigCache(): void {
  cached = null;
}

async function call(cfg: LahLahPostConfig, init?: RequestInit): Promise<unknown> {
  if (!cfg.baseUrl) throw new Error('The LahLah Post site URL must start with https://');
  if (!cfg.apiKey) throw new Error('The LahLah Post API key is not set');
  const res = await fetch(`${cfg.baseUrl}${LAHLAH_POST_LEARNERS_PATH}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    redirect: 'error',   // learners' details go to the address set, nowhere else
    signal: AbortSignal.timeout(120_000),   // a full batch of new accounts takes LahLah Post a while
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const why = (body as { error?: unknown } | null)?.error;
    throw new Error(`LahLah Post answered ${res.status}${typeof why === 'string' ? `: ${why}` : ''}`);
  }
  return body;
}

/** At most LAHLAH_POST_MAX_BATCH learners. Registering someone twice is harmless: they come back as existing. */
export async function registerLahLahPostLearners(cfg: LahLahPostConfig, learners: LahLahPostLearner[]): Promise<BatchAnswer> {
  const body = await call(cfg, {
    method: 'POST',
    body: JSON.stringify({ learners: learners.map(({ email, name }) => ({ email, name })), source: LAHLAH_POST_SOURCE }),
  });
  return readBatchAnswer(body, learners);
}

/** Throws with the reason when the address or key does not work. Registers nobody. */
export async function testLahLahPost(cfg: LahLahPostConfig): Promise<void> {
  const body = (await call(cfg)) as { success?: unknown; error?: unknown } | null;
  if (body?.success !== true) throw new Error(typeof body?.error === 'string' ? body.error : 'That address is not the LahLah Post API');
}
