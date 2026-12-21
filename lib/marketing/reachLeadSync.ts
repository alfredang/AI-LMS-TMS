import pool from '../db';
import {
  REACH_LEAD_CANDIDATES_SQL,
  REACH_LEAD_MAX_PER_RUN,
  REACH_LEAD_MAX_RETRY_STREAK,
  REACH_LEAD_PACE_MS,
  clampLeadDays,
  leadSkipReason,
  leadWindowStart,
  subscriberOutcome,
  subscriberUrlFrom,
} from './reachLeadRule';
import { runStopRequested } from '../sop/workflowStop';

/**
 * Sends new Direct Application and enrolment leads to the tenant's Hostinger Reach list through
 * the storefront's subscriber API (rule: lib/marketing/reachLeadRule.ts).
 *
 * Config: training_provider.reach_subscriber_api_key (Company Settings → Integrations → Hostinger
 * Reach), env REACH_SUBSCRIBER_API_KEY as fallback. The URL is reach_subscriber_url (env
 * REACH_SUBSCRIBER_URL), else the storefront URL (tertiary_courses_sg_url) + /courses/api_subscriber.
 * No config = nothing happens (other tenants). Each address is recorded in reach_synced_email once
 * it is added, skipped or refused for good, so every run sends only new leads.
 */

export interface ReachLeadSyncOptions {
  dryRun?: boolean;
  /** Leads created in the last N days (default 30), never before REACH_LEAD_START unless backfill. */
  days?: unknown;
  /** Look before REACH_LEAD_START (leads the one-off export already sent are re-sent; Reach ignores them). */
  backfill?: boolean;
  /** Send at most this many contacts this run (default and cap 500). */
  limit?: unknown;
}

export interface ReachLeadSyncSummary {
  enabled: boolean;
  dryRun: boolean;
  days: number;
  since: string;
  candidates: number;
  added: number;
  skipped: number;
  rejected: number;
  retryLater: number;
  bySource: Record<string, number>;
  stoppedReason: string | null;
  preview?: Array<{ email: string; source: string; skip: string | null }>;
  message: string | null;
}

let ensured: Promise<void> | null = null;
export function ensureReachSyncTable(): Promise<void> {
  if (!ensured) {
    ensured = pool.query(`
      CREATE TABLE IF NOT EXISTS reach_synced_email (
        email      TEXT PRIMARY KEY,
        source     TEXT NOT NULL,
        status     TEXT NOT NULL,
        reason     TEXT,
        synced_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      COMMENT ON TABLE reach_synced_email IS 'Leads sent to the Hostinger Reach list through the storefront subscriber API (lib/marketing/reachLeadRule.ts); status added | skipped | rejected';
    `).then(() => undefined).catch((err) => { ensured = null; throw err; });
  }
  return ensured;
}

async function subscriberConfig(): Promise<{ url: string; apiKey: string } | null> {
  let url = '';
  let apiKey = '';
  let storefront = '';
  try {
    const r = await pool.query(`SELECT * FROM training_provider LIMIT 1`);
    const row = r.rows[0] || {};
    url = String(row.reach_subscriber_url ?? '').trim();
    apiKey = String(row.reach_subscriber_api_key ?? '').trim();
    storefront = String(row.tertiary_courses_sg_url ?? row.magento_backend_url ?? '').trim();
  } catch { /* no tenant row: env fallback */ }
  url = url || String(process.env.REACH_SUBSCRIBER_URL || '').trim();
  apiKey = apiKey || String(process.env.REACH_SUBSCRIBER_API_KEY || '').trim();
  const safeUrl = subscriberUrlFrom(url, storefront);
  return safeUrl && apiKey ? { url: safeUrl, apiKey } : null;
}

async function record(email: string, source: string, status: string, reason: string | null) {
  await pool.query(
    `INSERT INTO reach_synced_email (email, source, status, reason) VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    [email, source, status, reason],
  );
}

const g = globalThis as unknown as { __reachLeadSyncRunning?: boolean };

export async function syncLeadsToReach(options: ReachLeadSyncOptions = {}): Promise<ReachLeadSyncSummary> {
  const dryRun = options.dryRun !== false;
  const days = clampLeadDays(options.days);
  const limitNum = Math.floor(Number(options.limit));
  const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(limitNum, REACH_LEAD_MAX_PER_RUN) : REACH_LEAD_MAX_PER_RUN;
  const since = leadWindowStart(days, new Date(), options.backfill === true);
  const summary: ReachLeadSyncSummary = {
    enabled: false, dryRun, days, since: since.toISOString(), candidates: 0, added: 0, skipped: 0, rejected: 0, retryLater: 0,
    bySource: {}, stoppedReason: null, message: null,
  };

  const config = await subscriberConfig();
  if (!config) {
    summary.message = 'Hostinger Reach subscriber API not set (Company Settings → Integrations → Hostinger Reach)';
    return summary;
  }
  summary.enabled = true;
  if (!dryRun && g.__reachLeadSyncRunning) {
    summary.message = 'already running';
    return summary;
  }

  await ensureReachSyncTable();
  const { rows } = await pool.query<{ email: string; name: string | null; source: string }>(
    REACH_LEAD_CANDIDATES_SQL, [since.toISOString(), limit],
  );
  summary.candidates = rows.length;
  for (const r of rows) summary.bySource[r.source] = (summary.bySource[r.source] || 0) + 1;

  if (dryRun) {
    summary.preview = rows.map((r) => ({ email: r.email, source: r.source, skip: leadSkipReason(r.email) }));
    return summary;
  }

  g.__reachLeadSyncRunning = true;
  let retryStreak = 0;
  let sent = 0;
  try {
    for (const lead of rows) {
      if (await runStopRequested()) break;   // stopped on the Execution tab (lib/sop/workflowStop.ts)
      const skip = leadSkipReason(lead.email);
      if (skip) {
        await record(lead.email, lead.source, 'skipped', skip);
        summary.skipped++;
        continue;
      }
      if (sent > 0) await new Promise((r) => setTimeout(r, REACH_LEAD_PACE_MS));
      sent++;
      let status = 0;
      let body: unknown = null;
      try {
        const res = await fetch(config.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': config.apiKey },
          body: JSON.stringify({ email: lead.email, name: lead.name || '', source: lead.source }),
          signal: AbortSignal.timeout(45_000),
        });
        status = res.status;
        body = await res.json().catch(() => null);
      } catch (err) {
        status = 0;
        body = { message: err instanceof Error ? err.message : String(err) };
      }
      const outcome = subscriberOutcome(status, body);
      if (outcome.kind !== 'retry') retryStreak = 0;
      if (outcome.kind === 'added') {
        await record(lead.email, lead.source, 'added', null);
        summary.added++;
      } else if (outcome.kind === 'skipped') {
        await record(lead.email, lead.source, 'skipped', outcome.reason);
        summary.skipped++;
      } else if (outcome.kind === 'rejected') {
        await record(lead.email, lead.source, 'rejected', outcome.reason);
        summary.rejected++;
      } else if (outcome.kind === 'retry') {
        summary.retryLater++;
        if (!summary.message) summary.message = outcome.reason;
        if (++retryStreak >= REACH_LEAD_MAX_RETRY_STREAK) {
          // Reach or the storefront is struggling (or Cloudflare is rate limiting): stop, try next hour.
          summary.message = `stopped after ${retryStreak} failed calls in a row: ${outcome.reason}`;
          summary.retryLater += rows.length - (summary.added + summary.skipped + summary.rejected + summary.retryLater);
          break;
        }
      } else {
        summary.stoppedReason = outcome.reason;
        summary.retryLater += rows.length - (summary.added + summary.skipped + summary.rejected + summary.retryLater);
        break;
      }
    }
  } finally {
    g.__reachLeadSyncRunning = false;
  }
  console.log(`📧 [reach-leads] added=${summary.added} skipped=${summary.skipped} rejected=${summary.rejected} retry=${summary.retryLater}${summary.stoppedReason ? ` stopped: ${summary.stoppedReason}` : ''}`);
  if (summary.stoppedReason) throw new Error(`Reach subscriber API refused the run: ${summary.stoppedReason}`);
  return summary;
}
