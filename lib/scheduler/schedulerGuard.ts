/**
 * Who may change or run a Scheduler job by hand, and what is kept of it (user rule, 2026-12-26:
 * "harden the scheduler").
 *
 * - Only a signed-in staff member: a machine key is refused on every change and Run Now.
 * - Every change and Run Now, accepted or refused, is one row of scheduler_audit.
 * - A database error is never sent back in words: its text can carry data out of the database.
 * - The database itself refuses an email template that is not a plain name (TEMPLATE_CONSTRAINT_SQL),
 *   whatever code writes it. Twin: database/migrations/harden_scheduler_config.sql.
 */
import type { Pool } from 'pg';

export const SCHEDULER_AUDIT_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS scheduler_audit (
    id          bigserial PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now(),
    user_id     text,
    ip          text,
    action      text NOT NULL,
    task_id     text,
    outcome     text NOT NULL,
    detail      jsonb
  )`;

export const TEMPLATE_CONSTRAINT_SQL = `
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'scheduler_config_email_template_name'
                      AND conrelid = 'scheduler_config'::regclass) THEN
      UPDATE scheduler_config SET email_template = NULL WHERE email_template !~ '^[a-z][a-z_]{0,59}$';
      ALTER TABLE scheduler_config ADD CONSTRAINT scheduler_config_email_template_name
        CHECK (email_template IS NULL OR email_template ~ '^[a-z][a-z_]{0,59}$');
    END IF;
  END $$`;

export async function ensureSchedulerGuards(db: Pick<Pool, 'query'>): Promise<void> {
  await db.query(TEMPLATE_CONSTRAINT_SQL);
  await db.query(SCHEDULER_AUDIT_TABLE_SQL);
}

/** A person's session may change or run a job; a machine key may only list them. */
export function mayControlScheduler(user: { isService?: boolean } | undefined): boolean {
  return !!user && !user.isService;
}

/** The message for the page, the job's status and its log. A PostgreSQL error gives its code only. */
export function safeJobError(err: unknown): string {
  const e = err as { code?: unknown; severity?: unknown } | null;
  if (e && typeof e === 'object' && typeof e.severity === 'string' && typeof e.code === 'string') {
    return `Database error (${/^[0-9A-Z]{5}$/.test(e.code) ? e.code : 'unknown'}). See the server log.`;
  }
  return err instanceof Error ? err.message : String(err);
}

export interface SchedulerAuditEntry {
  userId?: string | null;
  ip?: string | null;
  action: 'update' | 'run' | 'disable_legacy';
  taskId?: unknown;
  outcome: 'ok' | 'refused' | 'failed';
  detail?: unknown;
}

/** Keeps the entry; a record that cannot be written never stops the request. */
export async function recordSchedulerAudit(db: Pick<Pool, 'query'>, entry: SchedulerAuditEntry): Promise<void> {
  const cut = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));
  try {
    const detail = entry.detail === undefined ? null : JSON.stringify(entry.detail, (_k, v) => (typeof v === 'string' ? v.slice(0, 500) : v));
    await db.query(
      `INSERT INTO scheduler_audit (user_id, ip, action, task_id, outcome, detail) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [cut(entry.userId, 80), cut(entry.ip, 80), entry.action, cut(entry.taskId, 120), entry.outcome, detail]
    );
  } catch (err) {
    console.error('[Scheduler] audit entry not saved:', safeJobError(err));
  }
}
